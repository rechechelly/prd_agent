---
name: excalidraw
description: Create or edit editable PaperSail canvases (.excalidraw), including mind maps, business workflows, decision trees and layered architecture diagrams. Use for shapes, labels, layout and connectors.
---

# Excalidraw in PaperSail

Use the supplied canvas path. For another canvas, use `get_online_file({id})`. Inspect existing IDs and labels first. For large scenes, use a short local script to read JSON and edit only the affected objects.

## Plan the diagram

- Mind map — put the topic at the center or left. Give each branch a separate band sized for its leaves. Connect each child to its own parent.
- Workflow — use a consistent direction. Give decisions enough space for their text, label outgoing paths and place branches in separate lanes. Show where each path ends or rejoins.
- Business architecture — arrange capabilities by layer. Align peers, label the layers and connect only meaningful dependencies. Use a common color for related items.

Leave space for text and arrows. Avoid placing an unrelated box between two connected nodes. Match existing labels, colors and spacing.

## Edit the file

The working file uses Excalidraw v2 JSON. For new diagrams use just the compact fields below. PaperSail builds the native labels and bindings on review. For repeated rows or branches, generate elements in a short local loop. No rendering library is required.

```json
{"type":"excalidraw","version":2,"files":{},"elements":[
  {"id":"order","type":"rectangle","x":0,"y":0,"width":180,"height":72,"text":"Order","fill":"#EFF6FF"},
  {"id":"paid","type":"diamond","x":300,"y":-36,"width":200,"height":144,"text":"Paid?"},
  {"id":"check","type":"arrow","from":"order","to":"paid","width":120,"height":1}
]}
```

- Use unique IDs of 1–100 letters, digits, underscores or hyphens. Use positive width and height, including for lines and arrows. Use six-digit hex colors for `fill` and `stroke`.
- Use `rectangle`, `diamond` or `ellipse` for nodes. Set `text` on the shape or arrow for a bound caption. A standalone heading also needs dimensions, e.g. `{"id":"heading","type":"text","x":0,"y":0,"width":320,"height":40,"text":"Overview"}`. Use `line` with relative `points` for a separator.
- Bind arrows with `from` and `to` pointing to shape IDs. Let PaperSail route them by omitting `points` unless a bend is needed. Give branches short captions in the user's language.
- Preserve existing IDs, types, native fields, `files` and unrelated elements. When an existing label has `containerId`, update that label's `originalText` and `text` together. Avoid duplicate captions. Remove obsolete incident arrows and bound labels with a deleted node.

## Layered diagram shortcut

For a blank layered diagram, adapt this Python pattern directly. Supply the real layers in order and use the supplied path. The editor handles text binding, connectors and rendering.

```python
import json
layers = [("Channel", ["Web", "App"]), ("Service", ["Search", "Orders"])]
elements = []
for i, (title, items) in enumerate(layers):
    y = i * 140
    key = f"layer{i}"
    elements.append(dict(id=key, type="rectangle", x=0, y=y, width=160, height=72, text=title, fill="#DBEAFE"))
    for j, name in enumerate(items):
        elements.append(dict(id=f"item{i}_{j}", type="rectangle", x=200+j*200, y=y, width=176, height=72, text=name, fill="#F1F5F9"))
    if i:
        elements.append({"id":f"link{i}", "type":"arrow", "from":f"layer{i-1}", "to":key, "width":1, "height":68})
with open(path, "w", encoding="utf-8") as out:
    json.dump(dict(type="excalidraw", version=2, elements=elements, files={}), out, ensure_ascii=False)
```

Check the requested layer and module counts in the same script. Submit the editable scene directly. A separate image export is only needed on request.

## Submit for review

Check that all endpoints exist, labels fit, and every requested path is represented. Submit the existing file with `commit_online_file({id})`. For a separate new canvas write a local file and submit with `commit_online_file({path:"flow.excalidraw",type:"canvas",title,parent_id})`. Fix reported errors in the same file. Use the returned ID and path on subsequent edits. When the diagram is the last deliverable, include a brief `final_answer` in the submission.
