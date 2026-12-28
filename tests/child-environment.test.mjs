import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-children-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { createStage, taskBash, taskEnvironment } = await import("../server/runtime/task-environment.mjs");
const { taskFileTools } = await import("../server/runtime/file-tools.mjs");
const { openTaskNetwork } = await import("../server/runtime/task-network.mjs");
const { removeSessionOnline } = await import("../server/runtime/session-online.mjs");
const { discoverSkills, skillRuntime } = await import("../server/skills.mjs");
after(async () => {
  db.close();
  await fs.rm(directory, { recursive:true, force:true });
});

function call({ env, inputs }, name, args, platform) {
  const tool = taskFileTools(env.cwd, inputs, platform).find(t => t.name === name);
  return tool.execute(args, { env, agent: async () => ({}) }, {});
}

test("Linux file tools use the calling shell's private /tmp for screenshots and edits", async () => {
  const stage = await createStage();
  const parent = await taskEnvironment(stage, {}, skillRuntime(discoverSkills()), false, "tmp-tools");
  const child = await parent.childEnvironment("a");
  // Reproduce the bind mount backing directories even on hosts without bubblewrap.
  const tmp = path.join(stage, "tmp");
  const childTmp = path.join(stage, "tmp-" + path.basename(child.env.cwd));
  for (const dir of [tmp, childTmp]) await fs.mkdir(dir, { recursive: true });
  const linux = (task, name, args) => call(task, name, args, "linux");
  await fs.writeFile(path.join(tmp, "shot_modal.png"), Buffer.from(pixel, "base64"));
  await fs.writeFile(path.join(parent.env.cwd, "shot_modal.png"), "work");
  const shot = await linux(parent, "read", { path: "/tmp/shot_modal.png" });
  assert.equal(shot.output[0]?.mimeType, "image/png", shot.output[0]?.text || shot.diagnostics?.[0]?.message);
  assert.equal((await linux(parent, "read", { path: "shot_modal.png" })).output[0].text, "work");
  assert.ok((await linux(child, "read", { path: "/tmp/shot_modal.png" })).isError);
  assert.ok((await call(parent, "read", { path: "/tmp/shot_modal.png" }, "darwin")).isError);

  const file = "/tmp/nested/note.txt";
  for (const [task, content] of [[parent, "first"], [child, "second"]])
    assert.ok(!(await linux(task, "write", { path: file, content })).isError);
  assert.ok(!(await linux(child, "edit", { path: file, edits: [{ oldText: "second", newText: "edited" }] })).isError);
  assert.equal(await fs.readFile(path.join(childTmp, "nested/note.txt"), "utf8"), "edited");
  assert.equal(await fs.readFile(path.join(tmp, "nested/note.txt"), "utf8"), "first");

  await fs.symlink(tmp, path.join(childTmp, "alias"));
  for (const target of ["/tmp/../tmp/nested/note.txt", "/tmp/alias/nested/note.txt",
    "/tmp-other/unsafe", path.join(parent.env.cwd, "shot_modal.png")]) {
    assert.ok((await linux(child, "read", { path: target })).isError);
    assert.ok((await linux(child, "write", { path: target, content: "bad" })).isError);
  }
  assert.equal(await fs.readFile(path.join(tmp, "nested/note.txt"), "utf8"), "first");
});

test("child files, imports and recovery use the child conversation directory and original attachments", async () => {
  const stage = await createStage();
  const identity = "children";
  let loads = 0;
  const files = { "sales.csv": () => { loads++; return "original"; } };
  const skills = skillRuntime(discoverSkills());
  const parent = await taskEnvironment(stage, files, skills, false, identity);
  await fs.writeFile(path.join(parent.env.cwd, "sales.csv"), "parent");
  const file = await parent.online.put("doc.html", "version 1");
  const [a, b, again] = await Promise.all([1, 2, 1].map(parent.childEnvironment));
  assert.equal(a, again);
  assert.notEqual(a.env.cwd, b.env.cwd);
  assert.equal(loads, 1);
  const spill = await a.env.createTempDir("spill-", {});
  assert.equal(path.dirname(spill.value), a.env.cwd);
  await fs.writeFile(path.join(spill.value, "output"), "private");
  assert.equal((await call(a, "read", {path:"sales.csv"})).output[0].text, "original");
  assert.equal((await call(b, "read", {path:file})).output[0].text, "version 1");
  await parent.online.put("doc.html", "version 2");
  assert.equal((await call(a, "read", {path:file})).output[0].text, "version 2");
  assert.ok((await call(b, "write", {path:file, content:"oops"})).isError);
  assert.ok(!(await call(a, "write", {path:"sales.csv", content:"one"})).isError);
  assert.ok(!(await call(b, "write", {path:"sales.csv", content:"two"})).isError);
  for (const [task, value] of [[parent,"parent"],[a,"one"],[b,"two"]]) {
    assert.equal((await task.readImportFile("sales.csv")).toString(), value);
    assert.equal((await task.readImportFile("../inputs/sales.csv")).toString(), "original");
  }
  const otherFile = path.join(b.env.cwd, "sales.csv");
  await fs.symlink(otherFile, path.join(a.env.cwd, "alias"));
  for (const target of ["../work/sales.csv", otherFile, "alias"]) {
    assert.ok((await call(a, "read", {path:target})).isError);
    assert.ok((await call(a, "write", {path:target,content:"oops"})).isError);
    await assert.rejects(a.readImportFile(target));
  }
  for (const id of ["", "..", "../work", "a/b", null, -1])
    await assert.rejects(parent.childEnvironment(id));
  skills.load("workbook-analysis");
  const skill = "skills/workbook-analysis/SKILL.md";
  await Promise.all([a.mountSkills(), b.mountSkills().then(() => fs.access(path.join(b.env.cwd, skill)))]);
  assert.match((await call(a, "read", {path:skill})).output[0].text, /name: workbook-analysis/);
  assert.ok((await call(a, "write", {path:skill,content:"oops"})).isError);
  const restored = await taskEnvironment(stage, files, skills, true, identity);
  for (const [id, task, value] of [[1,a,"one"],[2,b,"two"]]) {
    const child = await restored.childEnvironment(id);
    assert.equal(child.env.cwd, task.env.cwd);
    assert.equal((await child.readImportFile("sales.csv")).toString(), value);
  }
  const nextStage = await createStage();
  const next = await taskEnvironment(nextStage, {}, skills, false, identity);
  const fresh = await next.childEnvironment(1);
  assert.notEqual(fresh.env.cwd, a.env.cwd);
  assert.equal(existsSync(path.join(fresh.env.cwd, path.basename(spill.value))), false);
  assert.ok((await call(fresh, "read", {path:path.join(spill.value, "output")})).isError);
  await assert.rejects(fresh.readImportFile("sales.csv"));
  await assert.rejects(fresh.readImportFile("../inputs/sales.csv"));
  await removeSessionOnline(identity);
  assert.equal(existsSync(stage), false);
  assert.equal(existsSync(nextStage), false);
  await assert.rejects(restored.childEnvironment(3), {code:"ENOENT"});
  assert.equal(existsSync(stage), false);
});

test("child Bash shares the network bridge, installed tools and snapshots but has a private home and tmp", async t => {
  const sandbox = process.platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  if (!existsSync(sandbox)) return t.skip("requires " + sandbox);
  const stage = await createStage();
  const parent = await taskEnvironment(stage, {"source.txt":"original"}, skillRuntime(discoverSkills()), false, "shell");
  const [a,b] = await Promise.all(["one","two"].map(parent.childEnvironment));
  await parent.online.put("doc.html", "current");
  const network = await openTaskNetwork(stage);
  t.after(() => network.close());
  const bash = taskBash(network.vars);
  async function run({env}, command) {
    let text = "";
    const api = {env, output(chunk) { text += chunk; }, retainedOutput:() => ({text,truncated:false})};
    const result = await bash.execute({command:"set -e\n" + command,timeout:15}, api, {});
    assert.equal(result.structuredOutput.exitCode, 0, text);
    return text.trim();
  }
  try {
    await run(parent, `
      echo parent > private.txt
      echo shared > ~/.local/lib/test-package
      mkdir -p .agents/skills/example
      echo skill > .agents/skills/example/SKILL.md
      if [[ $(uname -s) == Linux ]]; then echo parent > /tmp/private.txt; fi
    `);
  } catch (error) {
    if (process.platform === "linux" && /bwrap: .*namespace/.test(error.message)) return t.skip(error.message);
    throw error;
  }
  await run(b, `
    echo sibling > private.txt
    if [[ $(uname -s) == Linux ]]; then echo sibling > /tmp/private.txt; fi
  `);
  const result = await run(a, `
    test "$HOME" = "$PWD" && test "$TMPDIR" = "$PWD"
    test ! -e private.txt
    if [[ $(uname -s) == Linux ]]; then test ! -e /tmp/private.txt; fi
    for other in ../work/private.txt "../${path.basename(b.env.cwd)}/private.txt"; do
      if cat "$other" 2>/dev/null; then exit 11; fi
      if (echo bad > "$other") 2>/dev/null; then exit 12; fi
    done
    if (echo bad > ../online/doc.html) 2>/dev/null; then exit 13; fi
    if (echo bad > ../inputs/source.txt) 2>/dev/null; then exit 14; fi
    test "$(cat ../online/doc.html)" = current
    test "$(cat source.txt)" = original
    test "$(cat ~/.local/lib/test-package)" = shared
    test "$(cat .agents/skills/example/SKILL.md)" = skill
    python -c 'import http.client, os
client = http.client.HTTPConnection("127.0.0.1",int(os.environ["TASK_PROXY_PORT"]),timeout=5)
client.request("GET","/")
print(client.getresponse().status)'
  `);
  // A response from the task proxy proves the bridge works without going online.
  assert.equal(result, "403");
  assert.equal(await run(parent, "cat private.txt"), "parent");
  assert.equal(await run(b, "cat private.txt"), "sibling");
  await run(a, 'printf test > "$TMPDIR/note.txt"');
  assert.equal((await call(a, "read", {path:"$TMPDIR/note.txt"})).output[0].text, "test");
  assert.ok(!(await call(a, "edit", {path:"~/note.txt", edits:[{oldText:"test", newText:"updated"}]})).isError);
  assert.equal(await run(a, 'cat "$HOME/note.txt"'), "updated");
  if (process.platform === "linux") {
    await run(parent, `printf %s '${pixel}' | base64 -d | tee /tmp/shot_modal.png > /tmp/shot_on.png`);
    for (const name of ["shot_modal.png", "shot_on.png"]) {
      const shot = await call(parent, "read", {path:"/tmp/" + name});
      assert.equal(shot.output[0]?.mimeType, "image/png", shot.output[0]?.text);
      assert.equal(existsSync(path.join(parent.env.cwd, name)), false);
    }
    assert.equal((await call(parent, "read", {path:"/tmp/private.txt"})).output[0].text.trim(), "parent");
    assert.equal((await call(b, "read", {path:"/tmp/private.txt"})).output[0].text.trim(), "sibling");
    assert.ok((await call(a, "read", {path:"/tmp/private.txt"})).isError);
    assert.ok(!(await call(a, "write", {path:"/tmp/private.txt", content:"child"})).isError);
    assert.ok(!(await call(a, "edit", {path:"/tmp/private.txt", edits:[{oldText:"child", newText:"updated"}]})).isError);
    assert.equal(await run(a, "cat /tmp/private.txt"), "updated");
    assert.equal(await run(parent, "cat /tmp/private.txt"), "parent");
  }
});
