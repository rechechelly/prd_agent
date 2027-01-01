---
name: prd-writing
description: Write, update or review product requirements documents (PRDs) for pages and dialogs in PaperSail, including field descriptions and optional prototype screenshots. Use html-prototype for HTML creation and edits.
---

# Page requirements and screenshots

Keep the PRD brief. For a small change, describe only what changes and where. Use the attached writing rules or read [the rules](generation-prompt.txt) if absent.

## Deliver in PaperSail

1. Use the current path or `get_online_file({id})` for another source. Use uploaded screenshots for layout, `outline_file` for UI labels and `grep` or a short `read` for missing details. Inspect embedded images with `get_online_file({id,image_url})`. Keep the source unchanged when a new PRD is requested.
2. Write or edit a UTF-8 HTML body fragment using headings, paragraphs and unordered lists. Use tables for actual data or comparisons. Preserve original media, styles and formulas. For a restricted selection use only `edit_selection`. For local media use a work-relative path in `<img src="diagram.png">` or `<video src="demo.mp4"></video>`. Reuse static image URLs in src. Keep the document markup within 12 MB.
3. For a requested prototype, follow `html-prototype`. For an illustrated PRD first prepare both files locally, then run `embed_view_screenshots({document_path:"brief.doc.html",html_path:"prototype.html"})` to fill the named image slots. The tool fills src with the returned image_urls in view order. Commit the updated document.
4. Submit the existing document via `commit_online_file({id})` or a new one via `commit_online_file({path:"brief.doc.html",type:"document",title,parent_id})`. Submit each requested companion separately. Use the returned PRD ID as the new prototype's parent unless another location was specified. If validation fails, fix the local file and retry. Preserve any peer changes when merging. Use `final_answer` only on the final submission.

## Offline packages only

When the user explicitly requests an offline package, keep the prototype in the root, the specification under docs/ and images in docs/assets/<slug>/. Use relative links and inline styles. Consult the [prototype notes](references/prototype.md), [document format](references/document.md), [example](references/example.md), [verification](references/screenshots-and-qa.md) or [template](assets/prd-template.html) as needed.
