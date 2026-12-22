import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const data = await fs.mkdtemp(path.join(tmpdir(), "papersail-captured-assets-"));
process.env.XUYE_DATA = data;
process.env.XUYE_ORIGIN = "https://workspace.example/prd";
const { db } = await import("../server/storage.mjs");
const { captureDirectory, captureResource, saveCapture } = await import("../server/capture/assets.mjs");
const { imageResource } = await import("../server/attachments/document-images.mjs");
const { renderDelivery } = await import("../server/render.mjs");
const origin = process.env.XUYE_ORIGIN;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="88" height="42"><rect width="88" height="42" fill="blue"/></svg>');
after(async () => {
  db.close();
  await fs.rm(data, { recursive: true, force: true });
});

test("capture assets are independent from uploads, deduplicated per save and separately removable", async () => {
  const upload = await imageResource("data:image/png;base64," + png.toString("base64"));
  const save = () => saveCapture(origin, async store => {
    const a = await store(png);
    const b = await store(png);
    const c = await store(svg);
    assert.equal(a, b);
    return { html: '<img src="' + a + '"><img src="' + c + '">', a, c };
  });
  const first = await save(), second = await save();
  assert.notEqual(first.a, second.a);
  const prefix = origin + "/api/web-captures/";
  assert.ok(first.a.startsWith(prefix));
  const key = first.a.slice(prefix.length);
  const [batch, file] = key.split("/");
  assert.equal((await fs.readdir(path.join(captureDirectory, batch))).length, 2);
  assert.deepEqual((await captureResource(key)).body, png);
  assert.equal((await captureResource(first.c.slice(prefix.length))).headers["Content-Type"], "image/svg+xml");
  assert.equal((await captureResource(key)).headers["Access-Control-Allow-Origin"], "*");
  await fs.rm(path.join(captureDirectory, batch), { recursive: true });
  await assert.rejects(captureResource(key), { status: 404 });
  assert.deepEqual((await captureResource(second.a.slice(prefix.length))).body, png);
  assert.deepEqual(await fs.readFile(path.join(data, "resources", upload)), png);
  for (const wrong of [upload, "../resources/" + upload, batch + "/../" + file, batch + "/" + file + "/x"])
    await assert.rejects(captureResource(wrong), { status: 404 });
  await fs.symlink(path.join(data, "resources"), path.join(captureDirectory, batch));
  await assert.rejects(captureResource(key), { status: 404 });
  const other = second.a.slice(prefix.length);
  await fs.rm(path.join(captureDirectory, other));
  await fs.symlink(path.join(data, "resources", upload), path.join(captureDirectory, other));
  await assert.rejects(captureResource(other), { status: 404 });
});

test("rejected or cancelled capture never publishes a partial batch", async () => {
  const before = await fs.readdir(captureDirectory).catch(() => []);
  for (const invalid of ["<html>hello</html>", '<svg onload="bad()"/>', "<svg><script>alert()</script></svg>"]) {
    await assert.rejects(saveCapture(origin, async store => {
      await store(png);
      await store(Buffer.from(invalid), "image/svg+xml");
    }), { status: 415 });
  }
  await assert.rejects(saveCapture(origin, store => store(Buffer.alloc(10 * 1024 * 1024 + 1))), { status: 413 });
  await assert.rejects(saveCapture(origin, async store => {
    await store(png);
    throw new Error("navigation changed");
  }), /navigation changed/);
  assert.deepEqual(await fs.readdir(captureDirectory).catch(() => []), before);
});

test("offline PRD screenshot renderer allows captured assets on the configured prefix only", async () => {
  const {html} = await saveCapture(origin, async store => {
    const url = await store(svg);
    return {html: `<section data-prd-view="test"><img id="a" src="${url}"><img id="b" src="${url.replace("workspace.example","untrusted.example")}"></section>
      <script>window.showPrdView = async () => {
        if(document.getElementById('a').naturalWidth !== 88 || document.getElementById('b').naturalWidth !== 0)
          throw Error("unexpected resource availability");
      }</script>`};
  });
  const result = await renderDelivery({html, prd: '<p>Test</p><img data-prd-shot="test">'});
  assert.match(result.prd, /data:image\/png;base64,/);
});
