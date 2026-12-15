import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-packages-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { createStage, taskBash, taskEnvironment } = await import("../server/runtime/task-environment.mjs");
const { openTaskNetwork } = await import("../server/runtime/task-network.mjs");
after(async () => {
  db.close();
  await fs.rm(directory, { recursive: true, force: true });
});

async function runTask(identity, command) {
  const stage = await createStage();
  const { env } = await taskEnvironment(stage, {}, { mountForShell() {} }, false, identity);
  const network = await openTaskNetwork(stage);
  try {
    let text = "";
    const api = { env, output(chunk) { text += chunk; }, retainedOutput: () => ({ text, truncated: false }) };
    const result = await taskBash(network.vars).execute({ command: "set -e\n" + command, timeout: 45 }, api, {});
    assert.equal(result.structuredOutput.exitCode, 0, text);
    return text.trim();
  } finally {
    network.close();
    await fs.rm(stage, { recursive: true, force: true });
  }
}

// Build both archives inside the first task, without package registries or build tools.
const packages = String.raw`
import io, tarfile, zipfile

info = "ps_fixture-1.0.dist-info/"
with zipfile.ZipFile("ps_fixture-1.0-py3-none-any.whl", "w") as wheel:
    wheel.writestr("ps_fixture.py", "value = 42\ndef main(): print(value)\n")
    wheel.writestr(info + "METADATA", "Metadata-Version: 2.1\nName: ps-fixture\nVersion: 1.0\n")
    wheel.writestr(info + "WHEEL", "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
    wheel.writestr(info + "entry_points.txt", "[console_scripts]\nps-python = ps_fixture:main\n")
    wheel.writestr(info + "RECORD", "".join(name + ",,\n" for name in wheel.namelist() + [info + "RECORD"]))

with tarfile.open("fixture.tgz", "w:gz") as archive:
    def add(name, data):
        entry = tarfile.TarInfo("package/" + name)
        entry.size = len(data)
        entry.mode = 0o755 if name == "cli.js" else 0o644
        archive.addfile(entry, io.BytesIO(data))
    add("package.json", b"""{"name":"ps-fixture","version":"1.0.0","main":"index.js","bin":{"ps-node":"cli.js"}}""")
    add("index.js", b"module.exports = 73;")
    add("cli.js", b"""#!/usr/bin/env node\nconsole.log(require("./index.js"))\n""")
`;

test("Bash shares installed packages and CLIs across sessions but discards task files", async t => {
  const sandbox = process.platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  if (!existsSync(sandbox)) return t.skip(`requires ${sandbox}`);
  try {
    await runTask("install", `
      touch scratch.txt
      python3 -c '${packages}'
      pip install --no-index --no-deps ./ps_fixture-1.0-py3-none-any.whl
      npm install --offline --no-audit --no-fund --ignore-scripts ./fixture.tgz
    `);
  } catch (error) {
    if (process.platform === "linux" && /bwrap: .*namespace/.test(error.message)) return t.skip(error.message);
    throw error;
  }
  const output = await runTask("reuse", `
    test ! -e scratch.txt
    test ! -e fixture.tgz
    python3 -c 'import ps_fixture; print(ps_fixture.value)'
    ps-python
    node -e 'console.log(require("ps-fixture"))'
    node --input-type=module -e 'import value from "ps-fixture"; console.log(value)'
    ps-node
  `);
  assert.deepEqual(output.split("\n"), ["42", "42", "73", "73", "73"]);
});
