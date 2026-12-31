---
name: html-prototype
description: Build single-file HTML prototypes from briefs, PRDs or screenshots and edit existing or captured pages. Use edit_online_html for targeted changes and import_file to submit a finished local page by path without printing its source in Bash.
---

Build the requested product demo directly. Use the supplied brief or page first. Read only missing details. Answer questions without editing. Only write a PRD when requested, using `prd-writing`.

## Create a page

Match the layout, language, labels and values in the brief or screenshots. Fill gaps with realistic sample data. Deliver one complete HTML page with inline CSS and only the JavaScript needed for the demo. Skip project setup, backend integration and complex validation unless requested.

- Fill a **blank HTML editor** (including starter text) with `edit_online_html({id,base_version:content_version,replace_all:true,content})`.
- For a **separate file** or a new prototype from a PRD, use `write_online_html({parent_id,title,content})` with a descriptive .html title. Use the requested parent ID, null at the root, or the PRD ID for a companion page.
- For an illustrated PRD, match `data-prd-view` to `data-prd-shot` and expose hidden views via `window.showPrdView(name)`.

## Edit an existing page

Preserve the page's visual style, data and unrelated interactions. For a bound selection, replace only that fragment via `edit_online_html({id,content})`.

Batch local changes in one `edit_online_html` with the same id and latest content_version as base_version. Skip a separate plan, local copy or subagent for small changes.

- **Rendered preview**. These elements already exist in the running page. Edit them with `on_render` and optional `css`. Copying preview tags into old_text will fail when the app generates them. The host reapplies your JS statements after redraws. Guard inserted elements and event listeners against duplicates.
- **Literal source**. Use a list of exact old_text/new_text pairs. Include a unique neighboring tag for repeated labels or use the exact offset from grep_online_html. Change a repeated template once and keep its dataset.
- **Missing target**. Read the needed source directly or batch labels in `grep_online_html`. For a missing generated element, use `read_online_html` with `view:"rendered"` and a selector. If a source match fails for an element visible in the preview, switch to on_render. The replay bundle and its local copy lack generated markup.

## Submit a finished local page

Use Bash to generate or test a page when needed. If you already have a complete, self-contained UTF-8 `.html` or `.htm` file, pass its relative path in `import_file` and omit `content`. Never use Bash or `read` to print, split, JSON-encode or reread the page just to submit it.

- Update the current page with `edit_online_html({id,base_version:content_version,replace_all:true,import_file:"page.html"})`. Use the version the copy was based on. Reconcile any newer changes before submitting.
- Create a separate file with `write_online_html({parent_id,title,import_file:"page.html"})`.
- If the file is in the private Linux `/tmp`, copy it once to an unused filename, e.g. `cp /tmp/work/new.html ./page.html`, then import `page.html`.

## Common requests

- Rename a control by changing its label text. Keep the clickable element, icon and handler. For a label span, use `const label = document.querySelector('#save span'); if (label) label.textContent = 'Publish';`
- Add a button beside its peer. Reuse classes and spacing with a distinct ID and action. Keep the original control in place. In a right-aligned group, account for how the parent distributes free space.
- Add a dialog with the trigger, requested fields, open and close behavior in the same edit. Follow an existing dialog's appearance. A native dialog with showModal() and close() works for mock interactions. Skip APIs, validation flows and navigation unless requested.
- When adding a column, keep references to the original cells. Both `row.cells` and CSS `:nth-child()` shift immediately on insertion. Apply text and styles to the original nodes. Exclude previously inserted cells on redraw. Use the current tab and the requested sample values.

Example for inserting a plan before the third column while renaming and styling that price column. Adapt only the requested changes.

```js
const t = document.querySelector('#orders table');
if (t?.tHead) {
  const original = row => [...row.cells].filter(c => !c.matches('.plan'));
  const h = t.tHead.rows[0];
  const price = original(h)[2];
  price.textContent = 'Unit price';
  if (!h.querySelector('.plan')) price.insertAdjacentHTML('beforebegin','<th class="plan">Plan</th>');
  t.querySelectorAll('tbody tr').forEach((r,i) => {
    const amount = original(r)[2];
    (amount.querySelector('span') || amount).classList.add('amount');
    if (!r.querySelector('.plan')) amount.insertAdjacentHTML('beforebegin','<td class="plan"></td>');
    r.querySelector('.plan').textContent = ['Basic','Pro'][i % 2];
  });
}
```

## Finish

Check the request before submitting. Include a short `final_answer` in the user's language on the last write or edit if supported. Omit it while other work such as PRD screenshots remains, or use an empty string if required. A successful receipt completes a routine change. Skip Bash, browser launches, screenshots and repeat reads for routine verification. For a warning, version conflict or requested test, check only the affected part and report what you actually verified.
