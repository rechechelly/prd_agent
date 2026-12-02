import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { fault } from "../storage.mjs";

export const modelImages = await createNodePhotonImages();

export async function attachmentForModel({ bytes, mime, title }, model) {
  // Pi transfers a sliced copy to its worker. Buffer.slice() aliases its parent's memory.
  const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fitted = await fitImage(view, mime, imageLimits(model), modelImages);
  if (fitted.kind === "omitted")
    fault("无法处理图片「" + title + "」，请重新导出为 PNG 或 JPEG 后再上传。", 422);
  return fitted.image;
}
