import { toolReply } from "../agent/text-tool.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ok, getOrThrow } from "@earendil-works/pi-durable/env";
import { createReadTool, createWriteTool, createEditTool } from "@earendil-works/pi-durable/tools";
import { managedSkillDirectory } from "../skills.mjs";
import { modelImages } from "../attachments/model-images.mjs";
import { maxAttachmentBytes } from "../../shared/assistant-context.mjs";
import { MAX_VIDEO_BYTES } from "../../shared/document-video.mjs";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("./task-files.py", import.meta.url));
const maxFileBytes = 32 * 1024 * 1024;

// Only the descriptor-relative transfer touches shell-writable paths, including
// when scripts run concurrently with Pi or a table import.
async function transfer(action, root, name, temp, signal, byteLimit, digest) {
  const args = ["-I", helper, action, root, name, temp, String(byteLimit)];
  if (digest !== undefined) args.push(digest);
  try {
    const { stdout } = await exec("python3", args, { signal });
    return stdout.trim();
  } catch (error) {
    throw Error(error.stderr?.trim() || error.message);
  }
}

// The checkout index lives outside the shell. Never trust a path (or a symlink)
// inside a persistent work directory, even for a file we originally put there.
export async function workingFile(work, name, { data, expected, signal, digestOnly } = {}) {
  const tmp = await fs.mkdtemp(path.join(path.dirname(work), "checkout-"));
  try {
    const file = path.join(tmp, "file");
    if (data !== undefined) {
      if (data.length > maxAttachmentBytes) throw Error("工作文件超过 50 MB");
      await fs.writeFile(file, data, {flag:"wx"});
      return await transfer("commit", work, name, file, signal, maxAttachmentBytes, expected);
    }
    const digest = await transfer(digestOnly ? "digest" : "snapshot", work, name, file, signal, maxAttachmentBytes);
    return { digest, ...(digest !== "missing" && !digestOnly && { data: await fs.readFile(file) }) };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export async function searchTaskFiles(work, action, options, signal) {
  try {
    const { stdout } = await exec("python3", ["-I", helper, action, work, JSON.stringify(options)],
      { signal, timeout: 5000, maxBuffer: 256 * 1024 });
    return stdout.trim();
  } catch (error) {
    throw Error(error.killed ? "Search took too long. Narrow the path or pattern." :
      error.stderr?.trim() || error.message);
  }
}

export async function readTaskImport(work, inputs, files, name, {video = false} = {}) {
  if (typeof name !== "string" || !name || name.includes("\0"))
    throw Error("请指定本次任务中的文件路径");
  const absolute = path.resolve(work, name);
  const attachment = path.dirname(absolute) === inputs && Object.hasOwn(files, path.basename(absolute));
  const root = attachment ? inputs : work;
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("../") || relative === ".." || (!attachment && name.split("/").includes("..")))
    throw Error("只允许导入本次任务中的文件或附件");
  const temp = await fs.mkdtemp(path.join(path.dirname(work), "import-"));
  try {
    const snapshot = path.join(temp, "data");
    const digest = await transfer("snapshot", root, relative, snapshot, undefined, video ? MAX_VIDEO_BYTES : maxAttachmentBytes);
    if (digest === "missing") throw Error("未找到本次任务中的文件，请检查 path");
    return await fs.readFile(snapshot);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

// Match task-shell's Linux /tmp bind mount. The host's /tmp is never a file root.
export function taskTempDirectory(work, platform = process.platform) {
  if (platform !== "linux") return;
  const name = path.basename(work);
  if (name === "work") return path.join(path.dirname(work), "tmp");
  if (name.startsWith("child-")) return path.join(path.dirname(work), "tmp-" + name);
}

export function taskPathHint(platform = process.platform) {
  return " Keep deliverables in the session working directory ($TMPDIR). Edit online files in place at their supplied relative paths under files/." +
    (platform === "linux"
      ? " Use this agent's private /tmp only for temporary files. Files there cannot be submitted."
      : " /tmp is unavailable. Use relative paths for temporary files.");
}

export function taskFileDefinitions(platform = process.platform) {
  return [createReadTool({ images: modelImages }), createWriteTool(), createEditTool()].map(tool => ({
    ...tool,
    description: tool.description + taskPathHint(platform),
  }));
}

export function taskFileTools(work, inputs, platform = process.platform) {
  const stage = path.dirname(work), online = path.join(stage, "online");
  const tmp = taskTempDirectory(work, platform);
  const taskTree = path.dirname(stage);
  function location(name, writing) {
    if (path.dirname(name) === online) {
      if (writing) throw Error("这是只读参考文件。用 get_online_file 取得当前可编辑文件。");
      return [online, path.basename(name)];
    }
    const relative = path.relative(work, name);
    if (!relative || relative.startsWith("../") || relative === "..") {
      // A deployment can itself live under /tmp. Never shadow its task tree
      // (including other agents and read-only mounts) with a writable alias.
      if (tmp && name.startsWith("/tmp/") && name !== taskTree && !name.startsWith(taskTree + "/"))
        return [tmp, name.slice("/tmp/".length)];
      throw Error("路径超出本次任务目录。请在任务工作目录保存文件，并用相对路径访问，例如 shot.png");
    }
    if (relative.startsWith(".agents/skills/"))
      return [managedSkillDirectory, relative.slice(".agents/skills/".length)];
    if (relative.startsWith("skills/")) {
      if (writing) throw Error("此包为只读资源。请在 .agents/skills/ 下创建或修改工作区技能。");
      return [path.join(inputs, "skills"), relative.slice(7)];
    }
    return [work, relative];
  }
  // Pi resolves the model's original arguments and serializes mutations by canonical
  // path. Only this environment translates validated task paths into private files.
  function fileEnvironment(host, tempDir, writing, signal) {
    const snapshots = new Map();
    async function snapshot(file) {
      if (!snapshots.has(file)) {
        const [root, name] = location(file, writing);
        // Host-published snapshots are immutable and can be read in place.
        if (root === online) {
          if (!(await fs.lstat(file)).isFile()) throw Error("无效的在线文件");
          return { temp: file };
        }
        const temp = path.join(tempDir, String(snapshots.size));
        const digest = await transfer("snapshot", root, name, temp, signal, writing ? maxFileBytes : maxAttachmentBytes);
        snapshots.set(file, { root, name, temp, digest });
      }
      return snapshots.get(file);
    }
    return {
      id: host.id,
      async absolutePath(file, context) {
        // Validate before Pi normalizes away parent segments.
        if (typeof file !== "string" || file.includes("\0") ||
            (file.split("/").includes("..") && path.dirname(file) !== "../online"))
          throw Error("请使用任务目录内的路径");
        // Bash sets these to the task cwd. Expand only the leading directory,
        // never arbitrary shell expressions or the server user's home.
        const taskPath = file.replace(/^(?:~|\$(?:TMPDIR|HOME|PWD)|\$\{(?:TMPDIR|HOME|PWD)\})(?=\/|$)/, ".");
        const absolute = getOrThrow(await host.absolutePath(taskPath, context));
        location(absolute, writing);
        return ok(absolute);
      },
      canonicalPath(file) { return ok(path.join(...location(file, writing))); },
      async exists(file) { return ok((await snapshot(file)).digest !== "missing"); },
      async openBinaryReader(file, options, context) {
        return host.openBinaryReader((await snapshot(file)).temp, options, context);
      },
      async fileInfo(file, context) { return host.fileInfo((await snapshot(file)).temp, context); },
      async readTextFile(file, context) { return host.readTextFile((await snapshot(file)).temp, context); },
      async writeFile(file, content, context) {
        if (Buffer.byteLength(content) > maxFileBytes) throw Error("文件过大");
        const { root, name, temp, digest } = await snapshot(file);
        const result = await host.writeFile(temp, content, context);
        if (result.ok) await transfer("commit", root, name, temp, signal, maxFileBytes, digest);
        return result;
      },
    };
  }
  return taskFileDefinitions(platform).map(native => ({
    ...native,
    async execute(args, api, context) {
      const writing = native.name !== "read";
      if (writing && Buffer.byteLength(JSON.stringify(args)) > maxFileBytes) return toolReply("文件过大", true);
      const temp = await fs.mkdtemp(path.join(stage, "pi-file-"));
      try {
        const env = fileEnvironment(api.env, temp, writing, context.abortSignal);
        return await native.execute(args, Object.create(api, { env: { value: env } }), context);
      } catch (error) {
        return toolReply(error.message.replaceAll(temp, "(任务文件)").replaceAll(stage, "(任务目录)"), true);
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
    },
  }));
}
