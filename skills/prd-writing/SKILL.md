---
name: prd-writing
description: Write, update or review a page PRD and its requested companion prototype. For standalone HTML creation or edits, use online file tools directly.
---

# Page descriptions and HTML prototypes

Keep the PRD brief. For a small change, describe only what changes and where. Update existing files in place. Use the attached writing rules or read [the rules](generation-prompt.txt) if absent.

## Deliver in PaperSail

For a captured webpage, read `outline_file` when available for a short UI text index. Use supplied screenshots for layout and the original `file` for details missing from the index.

1. Start from supplied file IDs, text, images and selections. For pasted HTML or code, extract relevant sections from the attachment’s file path using read or a local script. Reopen that path after compaction if needed. For mock designs, use supplied examples or placeholders and only fetch live data when requested. Search for headings, UI copy or identifiers via read_online_file({id,search}). Batch independent clues with {id,list:[{search:"..."},{search:"..."}]}. Keep image IDs intact. Use read_online_image for missing originals.
2. Write a PRD only on request. Use write_online_doc({parent_id,title,content,operations}) for a new document. Supply rich HTML or format:"markdown" for content. Operations are optional and apply to this content. For each edit use the latest content_version as base_version. Append prose via edit_online_doc({id,base_version:content_version,append:true,content}) or batch unique replacements in list. Send table and media operations separately via edit_online_doc({id,base_version,operations}). Use read_online_file({id,view:"tables"}) for missing anchors and table IDs.
   - Use insert_image with image_id, insert_video with video_id or create_table with headers and rows. For local media use a task-relative path instead of the ID. Use PNG, JPEG, GIF or WebP. Embedded images count toward the 12 MB document limit after base64 encoding. Videos support MP4, WebM or MOV up to 128 MiB. Omit placement to append or supply anchor:"B1" or "T1" and side:"before" or "after".
   - Reserve table operations for actual data or comparisons. For document cells use table and set_cells or fill_range. For cell images supply table and cell with image_id or path to insert_image, or image_index to edit_image or delete_image. To import values use {"op":"import_file","table":"T1","cell":"A2","path":"metrics.csv"}. To append a table use table:"new" and omit cell.
3. Create a requested companion prototype with write_online_html({parent_id:prdId,title:"Prototype.html",content}). Reuse its id and content_version for edits. For simple text or style changes, batch unique replacements directly in edit_online_html({id,base_version,list}). Finish on success without local rebuilds or further checks unless requested or a specific issue appears.
4. If building locally, keep Bash in the task directory. For a rewrite, keep the current content_version and make a writable copy from the actual read-only snapshot, e.g. `cat ../online/page.html > prototype.html`. Call read_online_file({id}) if missing. Save a self-contained UTF-8 .html or .htm file with inline assets. Submit it as soon as ready. Replace content in the creation call with top-level import_file:"prototype.html" or use edit_online_html({id,base_version,replace_all:true,import_file:"prototype.html"}) for an existing page. Pass the actual task-relative path. Do not regenerate the source. Verify only what the request needs.
5. For a PRD illustrated with prototype screenshots, use embed_view_screenshots({document_id,html_id}) once. Supply final_answer in the user's language only when this is the final action. The host handles browser capture. Repeat only to correct a specific issue.

For explicitly offline deliverables keep the prototype in the root, the specification under docs/ and images in docs/assets/<slug>/. Use relative links and inline styles. See [prototype](references/prototype.md), [document](references/document.md), [example](references/example.md), [verification](references/screenshots-and-qa.md) and [template](assets/prd-template.html).
