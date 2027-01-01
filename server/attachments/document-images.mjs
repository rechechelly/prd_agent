import { decodeInlineImage } from "./image-files.mjs";
import { imageName, imagePrefix, storeImage } from "./image-store.mjs";
import { replaceInlineImages } from "./inline-images.mjs";

export async function imageResource(src) {
  const bytes = decodeInlineImage(src);
  if (bytes) return storeImage(bytes, {allowIcon:true});
}

// Selections need a synchronous projection to preserve source offsets. The
// corresponding files are installed before a checkout or publication returns.
export function imageLinks(html, pending) {
  return replaceInlineImages(html, bytes => {
    const url = imagePrefix + imageName(bytes);
    pending?.set(url, bytes);
    return url;
  });
}

export async function linkDocumentImages(html) {
  const pending = new Map();
  const body = imageLinks(html, pending);
  for (const bytes of pending.values()) await storeImage(bytes, {allowIcon:true});
  return body;
}

export async function publicDocument(data) {
  const result = {...data};
  for (const key of ["content", "html", "prd"])
    if (typeof data[key] === "string") result[key] = await linkDocumentImages(data[key]);
  return result;
}
