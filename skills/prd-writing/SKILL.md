---
name: prd-writing
description: Write, update or review product requirements documents (PRDs) for pages and dialogs in PaperSail, including field descriptions and optional prototype screenshots. Use html-prototype for HTML creation and edits.
---

# Page requirements and screenshots

Keep the PRD brief. For a small change, describe only what changes and where. Use the attached writing rules or read [the rules](generation-prompt.txt) if absent.

## Deliver in PaperSail

The supplied rules cover online delivery. Skip offline templates and reference files. When asked for a new PRD, preserve the source. Start with `write_online_doc({parent_id,title,content})` using a distinct title. Never pass `id` to a creation tool. If creation fails, correct the arguments and retry the creation. Edit the original only when asked to update it.

For a captured webpage, read `outline_file` when available for a short UI text index. Use supplied screenshots for layout and the original `file` for details missing from the index.

1. Start from supplied file IDs, text, images and selections. For pasted HTML or code, extract relevant sections from the attachment’s file path using read or a local script. Reopen that path after compaction if needed. For mock designs, use supplied examples or placeholders and only fetch live data when requested. Batch headings, UI copy and identifiers in grep_online_doc or grep_online_html with {id,patterns:["...","..."],literal:true}. Keep image IDs intact. Use read_online_image for missing originals.
2. Write a PRD only on request. Supply rich HTML or format:"markdown" for content. Optional operations on creation apply to this content. For each edit use the latest content_version as base_version. Append prose via edit_online_doc({id,base_version:content_version,append:true,content}) or batch unique replacements in list. Send table and media operations separately via edit_online_doc({id,base_version,operations}). Use read_online_doc({id,view:"tables"}) for missing anchors and table IDs.
   - Use insert_image with image_id, insert_video with video_id or create_table with headers and rows. For local media use a task-relative path instead of the ID. Use PNG, JPEG, GIF or WebP. Embedded images count toward the 12 MB document limit after base64 encoding. Videos support MP4, WebM or MOV up to 128 MiB. Omit placement to append or supply anchor:"B1" or "T1" and side:"before" or "after".
   - Reserve table operations for actual data or comparisons. For document cells use table and set_cells or fill_range. For cell images supply table and cell with image_id or path to insert_image, or image_index to edit_image or delete_image. To import values use {"op":"import_file","table":"T1","cell":"A2","path":"metrics.csv"}. To append a table use table:"new" and omit cell.
3. For PRD-only requests, keep referenced prototypes unchanged. For HTML work, follow `html-prototype`. Load it only if available and not already supplied. Reuse existing file IDs. Create a companion with `write_online_html({parent_id:prdId,title,content})` unless the user specifies another destination. When both files are new, wait for `write_online_doc` to return the PRD ID before creating the HTML in the next turn.
4. For an illustrated PRD, write the image slots first. After the prototype is ready, call embed_view_screenshots({document_id,html_id}) once with the two returned IDs. Supply final_answer in the user's language only when this is the final action. The host handles browser capture. Repeat only to correct a specific issue.

## Offline packages only

When the user explicitly requests an offline package, keep the prototype in the root, the specification under docs/ and images in docs/assets/<slug>/. Use relative links and inline styles. Consult the [prototype notes](references/prototype.md), [document format](references/document.md), [example](references/example.md), [verification](references/screenshots-and-qa.md) or [template](assets/prd-template.html) as needed.
