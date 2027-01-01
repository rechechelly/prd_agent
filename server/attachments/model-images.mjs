import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { origin } from "../address.mjs";
import { capturePath, captureResource } from "../capture/assets.mjs";
import { imagePrefix, imageUrlPattern, storeImage } from "./image-store.mjs";
import { decodeInlineImage } from "./image-files.mjs";
import { isStoredImage } from "./resources.mjs";

export const modelImages = await createNodePhotonImages();
const capturePrefix = new URL(origin + capturePath).href;
export const visionUrlPattern = new RegExp("^(?:" + imageUrlPattern.source.slice(1,-1) +
  "|" + RegExp.escape(capturePrefix) + "\\d{4}-\\d\\d-\\d\\d-[a-f0-9]{48}/[a-f0-9]{64}\\.(?:png|jpg|gif|webp))$");

// Pi's durable history stores a dedicated URL text block, never image bytes
// for document images, uploads or screenshots. Only the provider sees vision parts.
export async function visualPart(url, automatic = false) {
  if (imageUrlPattern.test(url)) {
    if (await isStoredImage(url.slice(imagePrefix.length))) return {type:"text",text:url};
  } else if (visionUrlPattern.test(url) && !automatic) {
    if (await captureResource(url.slice(capturePrefix.length)).catch(() => null)) return {type:"text",text:url};
  }
  if (!automatic) throw Error("Image unavailable. Choose an existing PNG, JPEG, WebP or GIF URL in this file.");
}

const visual = url => ({type:"image_url", image_url:{url}});
export async function linkModelImages(payload) {
  if (!Array.isArray(payload?.messages)) return payload;
  const messages = [], inspections = new Set(), pending = new Set();
  for (const [i, msg] of payload.messages.entries()) {
    if (msg.role === "assistant") {
      for (const tool of msg.tool_calls || [])
        if (tool.function?.name === "get_online_file") inspections.add(tool.id);
    }
    if (msg.role === "user" && Array.isArray(msg.content)) {
      const content = [];
      for (const [j, part] of msg.content.entries()) {
        if (j > 0 && part.type === "text" && visionUrlPattern.test(part.text)) {
          content.push(visual(part.text));
        } else if (part.type === "image_url" && part.image_url.url.startsWith("data:image/")) {
          // Native Pi read and pre-migration history can supply binary image blocks.
          const bytes = decodeInlineImage(part.image_url.url);
          if (bytes) content.push(visual((await storeImage(bytes)).url));
        } else content.push(part);
      }
      messages.push({...msg, content});
    } else messages.push(msg);
    if (msg.role === "tool" && inspections.has(msg.tool_call_id) && visionUrlPattern.test(msg.content))
      pending.add(msg.content);
    // Keep a parallel group of tool replies contiguous, as required by Chat Completions.
    if (pending.size && payload.messages[i + 1]?.role !== "tool") {
      messages.push({role:"user", content:Array.from(pending, visual)});
      pending.clear();
    }
  }
  return {...payload, messages};
}
