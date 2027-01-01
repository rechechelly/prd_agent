import { imageLinks } from "../attachments/document-images.mjs";
import { imagePrefix, storeImage } from "../attachments/image-store.mjs";
import { visionUrlPattern } from "../attachments/model-images.mjs";

// Only actual image references become visual inputs. A URL in user prose,
// a video src, a relative task path and an external tracking URL do not.
const media = new RegExp(visionUrlPattern.source.slice(1,-1) + "(?=$|[\\s'\")>,])", "g");
export function projectImages(html, visit, pending) {
  const linked = imageLinks(html, pending);
  if (visit) for (const {index, 0:url} of linked.matchAll(media)) {
    const before = linked.slice(Math.max(index - 1024, 0), index);
    if (/(?:<(?:img|image)\b[^<>]*?\b(?:src|href|srcset)\s*=|<source\b[^<>]*?\bsrcset\s*=|\bposter\s*=|\burl\(|!\[[^\]]*\]\()\s*["'`]?\s*$/i.test(before) ||
        (url.startsWith(imagePrefix) && /[=(:,[]\s*["'`]$/.test(before) && before.lastIndexOf("<") <= before.lastIndexOf(">")))
      visit(url);
  }
  return linked;
}

export function onlineImages() {
  const pending = new Map();
  return {
    projectHtml:(html, visit) => projectImages(html, visit, pending),
    async flush() {
      for (const [url, bytes] of pending) {
        await storeImage(bytes, {allowIcon:true});
        pending.delete(url);
      }
    },
  };
}
