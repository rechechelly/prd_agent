import { createHash } from "node:crypto";

export const imageIdPattern = /^xuye-image:[0-9a-f]{64}$/;
export const embeddedImageId = url => "xuye-image:" + createHash("sha256").update(url).digest("hex");

export function imageDataUrl({ mime, bytes }) {
  return "data:" + mime + ";base64," + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}
