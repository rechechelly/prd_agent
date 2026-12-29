import { embeddedImageId, imageIdPattern } from "../attachments/image-source.mjs";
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
    const id = embeddedImageId(url);
    record?.(id, url);
    return id;
  });
}

// Project only at the model boundary. Drafts and persisted HTML retain their original image data.
export function onlineImages() {
  const originals = new Map();
  function original(id) {
    const value = originals.get(id);
    if (typeof value !== "function") return value;
    const url = value();
    originals.set(id, url);
    return url;
  }
  function projectHtml(html, visit) {
    return maskImages(html, (id, url) => {
      originals.set(id, url);
      visit?.(id, url);
    });
  }
  const restoreHtml = html => html.replace(imageId, (id, at) => {
    if (!imageValue(html, at)) return id;
    const url = original(id);
    if (!url) throw Error("图片 ID 尚未载入。请使用会话附件的 image_id，或用 read_online_doc 或 read_online_html 读取来源文件后重试。");
    return url;
  });
  function forModel(id, title, model) {
    const url = original(id);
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
        id: str({ pattern: "\\S" }), image_id: str({ pattern: imageIdPattern.source }),
        version: opt(int()), file: opt(oneOf(["prd", "html"])),
      }),
      resultOutput: image => [image],
      async execute({image_id, ...target}) {
        // Some models repeat a file type for a current screenshot. Its content
        // ID must still belong to the requested file at the requested revision.
        const node = workspace.readTarget(target.version === undefined ? { id: target.id } : target);
        if (!node.imageIds?.has(image_id)) throw Error("此文件或版本中没有指定图片，请按文件 ID 核对正文中的图片 ID。");
        return forModel(image_id, node.title, model);
      },
    });
  }
  return { projectHtml, restoreHtml, readTool, forModel,
    registerAttachment(id, load) {
      if (originals.has(id)) return;
      originals.set(id, load);
      return () => originals.delete(id);
    },
  };
}
