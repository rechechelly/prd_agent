import { gzip } from "node:zlib";

export function send(res, data, status = 200, mime = "application/json") {
  const body = (mime === "application/json" ? JSON.stringify(data) : data) ?? "";
  const headers = { "Content-Type": mime + "; charset=utf-8" };
  function finish(payload) {
    if (res.destroyed) return;
    res.writeHead(status, { ...headers, "Content-Length": Buffer.byteLength(payload) });
    res.end(payload);
  }
  if (mime !== "application/json" || body.length < 65536) return finish(body);
  headers.Vary = "Accept-Encoding";
  const encodings = new Map((res.req.headers["accept-encoding"] || "").split(",").map(part => {
    const [name, ...parameters] = part.trim().toLowerCase().split(";");
    const quality = parameters.find(p => p.trim().startsWith("q="));
    return [name, quality ? Number(quality.trim().slice(2)) : 1];
  }));
  if (!((encodings.get("gzip") ?? encodings.get("*") ?? 0) > 0)) return finish(body);
  // Compress large workbooks off the event loop; clients without gzip still receive the same JSON.
  gzip(body, { level: 4 }, (error, compressed) => {
    if (error) return finish(body);
    headers["Content-Encoding"] = "gzip";
    finish(compressed);
  });
}
