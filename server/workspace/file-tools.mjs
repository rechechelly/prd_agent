import { arr, nullable, obj, oneOf, opt, str, int, bool } from "@earendil-works/pi-schema";
import { onlineFileTypes } from "../../shared/workspace-files.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { defineOnlineTool, onlineBatchTool } from "./batch-tool.mjs";
import { loadImports } from "./table-import.mjs";
import { documentFormat } from "./document-format.mjs";
import { evaluateField, workbookChecks } from "./workbook-calculation.mjs";
import { initialOperations, normalizeTableRequest, validateInitialOperations, workbookQueryFields } from "./spreadsheet.mjs";

const id = str({ pattern: "\\S", description: "Online file ID. Required for a single request." });
const parentId = nullable(str({ pattern: "\\S" }), { description: "Parent ID, or null at the root." });

export function onlineFileTools(workspace, scope) {
  return [
    onlineBatchTool(workspace, {
      name: "write_online_file",
      normalize: normalizeTableRequest,
      strict: true,
      description: toolDescriptions.write_online_file,
      addressHint: "Create with parent_id, title and type. Use parent_id:null for the root. Use the appropriate edit tool for existing files.",
      parameters: obj({
        parent_id: parentId,
        title: str({ minLength: 1 }),
        format: documentFormat,
        type: oneOf(Object.keys(onlineFileTypes)),
        operations: initialOperations,
        ...workbookChecks,
        content: opt(
          str({
            description:
              "For documents use Markdown (format:markdown) or rich HTML. For HTML pass complete source and omit format. For a canvas use a JSON string with elements. For spreadsheets omit content.",
          }),
        ),
      }),
      async execute(target, args) {
        if (args.type !== "spreadsheet" || !args.operations?.some(op => op.op === "import_file")) return target.create(args);
        validateInitialOperations(args.operations);
        return target.create(args, await loadImports(args.operations, target.readImportFile));
      },
    }),
    onlineBatchTool(workspace, {
      name: "read_online_file",
      strict: true,
      readOnly: true,
      batchContext: {
        fields: ["id", "table", "sheet", "range"],
        merge(defaults, item) {
          const inherited = {...defaults};
          if (item?.table !== undefined) delete inherited.sheet;
          if (item?.sheet !== undefined) delete inherited.table;
          return {...inherited, ...item};
        },
      },
      addressHint: "Pass id. For analytics specify sheet or document table, a range including headers and query:{metrics,...}.",
      description: toolDescriptions.read_online_file,
      parameters: obj({ id, selection: opt(bool({ description: "Set true only to read the attached selection." })),
        evaluate: evaluateField,
        search: opt(str({ maxLength: 256, description: "Literal search in document text or HTML source. Workbook search covers only sheet names, IDs and header summaries. Pass id alone for all sheet names." })),
        view:opt(oneOf(["tables"], {description:"List document tables and blocks. For a workbook sheet list pass id alone."})), table:opt(str()), sheet:opt(str({description:"Worksheet ID or name."})), range:opt(str({description:"For example B2:D8."})),
        query: opt(obj({
          ...workbookQueryFields,
          top: opt(obj({
            metric: str({ minLength: 1, maxLength: 100, description: "Name of a sum or count in metrics." }),
            limit: int({ minimum: 1, maximum: 1000 }),
          }, { description: "Use with group_by to rank descending. Read row shares and running totals from top.row_share_percent and top.cumulative." })),
        }, { description: "Read-only worksheet or document table aggregation. For joins use lookup with main key and unique foreign_key." })),
        table_offset:opt(int({minimum:0})), block_offset:opt(int({minimum:0})),
        version: opt(int()), file: opt(oneOf(["prd", "html"])),
        offset: opt(int({ minimum: 0, description: "UTF-16 start offset, default 0. Read to the end of the source when limit is omitted." })),
        limit: opt(int({ minimum: 1, description: "Optional maximum characters to read, or match count for search." })) }),
      // Pi otherwise truncates the serialized JSON at its default byte limit.
      maxResultBytes: Infinity,
      execute: (target, args) => target.read(args, scope),
    }),
    defineOnlineTool({
      workspace,
      name: "edit_online_file",
      description: toolDescriptions.edit_online_file,
      addressHint: "Use {id,old_text,new_text} for one change, {id,list:[{old_text,new_text}]} for several.",
      parameters: obj({
        id,
        title: opt(str()),
        parent_id: opt(parentId),
        content: opt(str({ description: "Replacement or appended content. For the whole file supply replace_all:true and base_version." })),
        format: documentFormat,
        replace_all: opt(bool({ description: "Set true explicitly to replace all content." })),
        base_version: opt(str({ description: "Use the read content_version. Required for full replacements and optional for local edits." })),
        append: opt(bool({ description: "Append to the document and keep existing content." })),
        old_text: opt(str()),
        new_text: opt(str({description:"Use with old_text for both single and batched edits."})),
        list: opt(arr(obj({ old_text: str({ description: "A nonempty unique exact substring." }), new_text: str() }), { minItems: 1 })),
      }),
      execute: workspace.edit,
    }),
    defineOnlineTool({
      name: "list_online_files",
      replay: "safe",
      description: toolDescriptions.list_online_files,
      addressHint: "Pass parent_id:null to list the root, or a parent ID to list its descendants.",
      parameters: obj({ parent_id: parentId, offset: opt(int()), limit: opt(int()) }),
      execute: workspace.list,
    }),
  ];
}
