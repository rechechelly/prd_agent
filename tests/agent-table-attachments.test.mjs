import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import ExcelJS from "exceljs";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-table-attachments-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const { uploadAttachment } = await import("../server/attachments/attachments.mjs");
const { prepareReferences } = await import("../server/agent/context.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
const { documentCompletionTools } = await import("../server/models/document-completion-tools.mjs");

function upload(name, bytes) {
  const request = Readable.from([bytes]);
  request.headers = { "content-length": String(bytes.length) };
  return uploadAttachment(request, name);
}

test("CSV and TSV references expose the original bytes and a bounded text preview, and import beyond the preview", async () => {
  const csv = Buffer.from("\uFEFFAccount,Amount,Notes\r\n" + ("00001,0," + "a".repeat(45) + "\r\n").repeat(40000) + "00234,98,End");
  const tsv = Buffer.from("\uFEFF名称\t金额\r\n张三\t123\r\n", "utf16le");
  const files = {};
  const sales = await upload("Sales.CSV", csv);
  const names = await upload("名单.tsv", tsv);
  const { list } = await prepareReferences([], [sales, names, sales], files);
  assert.equal(list.length, 2);
  assert.equal(Object.keys(files).length, 2);
  assert.match(list[0].preview, /^Account,Amount,Notes/);
  assert.ok(list[0].preview.length <= 4000);
  assert.match(list[1].preview, /张三\t123/);
  assert.deepEqual(Buffer.from(files[list[0].originalFile]()), csv);
  assert.deepEqual(Buffer.from(files[list[1].originalFile]()), tsv);
  const source = { id: "source", type: "文档", title: "Source" };
  const workspace = onlineWorkspace([source], source.id, undefined, { readImportFile: name => Buffer.from(files[name]()) });
  const write = onlineFileTools(workspace).find(tool => tool.name === "write_online_table");
  const result = await write.execute({
    title:"Report", parent_id:null,
    operations:[
      { op:"import_file", path:list[0].originalFile, source_range:"A40002:B40002", sheet:"Sheet1" },
      { op:"import_file", path:list[1].originalFile, source_range:"A2:B2", sheet:"Sheet1", cell:"A2" },
    ],
  });
  assert.equal(result.isError, false, result.output[0].text);
  const { id } = JSON.parse(result.output[0].text);
  const cells = workspace.target(id).workbook.sheets[0].cells;
  assert.deepEqual([cells.A1.value,cells.B1.value,cells.A2.value,cells.B2.value], ["00234",98,"张三",123]);
});

test("oversized Excel text previews do not block access to the uploaded workbook", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Metrics");
  for (let i = 0; i < 120; i++) sheet.addRow(["notes".repeat(4000)]);
  sheet.addRow(["end"]);
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const files = {};
  const { list: [ref] } = await prepareReferences([], [await upload("Notes.xlsx", bytes)], files);
  assert.match(files[ref.file], /truncated.*originalFile/);
  assert.deepEqual(Buffer.from(files[ref.originalFile]()), bytes);
  assert.equal(ref.content, undefined);
});

test("reject binary input masquerading as CSV and unsupported attachment extensions", async () => {
  await assert.rejects(upload("binary.csv",Buffer.from([0,1,2,3])), {status:422});
  await assert.rejects(upload("test.cmd",Buffer.from("x,y")), {status:415});
});

test("import errors identify path for both destinations and scoped imports cannot create tables", () => {
  const workbook = onlineTableTool({});
  const doc = onlineFileTools({}).find(tool => tool.name === "edit_online_doc");
  const selected = onlineTableTool({}, {fileId:"doc",table:"T1"});
  const args = target => ({id:"doc", base_version:"v", operations:[{op:"import_file", ...target}]});
  for (const target of [{sheet:"Sales"},{table:"T1"},{table:"new"}]) {
    const tool = target.sheet ? workbook : doc;
    assert.throws(() => tool.prepareArguments(args(target)), /operations\.0\.path/);
  }
  assert.throws(() => selected.prepareArguments(args({table:"new",path:"notes.csv"})), /operations\.0\.table/);
  assert.doesNotMatch(JSON.stringify(documentCompletionTools({doc:"doc",cellContext:{table:"T1"}})), /import_file/);
});
