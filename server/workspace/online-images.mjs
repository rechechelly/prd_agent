import { createHash } from "node:crypto";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { attachmentForModel } from "../attachments/model-images.mjs";
import { defineOnlineTool } from "./batch-tool.mjs";

const embeddedImage = /data:image\/[\w.+-]+;base64,[a-z\d+/=]+/gi;
const imageId = /xuye-image:[\w.-]+/g;

// HTML attributes, CSS url(), Markdown image links and quoted values in embedded code.
// A mention of an image ID in ordinary prose is just text.
function imageValue(body, at) {
  const before = body.slice(Math.max(0, at - 120), at);
  if (/(?:\b(?:src|href|poster|srcset)\s*=|\burl\(|\]\()\s*["'`]?\s*$/i.test(before)) return true;
  if (!/[=(,:\[]\s*["'`]\s*$/.test(before)) return false;
  return body.lastIndexOf("<", at) > body.lastIndexOf(">", at) ||
    body.lastIndexOf("<script", at) > body.lastIndexOf("</script", at);
}

export function maskImages(html, record) {
  return html.replace(embeddedImage, (url, at) => {
    if (!imageValue(html, at)) return url;
    const id = "xuye-image:" + createHash("sha256").update(url).digest("hex");
    record?.(id, url);
    return id;
  });
}

// Project only at the model boundary. Drafts and persisted HTML retain their original image data.
export function onlineImages() {
  const originals = new Map();
  function projectHtml(html, visit) {
    return maskImages(html, (id, url) => {
      originals.set(id, url);
      visit?.(id, url);
    });
  }
  const restoreHtml = html => html.replace(imageId, (id, at) => {
    if (!imageValue(html, at)) return id;
    if (!originals.has(id)) throw Error("图片 ID 尚未载入。请用 read_online_file 按来源文件 ID 和版本读取正文，再用其中的图片 ID 重试。");
    return originals.get(id);
  });
  function forModel(id, title, model) {
    const url = originals.get(id);
    if (!url) throw Error("此文件或版本中没有指定图片，请按文件 ID 核对正文中的图片 ID。");
    const comma = url.indexOf(",");
    return attachmentForModel({ title, bytes: Buffer.from(url.slice(comma + 1), "base64"),
      mime: url.slice(5, url.indexOf(";")) }, model);
  }
  function readTool(workspace, model) {
    return defineOnlineTool({
      name: "read_online_image",
      description: toolDescriptions.read_online_image,
      replay: "safe",
      parameters: obj({
        id: str({ pattern: "\\S" }), image_id: str({ pattern: "^xuye-image:[0-9a-f]{64}$" }),
        version: opt(int()), file: opt(oneOf(["prd", "html"])),
      }),
      resultOutput: image => [image],
      async execute({image_id, ...target}) {
        const node = workspace.readTarget(target);
        if (!node.imageIds?.has(image_id)) throw Error("此文件或版本中没有指定图片，请按文件 ID 核对正文中的图片 ID。");
        return forModel(image_id, node.title, model);
      },
    });
  }
  return { projectHtml, restoreHtml, readTool, forModel };
}
