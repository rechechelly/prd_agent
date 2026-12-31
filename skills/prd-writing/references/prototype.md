# Using a prototype in a PRD

- Describe the supplied page and dialogs in display order. Match visible labels, field choices and sample values. Keep the prototype unchanged when only the PRD was requested.
- For a requested new or revised companion, use `html-prototype`. Agree on view names shared by the HTML and PRD before writing image slots.
- Pair each PRD image's `data-prd-shot` with a prototype `data-prd-view`. Hidden dialogs can use `window.showPrdView(name)`. Report any missing view and preserve existing screenshots.
