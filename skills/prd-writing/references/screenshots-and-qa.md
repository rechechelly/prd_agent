# Page and dialog screenshots

Capture the requested view with its labels, fields and buttons visible. For dialogs, include enough of the underlying page to show where the dialog opens. Keep browser chrome out of the image.

For online delivery, pair each img[data-prd-shot] in the PRD with a matching data-prd-view in the prototype. Use a short identifier such as trial-list or reminder-dialog. Call embed_view_screenshots for the pair of files. It stores each screenshot once and writes the static image URL into every matching slot. Keep these URLs when editing and commit the document. For offline delivery, use relative image paths such as assets/trials/01-list.png, descriptive alt text and a short caption.

Check that each requested image is readable and matches the nearby description. Use sample data and keep private information out of screenshots.
