import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_VIDEO_BYTES, VIDEO_TYPES } from "../shared/document-video.mjs";

const credentials = { username: "qa", password: "local-video-test" };

async function launch(t, directory) {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOST: "127.0.0.1", PORT: port, XUYE_ORIGIN: origin,
      XUYE_DATA: directory, XUYE_USERNAME: credentials.username, XUYE_PASSWORD: credentials.password },
  });
  async function stop() {
    if (server.exitCode !== null || server.signalCode !== null) return;
    const ended = once(server, "exit");
    server.kill();
    await ended;
  }
  t.after(stop);
  await Promise.race([once(server.stdout, "data"),
    once(server, "exit").then(() => { throw Error("Video test server exited early"); })]);
  const guest = (route, options) => fetch(origin + "/api/" + route, options);
  const json = data => ({ method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" } });
  const login = await guest("login", json(credentials));
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const owner = (route, options) => guest(route, { ...options, headers: { cookie, ...options?.headers } });
  async function post(route, data) {
    const response = await owner(route, json(data));
    assert.equal(response.status, 200);
    return response.json();
  }
  return { guest, owner, post, stop, origin, cookie };
}

// Container signatures only; browser tests cover actual playback.
const ftyp = brand => Buffer.concat([Buffer.from("0000001466747970", "hex"),
  Buffer.from(brand), Buffer.alloc(4), Buffer.from(brand), Buffer.alloc(1024 * 128 + 7, 77)]);
const mp4 = ftyp("isom");
const webm = Buffer.from("1a45dfa3874282847765626d18538067", "hex");
const upload = (body = mp4, mime = "video/mp4") => ({ method: "POST", headers: { "Content-Type": mime }, body });

test("video storage, playback and sharing", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-videos-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = await launch(t, directory);
  const { owner, guest } = first;
  const folder = path.join(directory, "resources");
  await t.test("only signed-in uploads with matching signatures succeed; failed uploads leave no files", async () => {
    assert.equal((await guest("videos", upload())).status, 401);
    const forged = upload();
    forged.headers.Origin = "https://unrelated.invalid";
    assert.equal((await owner("videos", forged)).status, 403);
    for (const request of [upload("not a video"), upload(ftyp("avif")), upload(webm),
      upload(mp4, "video/quicktime"), upload(webm, "text/html"), upload(Buffer.from("1a45dfa3874282846d6174726f736b61", "hex"), "video/webm")])
      assert.equal((await owner("videos", request)).status, 415);
    assert.equal((await owner("videos", upload(Buffer.alloc(0)))).status, 400);
    const oversize = http.request(first.origin + "/api/videos", { method: "POST", headers: {
      Cookie: first.cookie, "Content-Type": "video/mp4", "Content-Length": MAX_VIDEO_BYTES + 1,
    } });
    const reply = once(oversize, "response");
    oversize.end();
    const [res] = await reply;
    assert.equal(res.statusCode, 413);
    res.resume();
    oversize.destroy();
    assert.deepEqual(await fs.readdir(folder), []);
  });
  async function store(ext, bytes) {
    const mime = VIDEO_TYPES[ext];
    const response = await owner("videos", upload(bytes, mime));
    assert.equal(response.status, 200);
    const info = await response.json();
    assert.match(info.id, /^[0-9a-f]{64}$/);
    assert.deepEqual(info, { id: info.id, mime, size: bytes.length });
    assert.deepEqual(await fs.readFile(path.join(folder, info.id)), bytes);
    const saved = await guest("resources/" + info.id + "?download=1");
    assert.equal(saved.headers.get("Content-Disposition"), 'attachment; filename="video-' + info.id.slice(0, 8) + '.' + ext + '"');
    assert.equal(saved.headers.get("Content-Type"), mime);
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), bytes);
    return info.id;
  }
  const id = await store("mp4", mp4);
  const other = await store("mp4", mp4);
  assert.notEqual(id, other);
  await store("webm", webm);
  await store("mov", ftyp("qt  "));
  await first.stop();
  const app = await launch(t, directory);
  const route = "resources/" + id;
  await t.test("public media URLs survive restart and support bounded, suffix and open ranges", async () => {
    assert.equal((await app.guest(route, upload())).status, 405);
    assert.equal((await app.owner("resources/")).status, 404);
    assert.equal((await app.guest("resources/%2e%2e%2fworkspace.sqlite")).status, 404);
    assert.equal((await app.guest("resources/" + "1".repeat(64))).status, 404);
    assert.equal((await app.guest("resources/." + id + ".part")).status, 404);
    const alias = randomBytes(32).toString("hex");
    await fs.symlink(id, path.join(folder, alias));
    assert.equal((await app.guest("resources/" + alias)).status, 404);
    const head = await app.guest(route, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("Accept-Ranges"), "bytes");
    assert.equal(head.headers.get("Content-Length"), String(mp4.length));
    assert.equal(head.headers.get("Content-Disposition"), null);
    assert.equal(await head.text(), "");
    for (const [range, start, end] of [["0-1", 0, 1], ["4-22", 4, 22], ["12-", 12, mp4.length - 1],
      ["-15", mp4.length - 15, mp4.length - 1], ["30-999999", 30, mp4.length - 1]]) {
      const res = await app.guest(route, { headers: { Range: "bytes=" + range, "If-Range": head.headers.get("ETag") } });
      assert.equal(res.status, 206);
      assert.equal(res.headers.get("Content-Range"), "bytes " + start + "-" + end + "/" + mp4.length);
      assert.equal(res.headers.get("Content-Length"), String(end - start + 1));
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), mp4.subarray(start, end + 1));
    }
    for (const range of ["999999-", "9-6", "-0", "0-1,2-3"]) {
      const res = await app.guest(route, { headers: { Range: "bytes=" + range } });
      assert.equal(res.status, 416);
      assert.equal(res.headers.get("Content-Range"), "bytes */" + mp4.length);
    }
    const full = await app.guest(route, { headers: { Range: "bytes=5-", "If-Range": '"obsolete"' } });
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), mp4);
  });
  await t.test("closing a document share revokes the page and keeps the media URL playable and downloadable", async () => {
    const doc = { id: "report", title: "Report", type: "文档", html: '<p>Demo</p><video controls data-video-id="' + id + '"></video>' };
    await app.post("workspace", { revision: 0, data: { docs: [doc], folders: [], chats: [] } });
    const share = enabled => app.post("share", { doc: doc.id, enabled });
    const { token } = await share(true);
    assert.equal((await app.guest("public/" + token)).status, 200);
    assert.equal((await app.guest(route)).status, 200);
    await share(false);
    assert.equal((await app.guest("public/" + token)).status, 404);
    const range = await app.guest(route, { headers: { Range: "bytes=4-7" } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), "ftyp");
    assert.match(range.headers.get("Cache-Control"), /immutable/);
    const download = await app.guest(route + "?download=1", { method: "HEAD" });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("Content-Disposition"), 'attachment; filename="video-' + id.slice(0, 8) + '.mp4"');
    const attachment = await app.guest(route + "?download=1");
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), mp4);
  });
  await t.test("image responses use byte signatures and fixed download names, and reject other content", async () => {
    for (const [mime, ext, bytes] of [
      ["image/png", "png", Buffer.from("89504e470d0a1a0a", "hex")],
      ["image/jpeg", "jpg", Buffer.from("ffd8ffe0", "hex")],
      ["image/gif", "gif", Buffer.from("GIF89a")],
      ["image/webp", "webp", Buffer.from("RIFF....WEBP")],
      [null, null, Buffer.from("<svg></svg>")],
    ]) {
      const key = randomBytes(32).toString("hex");
      await fs.writeFile(path.join(folder, key), bytes);
      const res = await app.guest("resources/" + key + "?download=1");
      if (!mime) {
        assert.equal(res.status, 404);
        continue;
      }
      assert.equal(res.headers.get("Content-Type"), mime);
      assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="image-' + key.slice(0, 8) + '.' + ext + '"');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    }
  });
});
