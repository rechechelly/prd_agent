import { arr, nullable, obj, oneOf, opt, str, int, bool } from "@earendil-works/pi-schema";
import { isUtf8 } from "node:buffer";
import { onlineFileTypes, storedDocumentType } from "../../shared/workspace-files.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { defineOnlineTool, onlineBatchTool } from "./batch-tool.mjs";
import { loadImports } from "./table-import.mjs";
import { documentParameters, editTable } from "../agent/table-tool.mjs";
import { withDocumentOperations } from "./document-import.mjs";
import { editDocumentTables } from "../agent/document-tables.mjs";
import { canvasElements } from "./canvas-tools.mjs";
import { grepOnline } from "./typed-search.mjs";
import { onlineReader, onlineToolType } from "./tool-types.mjs";
import { documentContent, documentFormat } from "./document-format.mjs";
import { initialOperations, normalizeTableRequest, validateInitialOperations } from "./spreadsheet.mjs";

const id = str({pattern:"\\S"});
const parentId = nullable(str({pattern:"\\S"}));
const destination = {parent_id:parentId, title:str({minLength:1})};
const htmlImport = opt(str({minLength:1}));
const location = {id, title:opt(str()), parent_id:opt(parentId)};
const textEdits = {
  ...location, base_version:opt(str()),
  content:opt(str()), replace_all:opt(bool()), old_text:opt(str()), new_text:opt(str()),
  list:opt(arr(obj({old_text:str(), new_text:str()}), {minItems:1})),
};
const docEdits = {...textEdits, format:documentFormat, append:opt(bool())};

// Resolve the file only during execution. Keep the source out of model arguments
// and let ordinary draft writes perform the final version and size checks.
async function importHtml(workspace, { import_file: path, ...args }, editing) {
  const type = editing ? storedDocumentType(workspace.source({ id: args.id }).type) : onlineFileTypes[args.type];
  if (type !== onlineFileTypes.html) throw Error("顶层 import_file 仅适用于 HTML 文件。表格导入请使用 operations 中的 import_file。");
  if (editing && (args.replace_all !== true || !args.base_version))
    throw Error("导入替换 HTML 需要 replace_all:true 和 base_version（原文件的 content_version）。");
  const conflict = ["content", "format", "operations", "old_text", "new_text", "list", "append"].find(k => args[k] !== undefined);
  if (conflict) throw Error("import_file 不能与 " + conflict + " 同时使用。");
  if (typeof path !== "string" || !/\.html?$/i.test(path) || /^(?:\/|[a-z]+:)|[\\\0]/i.test(path) || path.split("/").includes(".."))
    throw Error("import_file 请传当前任务目录内的相对路径，例如 outputs/page.html。");
  if (!workspace.readImportFile) throw Error("当前环境无法读取任务文件，请使用 content。");
  const bytes = await workspace.readImportFile(path);
  if (!isUtf8(bytes) || bytes.includes(0)) throw Error("import_file 需要不含空字符的 UTF-8 HTML 文件。");
  const content = bytes.toString("utf8");
  if (!content.trim()) throw Error("导入的 HTML 文件为空。");
  return { ...args, content };
}

async function createFile(target, args) {
  if (args.import_file !== undefined) return target.create(await importHtml(target, args, false));
  if (args.type !== "spreadsheet" || !args.operations?.some(op => op.op === "import_file")) return target.create(args);
  validateInitialOperations(args.operations);
  return target.create(args, await loadImports(args.operations, target.readImportFile));
}

function createTypedFile(workspace, name, parameters, execute, extra = {}) {
  return onlineBatchTool(workspace, {
    name, parameters, strict:true, description:toolDescriptions[name],
    addressHint:"Pass title and parent_id (null at root).", execute, ...extra,
  });
}

function htmlTools(workspace) {
  return [
    createTypedFile(workspace, "write_online_html",
      obj({...destination, content:opt(str()), import_file:htmlImport}),
      (target, args) => createFile(target, {...args, type:"html"})),
    defineOnlineTool({
      workspace,
      name:"edit_online_html",
      description:toolDescriptions.edit_online_html,
      parameters:obj({...textEdits, import_file:htmlImport}),
      strict:true,
      addressHint:"Use id and a unique old_text/new_text pair or list. For a full page use replace_all:true, base_version and content or import_file.",
      async execute(args) {
        if (storedDocumentType(workspace.target(args.id).type) !== onlineFileTypes.html)
          throw Error("仅适用于 HTML 原型，请核对文件类型和 ID。");
        return workspace.edit(args.import_file === undefined ? args : await importHtml(workspace, args, true));
      },
    }),
  ];
}

function documentTools(workspace) {
  return [
    onlineBatchTool(workspace, {
      name:"write_online_doc",
      description:toolDescriptions.write_online_doc,
      ...documentParameters({...destination, content:opt(str()), format:documentFormat}),
      addressHint:"Pass title and parent_id. Use content and/or operations.",
      async execute(target, {operations, format, content, ...args}) {
        const html = documentContent(content, format, true);
        if (!operations) return target.create({...args, type:"document", content:html});
        return withDocumentOperations(target, operations, edits => {
          const result = editDocumentTables(html ?? "", edits);
          return {...target.create({...args, type:"document", content:result.html}), results:result.results};
        });
      },
    }),
    defineOnlineTool({
      workspace,
      name:"edit_online_doc",
      description:toolDescriptions.edit_online_doc,
      ...documentParameters(docEdits),
      addressHint:"Pass id and a text edit, or id, base_version and operations.",
      execute(args) {
        if (storedDocumentType(workspace.target(args.id).type) !== onlineFileTypes.document)
          throw Error("仅适用于文档，请核对文件类型和 ID。");
        if (!args.operations) return workspace.edit(args);
        const {id, base_version, operations, ...extra} = args;
        if (!base_version || Object.keys(extra).length)
          throw Error("表格或媒体操作只需 id、base_version、operations。正文替换请另行提交。");
        return editTable(workspace, null, {id, base_version, operations});
      },
    }),
  ];
}

const paging = { offset: opt(int({minimum:0})), limit: opt(int({minimum:1})) };
const tables = { table: opt(str()), range: opt(str()) };
const sheets = { sheet: opt(str()), range: opt(str()) };
const term = str({minLength:1, maxLength:256});
const search = {
  pattern: opt(term), patterns: opt(arr(term, {minItems:1, maxItems:16})),
  literal: opt(bool({description:"Match plain text instead of regular expressions."})),
  ignoreCase: opt(bool()), mode: opt(oneOf(["content","count"])),
  offset: paging.offset, limit: opt(int({minimum:1, maximum:100})),
  context: opt(int({minimum:0, maximum:10, description:"Extra lines per side. Long lines are clipped."})),
};

function lookupTools(workspace, scope, type) {
  const text = type === "doc" || type === "html";
  const reference = text ? {
    selection: opt(bool()), version: opt(int({minimum:0})),
    file: opt(oneOf([type === "doc" ? "prd" : "html"])),
  } : {};
  const read = "read_online_" + type, grep = "grep_online_" + type;
  const cells = type === "table" ? sheets : type === "doc" ? tables : {};
  const grepFields = {id, ...reference, ...(type === "table" && sheets), ...search};
  function checkTarget(target, args) {
    const node = target.source(args);
    if (onlineToolType(node.type) !== type)
      throw Error("文件类型不符，请用 " + onlineReader(node.type) + " 读取目标。文档内表格属于文档。");
  }
  return [
    onlineBatchTool(workspace, {
      name: read, description: toolDescriptions[read], strict:true, readOnly:true,
      batchContext: {
        fields: ["id", ...Object.keys(reference), ...Object.keys(cells)],
        merge: (defaults, item) => ({...defaults, ...item}),
      },
      addressHint: "Pass the file id. Use " + grep + " with patterns for searches.",
      parameters: obj({
        id, ...reference, ...cells, ...(type !== "table" && paging),
        ...(type === "doc" && {view:opt(oneOf(["tables"])),
          table_offset:opt(int({minimum:0})), block_offset:opt(int({minimum:0}))}),
      }),
      // A requested full source must survive Pi's default byte limit.
      maxResultBytes: Infinity,
      execute(target, args) {
        checkTarget(target, args);
        return target.read(args, scope);
      },
    }),
    onlineBatchTool(workspace, {
      name: grep, description: toolDescriptions[grep], strict:true, readOnly:true,
      batchContext: {
        fields:Object.keys(grepFields),
        merge:(defaults, item) => ({...defaults, ...item}),
        // A batch may search multiple sheets of the same revision.
        ...(type === "table" && {createState:() => new WeakMap()}),
      },
      parameters: obj(grepFields),
      addressHint:"Pass id with pattern or patterns. Set literal:true for literal text.",
      execute(target, args, context, state) {
        checkTarget(target, args);
        return grepOnline(target, type, args, scope, context?.abortSignal, state);
      },
    }),
  ];
}

export function onlineFileTools(workspace, scope) {
  return [
    ...["doc", "html", "table", "canvas"].flatMap(type => lookupTools(workspace, scope, type)),
    createTypedFile(workspace, "write_online_folder", obj(destination),
      (target, args) => target.create({...args, type:"folder"})),
    defineOnlineTool({
      workspace, name:"edit_online_folder", description:toolDescriptions.edit_online_folder,
      parameters:obj(location), strict:true,
      execute(args) {
        if (workspace.target(args.id).type !== onlineFileTypes.folder)
          throw Error("仅适用于文件夹，请用对应文件类型的编辑工具。");
        return workspace.edit(args);
      },
    }),
    defineOnlineTool({
      name: "list_online_files",
      replay: "safe",
      description: toolDescriptions.list_online_files,
      addressHint: "Pass parent_id:null to list the root, or a parent ID to list its descendants.",
      parameters: obj({ parent_id: parentId, offset: opt(int()), limit: opt(int()) }),
      execute: workspace.list,
    }),
    ...documentTools(workspace),
    ...htmlTools(workspace),
    createTypedFile(workspace, "write_online_table", obj({...destination, operations:initialOperations}),
      (target, args) => createFile(target, {...args, type:"spreadsheet"}), {normalize:normalizeTableRequest}),
    createTypedFile(workspace, "write_online_canvas", obj({...destination, elements:canvasElements}),
      (target, {elements, ...args}) => target.create({...args, type:"canvas", content:JSON.stringify({elements})})),
  ];
}
