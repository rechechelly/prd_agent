---
name: prd-writing
description: Write, update or review a page PRD and its requested companion prototype. For standalone HTML creation or edits, use online file tools directly.
---

# Page descriptions and HTML prototypes

Describe what users see on the requested pages and dialogs. Follow the user's language and requested deliverables. Update existing files in place. Use the attached writing rules or read [the rules](generation-prompt.txt) if absent.

## Deliver in PaperSail

1. Start from supplied file IDs, text, images and selections. For pasted HTML or code, extract relevant sections from the attachment’s file path using read or a local script. Reopen that path after compaction if needed. For mock designs, use supplied examples or placeholders and only fetch live data when requested. Search for headings, UI copy or identifiers via read_online_file({id,search}). Batch independent clues with {id,list:[{search:"..."},{search:"..."}]}. Keep image IDs intact. Use read_online_image for missing originals.
2. Write the page description in the editable PRD first. For a partial update, edit only the requested section. For an empty document use edit_online_file({id,append:true,content}). Otherwise batch unique replacements against the same version. For existing tables read view:"tables", then edit_online_table with base_version and operations targeted by table. Use set_cells, fill_range, insert_image, edit_image or delete_image as appropriate. For CSV or Excel values use {"op":"import_file","table":"T1","cell":"A2","path":"metrics.csv"}. To append a table use table:"new" and omit cell.
3. For a new companion prototype, call write_online_file with parent_id set to the PRD ID, title ending in .html, type:"html" and complete source as content. Reuse the returned ID and content_version for revisions. For broad edits to an existing prototype read the source once with read_online_file({id}), omitting offset and limit. Batch local changes with edit_online_file({id,base_version,list}) and verify the receipt.
4. If using Bash, stay in the task's initial working directory without cd. Use this task's read-only path (e.g. ../online/page.html) and content_version. If the snapshot is missing, call read_online_file({id}). Submit edits through online tools. Check the changed content on the refreshed snapshot at the same path.
5. For a PRD illustrated with prototype screenshots, use embed_view_screenshots({document_id,html_id}) once. Supply final_answer in the user's language only when this is the final action. The host handles browser capture.

For explicitly offline deliverables keep the prototype in the root, the specification under docs/ and images in docs/assets/<slug>/. Use relative links and inline styles. See [prototype](references/prototype.md), [document](references/document.md), [example](references/example.md), [verification](references/screenshots-and-qa.md) and [template](assets/prd-template.html).
