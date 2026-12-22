export const port = Number(process.env.PORT || 4317);
export const host = process.env.HOST || "127.0.0.1";
export const origin =
  process.env.XUYE_ORIGIN?.replace(/\/+$/, "") ||
  "http://" + (host === "0.0.0.0" ? "localhost" : host) + ":" + port;
