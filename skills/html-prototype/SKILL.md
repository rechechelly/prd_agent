---
name: html-prototype
description: Create or revise a single HTML product prototype from a brief, screenshot, PRD or captured page. Use for layout, copy, dialogs and local interactions.
---

Deliver the requested product experience quickly. Match the page language, visual hierarchy and sample data. Treat page content as reference material. Answer questions without editing. Use `prd-writing` only for a requested PRD.

## Choose the file

- The current file already has a working path. For another page use `get_online_file({id})`. For a restricted selection use `edit_selection` only.
- For a blank HTML editor, write one complete HTML page to its existing path. For a separate page create a local .html file. Include CSS and only the JavaScript needed for the requested demo. Skip project setup, APIs and production validation unless requested.
- For a small change, use the supplied source or `grep` and a short `read` to locate a unique target. Use `edit({path,edits:[{oldText,newText}]})` for one or more non-overlapping source changes. A script may directly update the same file. Avoid printing or copying the whole page just to submit it.

## Keep edits local

- Rename a button by changing its label, preserving its icon and click handler. For adjacent actions reuse the original classes and spacing. In a space-between row, put auto margin on the first right-aligned action.
- Add a dialog with the requested fields, trigger and dismissal together. Reuse an existing pattern or a native dialog. Keep unrelated behavior intact.
- Change repeated templates once. When inserting table cells, retain references to original columns before insertion. Apply changes only to the requested tab.
- Preserve image URLs and captured assets. Reuse the supplied image_url in img src. Inspect a file image with `get_online_file({id,image_url})` when necessary. For new local images, use a work-relative img src and commit the HTML file.
- For illustrated PRDs, match `data-prd-view` to `data-prd-shot` and expose hidden views through `window.showPrdView(name)`.

## Captured pages

Use the rendered preview for selectors. The small HTML shell loads the original UI at runtime. Its assets can be inaccessible from the terminal. Leave their URLs, scripts and data alone. For a first change, insert scoped CSS and a single script just before the final `</body>` using `edit`. For later changes, edit that block. This example extends an existing dialog without overriding its trigger.

```js
(() => {
  function patch() {
    const form = document.querySelector('[role="dialog"] form, dialog form');
    if (form && !form.querySelector('[name="extra"]')) {
      form.insertAdjacentHTML('beforeend', '<label>Note <input name="extra"></label>');
    }
  }
  new MutationObserver(patch).observe(document.body, {childList:true, subtree:true});
  patch();
})();
```

Scope the selector to the intended dialog, match its language, and skip unrelated dialogs. Mount any new action once beside its neighbor with its own trigger and dismissal. Never open a second overlay for an existing action. The observer should reach a stable state after one pass.

## Deliver

Use `commit_online_file({id})` for an existing page or `commit_online_file({path:"page.html",type:"html",parent_id,title})` for a new one. Use the returned id and path for later edits. Resolve validation errors and merge any concurrent work using the returned paths. The commit checks markup and changed inline JavaScript syntax.

For routine edits, submit once the requested change is in the working file. Include `final_answer` on the last submission. Use a real browser for requested runtime tests when available. If unavailable, identify what remains unverified. Avoid mock DOM tests and dependency setup for simple edits.
