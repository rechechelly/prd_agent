import { arr, nullable, obj, oneOf, opt, str, int, bool } from "@earendil-works/pi-schema";
import { onlineFileTypes } from "../../shared/workspace-files.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { defineOnlineTool, onlineBatchTool } from "./batch-tool.mjs";
import { documentFormat } from "./document-format.mjs";
import { evaluateField, workbookChecks } from "./workbook-calculation.mjs";
import { initialOperations, normalizeTableRequest, workbookQueryFields } from "./spreadsheet.mjs";

const id = str({ pattern: "\\S", description: "在线文件 ID，单项必填" });
const parentId = nullable(str({ pattern: "\\S" }), { description: "父节点 ID；根目录传 null" });

export function onlineFileTools(workspace, scope) {
  return [
    onlineBatchTool(workspace, {
      name: "write_online_file",
      normalize: normalizeTableRequest,
      strict: true,
      description: toolDescriptions.write_online_file,
      addressHint: "新建文件传 parent_id、title 和 type。根目录传 parent_id:null；修改已有文件请使用对应编辑工具。",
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
              "文档传 Markdown（format:markdown）或富文本 HTML；HTML 文件传完整源码并省略 format，画布传含 elements 的 JSON 字符串，工作簿省略 content。",
          }),
        ),
      }),
      execute: (target, args) => target.create(args),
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
      addressHint: "读文件传 id；统计传 sheet（工作表）或 table（文档表号）、含表头的 range 和 query:{metrics,...}。",
      description: toolDescriptions.read_online_file,
      parameters: obj({ id, selection: opt(bool({ description: "仅补读本轮绑定的文件选区时传 true。" })),
        evaluate: evaluateField,
        search: opt(str({ maxLength: 256, description: "工作簿只检索表名、ID 和表头摘要。用 id 即可获取全部表名，无需搜索。在文档正文或 HTML 源码中查找字面词（忽略大小写），返回精确原文、行号、偏移与上下文。同文件的多个词用 {id,list:[{search:词1},{search:词2}]}。offset 从指定 UTF-16 位置开始，limit 是最多命中数（默认 8，最多 32）。" })),
        view:opt(oneOf(["tables"], {description:"用于文档内表格和正文块清单。独立工作簿的工作表清单只传 id。"})), table:opt(str()), sheet:opt(str({description:"独立工作簿的工作表 id 或名称。"})), range:opt(str({description:"例如 B2:D8。"})),
        query: opt(obj({
          ...workbookQueryFields,
          top: opt(obj({
            metric: str({ minLength: 1, maxLength: 100, description: "metrics 中的 sum 或 count 指标名。" }),
            limit: int({ minimum: 1, maximum: 1000 }),
          }, { description: "与 group_by 搭配。按指标降序，top.row_share_percent 和 top.cumulative 依次返回各组占比、截至各名次的合计与占比。" })),
        }, { description: "只读统计工作表或文档表格。关联查询可用 lookup，key 是主表列，foreign_key 是唯一键。筛选、分组、指标和排名均放在 query 内，主表列用 A，关联表列用 lookup.A 等原列号。" })),
        table_offset:opt(int({minimum:0})), block_offset:opt(int({minimum:0})),
        version: opt(int()), file: opt(oneOf(["prd", "html"])), offset: opt(int()), limit: opt(int()) }),
      maxResultBytes: 256 * 1024,
      execute: (target, args, count) => target.read(args, Math.floor(40000 / count), scope),
    }),
    defineOnlineTool({
      name: "edit_online_file",
      description: toolDescriptions.edit_online_file,
      addressHint: "正文和源码的单处替换用 {id,old_text,new_text}，多处用 {id,list:[{old_text,new_text}]}。修改表格用 edit_online_table({id,base_version,operations})。",
      parameters: obj({
        id,
        title: opt(str()),
        parent_id: opt(parentId),
        content: opt(str({ description: "单处替换或追加的内容。整篇替换另传 replace_all:true 和 base_version。" })),
        format: documentFormat,
        replace_all: opt(bool({ description: "整篇替换时显式设为 true。" })),
        base_version: opt(str({ description: "读取结果中的 content_version。整篇替换必填，局部替换可传以验证版本一致。" })),
        append: opt(bool({ description: "向文档末尾追加，保留已有正文。" })),
        old_text: opt(str()),
        new_text: opt(str({description:"与 old_text 搭配，单处和批量替换使用相同字段。"})),
        list: opt(arr(obj({ old_text: str({ description: "原文中唯一匹配的非空片段。" }), new_text: str() }), { minItems: 1 })),
      }),
      execute: workspace.edit,
    }),
    defineOnlineTool({
      name: "list_online_files",
      replay: "safe",
      description: toolDescriptions.list_online_files,
      addressHint: "请传 parent_id；列根目录用 {parent_id:null}，列某个节点的后代时传该节点 ID。",
      parameters: obj({ parent_id: parentId, offset: opt(int()), limit: opt(int()) }),
      execute: workspace.list,
    }),
  ];
}
