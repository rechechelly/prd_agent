---
name: prd-writing
description: Design a product feature, write or review a PRD, or maintain its companion interactive prototype. For standalone HTML creation or local changes to fields, styling or interactions, use online file tools directly.
---

# Product requirements and interactive prototypes

Follow the user's requested scope and language. Answer questions directly. Modify an existing artifact in place for local iterations. For a new page specification with a companion prototype, deliver an editable PRD and a self-contained HTML file. Use the attached writing rules or read [the rules](generation-prompt.txt) if absent.

## Deliver in PaperSail

1. Start from supplied file IDs, text, images and selections. For pasted HTML or code, extract relevant sections from the attachment’s file path using read or a local script. Reopen that path after compaction if needed. For mock designs, use supplied examples or placeholders and only fetch live data when requested. Search for headings, UI copy or identifiers via read_online_file({id,search}). Batch independent clues with {id,list:[{search:"..."},{search:"..."}]}. Keep image IDs intact. Use read_online_image for missing originals.
2. Write the business rules to the target PRD first. Stop after the requested section for a partial update. Summarize metric definitions, filters and error states in concise tables. For an empty document use edit_online_file({id,append:true,content}). Otherwise batch unique replacements against the same version. For existing tables read view:"tables", then edit_online_table with base_version and operations targeted by table. Use set_cells, fill_range, insert_image, edit_image or delete_image as appropriate. For CSV or Excel values use {"op":"import_file","table":"T1","cell":"A2","path":"metrics.csv"}. To append a table use table:"new" and omit cell.
3. If a companion prototype is requested, call write_online_file with parent_id set to the PRD ID, title ending in .html, type:"html" and complete source as content. Reuse the returned ID and content_version for revisions. Only matching titles of the same type under the same parent conflict. Share sample data across metrics, charts, filters and lists. For existing prototypes follow fields to render functions. For broad edits read the full source once with read_online_file({id}), omitting offset and limit. Batch changes with edit_online_file({id,base_version,list}) and verify the receipt.
4. Run Bash in the task's initial working directory without cd. Use this task's read-only path (e.g. ../online/page.html) and content_version. If the snapshot is missing, call read_online_file({id}). Submit edits through online tools, then validate the refreshed snapshot at the same path. Local copies stay on the copied version.
5. For screenshots use embed_view_screenshots({document_id,html_id}) once. Supply final_answer in the user's language only when this is the final action. The host handles browser capture. State which external dependencies are simulated.

For explicitly offline deliverables keep the prototype in the root, the specification under docs/ and images in docs/assets/<slug>/. Use relative links and inline styles. See [prototype](references/prototype.md), [document](references/document.md), [example](references/example.md), [verification](references/screenshots-and-qa.md) and [template](assets/prd-template.html).
