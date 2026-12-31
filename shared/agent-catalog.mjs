export const documentCellInstructions = "Use table:'T1' on each table op. set_cells takes cells:[{cell:'B1',value:3,align:'right'},{cell:'C1',formula:'=B1*2'}]. fill_range takes range plus value, formula or series:{start,step} or {values:[...]}, optional only_empty. Merge/unmerge by range, split by cell. Insert/delete rows or columns at cell with count. Insert needs side:'before' or 'after'. format_dates takes column and format:'YYYY-MM'. Cell images use cell and image_id or path to insert, one-based image_index to edit/delete. Optional alt,width,height on insert/edit.";

function grepDescription(patterns, details) {
  const example = JSON.stringify({ id: "file-id", patterns, literal: true });
  return [
    "Prefer this tool over Bash for online searches. Batch up to 16 terms in one call, e.g. " + example + ".",
    "Use either pattern for one term or patterns for several. With literal:true, | is plain text. Use literal:false (default) for regex alternatives.",
    details,
    "Use ignoreCase:true to fold case, limit per term, mode:'count' for totals only. Batch files with list.",
  ].join(" ");
}

export const toolDescriptions = {
  list_online_files: "List descendant IDs, titles, types and parents. Use parent_id:null at root. Read by id for content or snapshot path.",
  read_online_doc: "Read a document by id, including its embedded tables. Optional UTF-16 offset/limit. Use view:'tables' for table and block IDs, table:'T1' and range for cells. Formula cells return content and computed value or error. Batch with list. Use selection:true for a selection. Use version and file:'prd' together for history.",
  read_online_html: "Read HTML by id. Prefer view:'summary' for a compact preview or source excerpts with content_version. Use view:'rendered' for missing elements (offline DOM, optional CSS selector). Pass only id for complete source including scripts. Supports UTF-16 offset/limit, batch list, selection:true or historical version with file:'html'.",
  read_online_table: "Read a standalone workbook. Pass id for all sheets, sheet (ID or name) and range for cells. Batch across sheets with {id,list:[{sheet,range},...]}. Cells give address and content, formulas also give computed value or error. For tables inside a document use read_online_doc.",
  read_online_canvas: "Read a canvas by id for element IDs, text and geometry. Optional UTF-16 offset/limit. Batch with list.",
  grep_online_doc: grepDescription(
    ["Requirements", "Acceptance criteria"],
    "Search document source with optional context lines. Reuse content and snippet for prose edits or anchor for placement. Embedded cells give table, address and content. Formulas also give computed value or error. Use edit_online_doc for both.",
  ),
  grep_online_html: grepDescription(
    ["Model", "<select", "<input"],
    "Search HTML and scripts. For exact source edits use content, offset and content_version. preview_matches are DOM context for on_render only.",
  ),
  grep_online_table: grepDescription(
    ["Revenue", "Cost", "Margin"],
    "Search all sheets or one sheet and optional range. Matches sheet names, IDs, literal cells and formula source. Cell hits give sheet, name, address and content. Formulas also give computed value or error.",
  ),
  grep_online_canvas: grepDescription(
    ["Review", "Approve", "Reject"],
    "Search canvas IDs, types and labels. Matches give the editable owner's id, type, text, geometry and arrow endpoints when available. Edit by id and type.",
  ),
  read_online_image: "Inspect an embedded image by file id and image_id. Supply version and file only for history.",
  write_online_folder: "Create a folder with title and parent_id (null at root).",
  edit_online_folder: "Rename or move a folder by id with title or parent_id (null for root).",
  write_online_html: "Create a self-contained HTML prototype draft with title, parent_id (null at root) and either complete content or import_file:'page.html' for an existing task-local UTF-8 file. Returns id, content_version and inline script checks. Use edit_online_html for follow-ups.",
  edit_online_html: "Edit the current HTML by id and base_version. For <preview> elements use on_render for content and interactions, css for styles. For literal file source use list of exact old_text/new_text pairs, optionally with offset from grep_online_html for duplicates. Append body markup with append:true and content. Replace a whole page with replace_all:true and content or import_file:'page.html'.",
  write_online_doc: "Create a document or PRD. Supply rich HTML in content or use format:'markdown'. Optional operations use edit_online_doc table and media syntax against this content. Use parent_id:null at root.",
  edit_online_doc: "Edit a document by id. Replace unique old_text with new_text, batch replacements in list, or append content with append:true. For whole content use replace_all:true and base_version. Preserve existing tables. For tables/media send only id, base_version and operations. " + documentCellInstructions + " create_table takes headers:['Plan','Fee'],rows:[['Pro','10']]. import_file takes CSV/Excel path and table:'new' or table+cell. For media use {op:'insert_image',path:'chart.png',anchor:'B1',side:'after'} or {op:'insert_video',path:'clip.mp4'}. An existing image_id/video_id can replace path. Omit anchor and side to append. Formula errors roll back the batch.",
  write_online_table: "Create a standalone workbook with initial Sheet1. Add sheets and write formulas in operations. Formula errors roll back creation. Example: e.g. {op:'import_file',path:'sales.csv',sheet:'Sheet1'}. Use parent_id:null at root.",
  edit_online_table: "Edit a standalone workbook atomically using content_version as base_version for operations across sheets. For rename/move send only id and title or parent_id. Each op takes sheet ID/name except add_sheet. Add/rename with name. set_cells takes cells:[{cell:'B2',value:5},{cell:'C2',formula:'=B2*2'}]. fill_range takes range plus value, formula or series:{start,step} or {values:[...]} (axis:'row' down, 'column' right), optional only_empty. Formulas shift from top left. Use $ to lock. For cells or fills, style can stand alone, e.g. style:{bold:true,align:'center',background:'#eee',numberFormat:'0.00%'} or null to reset. Fill formulas shift from the top left, use $ for fixed references. Merge/unmerge by range. discard_covered:true requires permission. Row/column edits take one-based at and count. copy_values takes source:{id,sheet,range} and destination cell. import_file takes CSV/Excel path, cell, optional source_sheet/source_range. Sort last with {op:'sort_range',sheet:'S',range:'A2:D50',by:[{column:'B',direction:'desc'}]} excluding headers and totals. Formula errors roll back all changes. Correct and retry the full batch.",
  write_online_canvas: "Create a canvas using editable elements as in edit_online_canvas. Use parent_id:null at root.",
  edit_online_canvas: "Add or update canvas elements by ID. For rename/move send only id and title or parent_id. For shared drafts pass content_version as base_version. Delete IDs only via remove. Arrows are elements too. Explicit width and height must be greater than 0. For bound arrows use id,type:'arrow',from,to and omit coordinates and dimensions.",
  skill_load: "Load an available skill with name, or up to eight skills together with names. Returns instructions and package paths.",
  embed_view_screenshots: "Embed views of an existing HTML prototype in an existing PRD using document_id and html_id. Mark views with data-prd-view and image slots with matching data-prd-shot. Optionally implement showPrdView(name). Supply final_answer if this finishes the task. Use list for multiple pairs. Use edit_online_html to edit HTML separately. Use the refreshed PRD path for any necessary checks. Recapture only if a view is missing or incorrect.",
  subagent: "Delegate up to four independent tasks in parallel. Children can use all your tools except subagent. Each gets task and optional context, a private working directory and shared online drafts. Pass file IDs, never credentials. After delegation use the latest content_version as base_version for edits. On conflict reread and merge. Results follow task order.",
  compact_context: "Request native Pi compaction at a phase boundary. Put goals, file IDs, decisions and remaining work to preserve in focus. Automatic threshold and overflow compaction run independently.",
};

// Keep the settings catalog and the runtime use of names consistent.
export const toolGroups = {
  "在线工作区": [
    "list_online_files", "write_online_folder", "edit_online_folder",
    ...["doc", "html", "table", "canvas"].flatMap(type =>
      ["read", "write", "edit", "grep"].map(action => action + "_online_" + type)),
    "read_online_image", "embed_view_screenshots",
  ],
  "任务文件系统": ["read", "write", "edit", "bash"],
  "技能与会话": ["skill_load", "subagent", "compact_context"],
};
