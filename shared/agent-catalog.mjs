export const documentCellInstructions = "Use table:'T1' on each table op. set_cells takes cells:[{cell:'B1',value:3,align:'right'},{cell:'C1',formula:'=B1*2'}]. fill_range takes range plus value, formula or series:{start,step} or {values:[...]}, optional only_empty. Merge/unmerge by range, split by cell. Insert/delete rows or columns at cell with count. Insert needs side:'before' or 'after'. format_dates takes column and format:'YYYY-MM'. Cell images use cell and image_url or path to insert, one-based image_index to edit/delete. Optional alt,width,height on insert/edit.";

export const toolDescriptions = {
  list_online_files: "List online file IDs, titles, types and parents without fetching contents. Omit parent_id for the root.",
  get_online_file: "Check out a file by id. Returns a working path for local tools. Reuses local edits. On conflict the path holds the latest version and recovery_path holds your edits. Optional image_url inspects one image from this file. Use an exact URL from image_urls or the source.",
  commit_online_file: "Validate ONE file and submit for user review. Edit by id, optionally title or parent_id to rename/move. Create with path, type, title and parent_id (null at root). Folders need no path. Only for explicit deletion requests, propose removal of a saved leaf file with {id,delete:true}. Creation and deletion require user acceptance. Fix errors locally and retry. Include final_answer only on the final submission.",
  grep: "Find matching lines in a working text file or directory. Regex by default. Optional literal and ignoreCase. Results include paths and line numbers.",
  find: "Find working files by glob, e.g. *.html. Optional path scopes the search to a directory.",
  skill_load: "Load a skill by name or several with names. Returns instructions and package paths.",
  embed_view_screenshots: "Insert screenshots from a local HTML prototype into matching local document img[data-prd-shot] slots. Match data-prd-view or showPrdView(name). Writes static src URLs and returns image_urls in view order. Commit the updated document separately.",
  subagent: "Delegate up to four independent tasks. Children have private working copies and share submitted drafts. Pass IDs, never credentials. Use get_online_file after a child updates a file. Results follow task order.",
  compact_context: "Request native Pi compaction. Use focus for goals, IDs, decisions and remaining work.",
};

export const toolGroups = {
  "在线工作区": ["list_online_files", "get_online_file", "commit_online_file", "embed_view_screenshots"],
  "任务文件系统": ["read", "write", "edit", "bash", "grep", "find"],
  "技能与会话": ["skill_load", "subagent", "compact_context"],
};
