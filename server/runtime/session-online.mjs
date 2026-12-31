import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { directory } from "../storage.mjs";

const sha256 = data => createHash("sha256").update(data).digest("hex");
const cacheFor = key => path.join(directory, "agent-online", key);
export const sessionCache = identity => cacheFor(sha256(identity));
const removeTree = folder => fs.rm(folder, { recursive: true, force: true });
const workParent = path.join(directory, "agent-work");
const stageName = /^run-[a-zA-Z0-9]{6}$/;

// The session owns one short directory name (Linux also puts a Unix socket
// here). A pause from an older release can register its existing directory.
// Both the pointer and the owner marker are outside the shell's writable roots.
export async function sessionStage(identity, pausedStage) {
  const key = sha256(identity), cache = cacheFor(key);
  await fs.mkdir(cache, { recursive: true, mode: 0o700 });
  await fs.mkdir(workParent, { recursive: true, mode: 0o700 });
  const parent = await fs.realpath(workParent);
  const pointer = path.join(cache, ".stage");
  const name = await fs.readFile(pointer, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  const existing = pausedStage || name;
  if (existing) {
    if (!stageName.test(existing) || (name && name !== existing))
      throw Error("工作目录与当前会话不匹配");
    const stage = path.join(parent, existing);
    const info = await fs.lstat(stage).catch(error => {
      if (pausedStage || error.code !== "ENOENT") throw error;
    });
    if (info) {
      if (!info.isDirectory() || await fs.readFile(path.join(stage, ".session"), "utf8") !== key)
        throw Error("工作目录与当前会话不匹配");
      if (!name) await fs.writeFile(pointer, existing, { flag: "wx" });
      return stage;
    }
  }
  const stage = await fs.mkdtemp(path.join(parent, "run-"));
  try {
    await fs.writeFile(path.join(stage, ".session"), key, { flag: "wx" });
    const tmp = path.join(cache, ".stage-" + randomUUID());
    await fs.writeFile(tmp, path.basename(stage), { flag: "wx" });
    await fs.rename(tmp, pointer);
    return stage;
  } catch (error) {
    await removeTree(stage);
    throw error;
  }
}

// Host-owned checkpoints and mounts are disposable once a request settles.
// Never delete the agent's working files or private /tmp between messages.
export async function clearRunState(stage) {
  for (const name of await fs.readdir(stage)) {
    if (name === "inputs" || name === "online" || name.endsWith(".json"))
      await removeTree(path.join(stage, name));
  }
}

function checkName(name) {
  if (typeof name !== "string" || !name || name.startsWith(".") || /[\/\\\x00-\x1f]/.test(name))
    throw Error("在线文件需要有效的文件名");
}

// Only hardlink current, authorized files into the sandbox. Neither the cache nor an
// earlier task's set of files is mounted. The host serializes tasks per session.
export async function sessionOnline(stage, identity) {
  const view = path.resolve(stage, "online");
  const key = identity && sha256(identity);
  if (key) {
    const owner = path.join(stage, ".session");
    try { await fs.writeFile(owner, key, { flag: "wx" }); }
    catch (error) {
      if (error.code !== "EEXIST" || await fs.readFile(owner, "utf8") !== key)
        throw Error("任务目录和当前会话不匹配");
    }
  }
  await removeTree(view);
  await fs.mkdir(view, { mode: 0o700 });
  if (!key) return;
  const cache = cacheFor(key);
  await fs.mkdir(cache, { recursive: true, mode: 0o700 });
  const mounted = new Map();
  let pending = Promise.resolve();
  function enqueue(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function put(name, content, digest = sha256(content)) {
    checkName(name);
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("在线文件版本无效");
    const snapshot = "../online/" + name;
    if (mounted.get(name) === digest) return snapshot;
    const folder = path.join(cache, name);
    const file = path.join(folder, digest);
    const temp = path.join(stage, randomUUID());
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      const files = await fs.readdir(folder, { withFileTypes: true });
      const current = files.find(item => item.name === digest);
      if (!current) {
        try { await fs.link(path.join(cache, ".turns", digest), file); }
        catch (error) {
          if (error.code !== "ENOENT") throw error;
          await fs.writeFile(temp, content, { flag: "wx", mode: 0o400 });
          await fs.rename(temp, file);
        }
      } else if (!current.isFile()) throw Error("无效的在线文件缓存");
      await fs.link(file, temp);
      await fs.rename(temp, path.join(view, name));
      mounted.set(name, digest);
      for (const previous of files)
        if (previous !== current) await fs.unlink(path.join(folder, previous.name));
    } finally {
      await fs.rm(temp, { force: true });
    }
    return snapshot;
  }

  async function remove(name) {
    checkName(name);
    mounted.delete(name);
    await fs.rm(path.join(view, name), { force: true });
    await removeTree(path.join(cache, name));
  }

  return {
    put: (...args) => enqueue(() => put(...args)),
    list: () => enqueue(async () => (await fs.readdir(cache)).filter(name => !name.startsWith("."))),
    remove: name => enqueue(() => remove(name)),
    clear: () => enqueue(async () => {
      for (const name of await fs.readdir(cache)) if (!name.startsWith(".")) await remove(name);
    }),
  };
}

export async function removeSessionOnline(identity) {
  const key = sha256(identity);
  await removeTree(cacheFor(key));
  const entries = await fs.readdir(workParent, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isDirectory() || !stageName.test(entry.name)) continue;
    const stage = path.join(workParent, entry.name);
    try {
      if (await fs.readFile(path.join(stage, ".session"), "utf8") === key)
        await removeTree(stage);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}
