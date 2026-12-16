import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-sessions-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { removeTranscript } = await import("../server/agent/queue.mjs");
const { managedSkillDirectory } = await import("../server/skills.mjs");
const { taskEnvironment, createStage, packageDirectory, taskBash } = await import("../server/runtime/task-environment.mjs");
const { taskFileTools } = await import("../server/runtime/file-tools.mjs");
const skills = { mountForShell() {} };
const cleanup = dir => fs.rm(dir, { recursive: true, force: true });
after(async () => {
  db.close();
  await cleanup(directory);
});

async function start(identity, files = {}) {
  const stage = await createStage();
  return { stage, ...await taskEnvironment(stage, files, skills, false, identity) };
}

test("session cache reuses immutable bytes but each task mounts only its own requested snapshots", async () => {
  const identity = path.join(directory, "a.sqlite");
  const first = await start(identity);
  const file = await first.online.put("page.html", "one");
  assert.equal(file, path.join(first.stage, "online", "page.html"));
  assert.equal(await first.online.put("page.html", "one"), file);
  await first.online.put("history.html", "archived");
  await fs.writeFile(path.join(first.env.cwd, "scratch"), "secret");
  const inode = (await fs.stat(file)).ino;
  await cleanup(first.stage);

  const next = await start(identity);
  assert.equal(existsSync(file), false);
  assert.deepEqual(await fs.readdir(path.join(next.stage, "online")), []);
  assert.equal(existsSync(path.join(next.env.cwd, "scratch")), false);
  assert.deepEqual((await next.online.list()).sort(), ["history.html", "page.html"]);
  const snapshot = await next.online.put("page.html", "one");
  assert.notEqual(snapshot, file);
  assert.equal((await fs.stat(snapshot)).ino, inode);
  assert.deepEqual(await fs.readdir(path.dirname(snapshot)), ["page.html"]);
  const handle = await fs.open(snapshot);
  assert.equal(await next.online.put("page.html", "two"), snapshot);
  assert.equal(await handle.readFile("utf8"), "one");
  await handle.close();
  assert.equal(await fs.readFile(snapshot, "utf8"), "two");

  const other = await start(path.join(directory, "b.sqlite"));
  assert.deepEqual(await other.online.list(), []);
  const otherFile = await other.online.put("page.html", "other");
  assert.notEqual(otherFile, snapshot);
  await assert.rejects(taskEnvironment(other.stage, {}, skills, true, identity));
  assert.equal(await fs.readFile(otherFile, "utf8"), "other");
  await fs.writeFile(path.join(next.env.cwd, "paused"), "resume");
  const resumed = await taskEnvironment(next.stage, {}, skills, true, identity);
  assert.equal(existsSync(snapshot), false);
  assert.equal(await fs.readFile(path.join(next.env.cwd, "paused"), "utf8"), "resume");
  assert.equal(await resumed.online.put("page.html", "two"), snapshot);
  await removeTranscript(identity);
  assert.equal(existsSync(next.stage), false);
  assert.deepEqual(await (await start(identity)).online.list(), []);
  assert.equal(await fs.readFile(otherFile, "utf8"), "other");
  await other.online.clear();
  assert.equal(existsSync(otherFile), false);
  assert.deepEqual(await other.online.list(), []);
});

test("native tools can read published snapshots, never edit them or follow aliases to private data", async () => {
  const { online, env, inputs } = await start("native");
  const file = await online.put("page.html", "<i>已修改</i>");
  await assert.rejects(online.put("../work/private", "oops"));
  await assert.rejects(online.put("page.html", "oops", "../../bad"));
  const [read, write, edit] = taskFileTools(env.cwd, inputs);
  const call = (tool, args) => tool.execute(args, { env }, {});
  const result = await call(read, {path: file});
  assert.equal(result.output[0].text, "<i>已修改</i>");
  assert.ok((await call(write, { path: file, content: "oops" })).isError);
  assert.ok((await call(edit, { path: file, edits: [{oldText: "已修改", newText: "oops"}] })).isError);
  assert.ok((await call(read, { path: "../.session" })).isError);
  await fs.symlink(file, path.join(env.cwd, "alias"));
  assert.ok((await call(write, { path: "alias", content: "oops" })).isError);
  assert.equal(await fs.readFile(file, "utf8"), "<i>已修改</i>");
  const other = await start("native-other");
  assert.ok((await call(read, { path: await other.online.put("page.html", "private") })).isError);
  assert.ok(!(await call(write, { path: "scratch.csv", content: "product,price" })).isError);
  assert.equal(await fs.readFile(path.join(env.cwd, "scratch.csv"), "utf8"), "product,price");
});

test("imports accept generated files and original attachments and reject host paths, aliases and oversized files", async () => {
  const source = Buffer.from("列,值\nA,10\n");
  const { readImportFile, env } = await start("import", { "upload.csv": source });
  const work = env.cwd;
  await fs.writeFile(path.join(work, "upload.csv"), "edited");
  assert.deepEqual(await readImportFile("../inputs/upload.csv"), source);
  assert.equal((await readImportFile("upload.csv")).toString(), "edited");
  await fs.mkdir(path.join(work, "results"));
  await fs.writeFile(path.join(work, "results/data.xlsx"), source);
  assert.deepEqual(await readImportFile("./results/data.xlsx"), source);
  await fs.link(path.join(work, "upload.csv"), path.join(work, "link.csv"));
  await fs.symlink("../inputs", path.join(work, "links"));
  await fs.symlink("../inputs/upload.csv", path.join(work, "alias.csv"));
  await fs.writeFile(path.join(work, "large.csv"), "");
  await fs.truncate(path.join(work, "large.csv"), 51 * 1024 * 1024);
  for (const name of ["alias.csv", "links/upload.csv", "link.csv", "../.session", "missing.csv", "../inputs/network.py",
    path.join(directory, "workspace.sqlite"), "large.csv", "results", "bad\0.csv"]) {
    await assert.rejects(readImportFile(name), undefined, name);
  }
});

test("shell uses the same absolute snapshot after cd without write or cross-session access", async t => {
  if (process.platform !== "darwin" && !existsSync("/usr/bin/bwrap"))
    return t.skip("requires macOS sandbox-exec or Linux bubblewrap");
  const first = await start("bash-a"), second = await start("bash-b");
  const file = await first.online.put("page.html", "preview");
  assert.ok(path.isAbsolute(file));
  const env = {
    TASK_PROXY_PORT: "18745", TASK_PROXY_SOCKET: path.join(first.inputs, "test.sock"),
    TASK_PACKAGES: packageDirectory,
    TASK_WORKSPACE_SKILLS: managedSkillDirectory, SNAPSHOT: file,
    OTHER_FILE: await second.online.put("page.html", "private"),
  };
  const command = `
    set -e
    mkdir testenv
    cd testenv
    cp "$SNAPSHOT" copy.html
    cat copy.html
    python3 -c 'import mimetypes; mimetypes.init()'
    python3 -c 'import csv, sys; csv.writer(open("result.csv", "w")).writerow(["status", open(sys.argv[1]).read()])' "$SNAPSHOT"
    if (echo changed > "$SNAPSHOT") 2>/dev/null; then exit 11; fi
    if ln "$SNAPSHOT" link.html 2>/dev/null; then exit 12; fi
    ln -s "$SNAPSHOT" alias.html
    if (echo changed > alias.html) 2>/dev/null; then exit 13; fi
    if cat "$OTHER_FILE" 2>/dev/null; then exit 14; fi
    if cat ../../.session 2>/dev/null; then exit 15; fi
  `;
  try {
    const { stdout } = await promisify(execFile)(first.env.shellPath, ["-c", command], { cwd: first.env.cwd, env });
    assert.equal(stdout, "preview");
    assert.equal((await first.readImportFile("testenv/result.csv")).toString().trim(), "status,preview");
    assert.equal(await fs.readFile(file, "utf8"), "preview");
    assert.equal(await first.online.put("page.html", "revised"), file);
    const check = () => promisify(execFile)(first.env.shellPath,
      ["-c", 'cd testenv && cat copy.html "$SNAPSHOT"'], { cwd: first.env.cwd, env });
    const checks = await Promise.all([check(), check()]);
    for (const result of checks) assert.equal(result.stdout, "previewrevised");
  } catch (error) {
    if (process.platform === "linux" && /bwrap: .*namespace/.test(error.stderr)) return t.skip(error.stderr);
    throw error;
  }
});

test("macOS Bash explains heredoc permission failures and reads snapshots from the working directory",
  {skip:process.platform !== "darwin"}, async () => {
    const { env, online } = await start("heredoc");
    const file = await online.put("data.csv", "label,count\nA,17\nB,25\n");
    const bash = taskBash({ TASK_PROXY_PORT:"18745", SNAPSHOT:file });
    async function run(command) {
      let text = "";
      const api = { env, output(chunk) { text += chunk; }, retainedOutput: () => ({ text, truncated:false }) };
      return bash.execute({ command, timeout:10 }, api, {});
    }
    const script = `python3 - <<'PY'
import csv, os
with open(os.environ["SNAPSHOT"]) as rows:
    print(sum(int(row["count"]) for row in csv.DictReader(rows)))
PY`;
    const failed = await run('cd "$(dirname "$SNAPSHOT")" && ' + script);
    assert.ok(failed.isError);
    assert.notEqual(failed.structuredOutput.exitCode, 0);
    assert.match(failed.structuredOutput.output, /cannot create temp file for here document/);
    assert.equal(failed.diagnostics.at(-1).code, "heredoc_directory");
    assert.match(failed.diagnostics.at(-1).message, /initial working directory.*absolute path/);
    const retry = await run('[[ -n "$BASH_VERSION" ]] && ' + script);
    assert.equal(retry.structuredOutput.exitCode, 0);
    assert.equal(retry.structuredOutput.output.trim(), "42");
    const denied = await run('echo changed > "$SNAPSHOT"');
    assert.ok(denied.isError);
    assert.ok(!denied.diagnostics.some(d => d.code === "heredoc_directory"));
  });
