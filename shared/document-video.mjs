export const MAX_VIDEO_BYTES = 128 * 1024 * 1024;
export const VIDEO_ID_PATTERN = /^[0-9a-f]{64}$/;
export const VIDEO_TYPES = Object.freeze({
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
});
