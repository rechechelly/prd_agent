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
        ].join(path.delimiter),
        PIP_NO_INPUT: "1",
        HOME: execution.cwd,
        PIP_TARGET: pythonPackages,
        PYTHONPATH: pythonPackages,
        PIP_DISABLE_PIP_VERSION_CHECK: "1",
        npm_config_prefix: nodePrefix,
        npm_config_global: "true",
        NODE_PATH: nodeModules,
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
  if (process.platform !== "darwin") return bash;

  // macOS Bash 3.2 can fall back to the current directory for heredoc files even with TMPDIR set.
  const hint = "Run heredocs from the initial working directory. Read ../online/ and ../inputs/ by relative path, or save a script in the working directory and run it.";
  const denied = /cannot create temp file for here document: (?:Operation not permitted|Permission denied|Read-only file system)/;
  return {
    ...bash,
    description: bash.description + " " + hint,
    async execute(args, api, context) {
      const result = await bash.execute(args, api, context);
      if (!result.isError || !denied.test(result.structuredOutput?.output)) return result;
      const diagnostic = { severity: "warn", code: "heredoc_directory", message: hint };
      return { ...result, diagnostics: [...(result.diagnostics ?? []), diagnostic] };
    },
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
  const work = path.join(stage, "work"),
    inputs = path.join(stage, "inputs");
  const online = await sessionOnline(stage, identity);
  await fs.mkdir(work, { recursive: resumed });
  await fs.mkdir(path.join(inputs, "skills"), { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    await fs.writeFile(path.join(inputs, name), typeof data === "function" ? data() : data);
    try {
      await fs.copyFile(
        path.join(inputs, name),
        path.join(work, name),
        fs.constants.COPYFILE_EXCL,
      );
    } catch (error) {
      if (!resumed || error.code !== "EEXIST") throw error;
    }
  }
  if (process.platform === "linux") {
    await fs.mkdir(path.join(stage, "tmp"), { recursive: true, mode: 0o700 });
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
  await mountLink(agentDirectory, path.join(work, ".agents"));
  // ESM resolution walks parent directories and ignores NODE_PATH.
  await mountLink(nodeModules, path.join(stage, "node_modules"));
  if (!resumed)
    await fs.symlink(path.join(inputs, "skills"), path.join(work, "skills"));
  const env = new TaskEnvironment({
    cwd: work,
    shellPath: fileURLToPath(new URL("./task-shell", import.meta.url)),
  });
  const mounted = new Set();
  async function mountSkills() {
    const resources = Object.create(null);
    skills.mountForShell(resources, mounted);
    for (const [name, data] of Object.entries(resources)) {
      const dest = path.join(inputs, name);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, data, { mode: 0o700 });
    }
  }
  await mountSkills();
  const readImportFile = name => readTaskImport(work, inputs, files, name);
  return { env, inputs, mountSkills, online, readImportFile };
}
