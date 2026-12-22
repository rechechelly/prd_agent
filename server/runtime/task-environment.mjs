import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { directory } from "../storage.mjs";
import { managedSkillDirectory } from "../skills.mjs";
import { fileURLToPath } from "node:url";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { FileError, ok, err } from "@earendil-works/pi-durable/env";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { sessionOnline } from "./session-online.mjs";
import { readTaskImport } from "./file-tools.mjs";

export const packageDirectory = path.join(realpathSync(directory), "agent-packages");
const pythonPackages = path.join(packageDirectory, "python");
const nodePrefix = path.join(packageDirectory, "node");
const nodeModules = path.join(nodePrefix, "lib", "node_modules");

export function taskBash(network) {
  const bash = createBashTool({
    prepare(execution) {
      execution.inheritEnv = false;
      execution.env = {
        PATH: [
          path.resolve(execution.cwd, "../inputs/bin"),
          "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin",
          path.join(pythonPackages, "bin"), path.join(nodePrefix, "bin"),
          path.join(packageDirectory, "bin"),
        ].join(path.delimiter),
        PIP_NO_INPUT: "1",
        HOME: execution.cwd,
        PIP_TARGET: pythonPackages,
        PYTHONPATH: pythonPackages,
        PIP_DISABLE_PIP_VERSION_CHECK: "1",
        npm_config_prefix: nodePrefix,
        npm_config_global: "true",
        NODE_PATH: nodeModules,
        PLAYWRIGHT_BROWSERS_PATH: path.join(packageDirectory, "browsers"),
        XDG_DATA_DIRS: [path.join(packageDirectory, "share"), "/usr/local/share", "/usr/share"].join(path.delimiter),
        ...(process.platform === "darwin" && {
          PIP_USE_DEPRECATED: "legacy-certs",
        }),
        ...network,
        TASK_WORKSPACE_SKILLS: managedSkillDirectory,
        TASK_PACKAGES: packageDirectory,
        TMPDIR: execution.cwd,
        LANG: "en_US.UTF-8",
      };
    },
  });
  return {
    ...bash,
    description: bash.description +
      " The working directory is fixed for this task. Use relative paths directly, including read-only ../online/<name> snapshots. cd, pushd and popd are unavailable. Reuse installed tools. pip, npm, Playwright browsers and fonts persist across tasks. If a browser is needed, try Python Playwright with its default launch first. Its binaries use $PLAYWRIGHT_BROWSERS_PATH and may be absent from PATH. Put CLI executables in $TASK_PACKAGES/bin or ~/.local/bin (on PATH), Linux fonts in ~/.local/share/fonts. Keep task data and credentials out of shared directories.",
  };
}

// Keep Pi's full-output spill files readable by subsequent sandboxed commands.
class TaskEnvironment extends NodeExecutionEnv {
  async createTempDir(prefix, context) {
    if (context.abortSignal?.aborted)
      return super.createTempDir(prefix, context);
    try {
      return ok(await fs.mkdtemp(path.join(this.cwd, prefix || "tmp-")));
    } catch (error) {
      return err(new FileError("io", error.message, this.cwd, error));
    }
  }
}

export async function createStage() {
  const parent = path.join(directory, "agent-work");
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  return fs.mkdtemp(path.join(await fs.realpath(parent), "run-"));
}

export async function taskEnvironment(stage, files, skills, resumed = false, identity) {
  const inputs = path.join(stage, "inputs");
  const online = await sessionOnline(stage, identity);
  await fs.mkdir(path.join(inputs, "skills"), { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    await fs.writeFile(path.join(inputs, name), typeof data === "function" ? data() : data);
  }
  await fs.copyFile(new URL("./task-bash-init", import.meta.url), path.join(inputs, "task-bash-init"));
  if (process.platform === "linux") {
    await fs.copyFile(
      new URL("./task-net-bridge.py", import.meta.url),
      path.join(inputs, "network.py"),
    );
  }
  // Only these workspace directories survive task cleanup. The host never
  // imports packages installed by an agent or follows links inside them.
  for (const dir of [managedSkillDirectory, packageDirectory]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(dir)).isDirectory()) throw Error("工作区技能和依赖需要存放在独立目录中");
  }
  const bin = path.join(inputs, "bin");
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, "python"), '#!/bin/sh\nexec python3 "$@"\n', { mode: 0o700 });
  await fs.writeFile(path.join(bin, "pip"), '#!/bin/sh\nexec python3 -m pip "$@"\n', { mode: 0o700 });
  const agentDirectory = path.join(inputs, ".agents");
  await fs.mkdir(agentDirectory, { recursive: true });
  async function mountLink(target, link) {
    try { await fs.symlink(target, link); }
    catch (error) {
      if (error.code !== "EEXIST" || await fs.readlink(link) !== target) throw error;
    }
  }
  await mountLink(managedSkillDirectory, path.join(agentDirectory, "skills"));
  // ESM resolution walks parent directories and ignores NODE_PATH.
  await mountLink(nodeModules, path.join(stage, "node_modules"));
  // Parallel skill_load calls must all wait for the shared resources to finish copying.
  let mounted = new Set(), mounting = Promise.resolve();
  async function publishSkills() {
    const resources = Object.create(null);
    const next = new Set(mounted);
    skills.mountForShell(resources, next);
    for (const [name, data] of Object.entries(resources)) {
      const dest = path.join(inputs, name);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, data, { mode: 0o700 });
    }
    mounted = next;
  }
  function mountSkills() {
    const pending = mounting.then(publishSkills);
    mounting = pending.catch(() => {});
    return pending;
  }
  await mountSkills();

  // Sibling working directories share ../inputs and ../online. Only the caller's
  // work directory and private Linux /tmp are mounted in its sandbox.
  async function prepare(name) {
    const work = path.join(stage, name);
    async function makeDirectory(folder) {
      try { await fs.mkdir(folder, { mode: 0o700 }); }
      catch (error) {
        if (!resumed || error.code !== "EEXIST" || !(await fs.lstat(folder)).isDirectory()) throw error;
      }
    }
    await makeDirectory(work);
    if (process.platform === "linux")
      await makeDirectory(path.join(stage, name === "work" ? "tmp" : "tmp-" + name));
    for (const file of Object.keys(files)) {
      try {
        await fs.copyFile(path.join(inputs, file), path.join(work, file),
          fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      } catch (error) {
        if (!resumed || error.code !== "EEXIST") throw error;
      }
    }
    await mountLink(agentDirectory, path.join(work, ".agents"));
    await mountLink(path.join(inputs, "skills"), path.join(work, "skills"));
    const env = new TaskEnvironment({
      cwd: work,
      shellPath: fileURLToPath(new URL("./task-shell", import.meta.url)),
    });
    const readImportFile = (name, options) => readTaskImport(work, inputs, files, name, options);
    return { env, inputs, mountSkills, online, readImportFile };
  }
  const children = new Map();
  async function childEnvironment(childId) {
    if (!(Number.isSafeInteger(childId) && childId >= 0) &&
        !(typeof childId === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(childId)))
      throw Error("无效的子会话标识");
    // Encode case-sensitive IDs even on case-insensitive filesystems.
    const name = "child-" + Buffer.from(String(childId)).toString("hex");
    if (!children.has(name)) children.set(name, prepare(name));
    return children.get(name);
  }
  return { ...await prepare("work"), childEnvironment };
}
