import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

// Capture a short moving picture with its own audio track, without a camera or microphone.
async function recordClip(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext("2d");
    const stream = canvas.captureStream(20);
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const target = audio.createMediaStreamDestination();
    tone.connect(target);
    tone.start();
    stream.addTrack(target.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8,opus" });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < 24; i++) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#6054db";
      ctx.fillRect(i * 10, 45, 80, 90);
      await new Promise(resolve => setTimeout(resolve, 55));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    await audio.close();
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  return Buffer.from(bytes);
}

async function checkPlayer(page, clip, shared = false) {
  const container = shared ? page.frameLocator("#view") : page.locator("#editor .ProseMirror");
  const player = container.locator(".document-video-player");
  const video = player.locator("video");
  await video.waitFor();
  await player.locator("select[data-video-speed]").selectOption("1.5");
  await video.evaluate(el => { el.muted = true; });
  await video.click();
  // The shared document forbids scripts. Listen for media events from its same-origin parent.
  const result = await page.evaluate(async shared => {
    const root = shared ? document.querySelector("#view").contentDocument : document.querySelector("#editor");
    const el = root.querySelector(".document-video-player video");
    el.volume = 0.35;
    while (el.currentTime < 0.2 && !el.ended)
      await new Promise(resolve => el.addEventListener("timeupdate", resolve, { once: true }));
    el.pause();
    const played = el.currentTime;
    const seeked = new Promise(resolve => el.addEventListener("seeked", resolve, { once: true }));
    el.currentTime = 0.1;
    await seeked;
    return { src: el.currentSrc, controls: el.controls, inline: el.playsInline, rate: el.playbackRate,
      width: el.videoWidth, volume: el.volume, played, paused: el.paused, position: el.currentTime };
  }, shared);
  assert.ok(result.controls && result.inline && result.paused);
  assert.equal(result.width, 320);
  assert.equal(result.rate, 1.5);
  assert.equal(result.volume, 0.35);
  assert.ok(result.played >= 0.2 && Math.abs(result.position - 0.1) < 0.02);
  const [download] = await Promise.all([page.waitForEvent("download"), player.locator("a[download]").click()]);
  assert.ok(clip.equals(await readFile(await download.path())), "Downloaded video should match uploaded bytes");
  return result.src;
}

test("文档插入视频，重载和分享后可播放、跳转、调速、下载，关闭分享后视频直链仍可用", { timeout: 45000 }, async t => {
  const browser = await launchBrowser(t);
  const file = { id: randomUUID(), type: "文档", title: "演示", html: "<p>操作说明</p><p></p><p>验收结果</p>" };
  const owner = await savedWorkspace(t, browser, file);
  const clip = await recordClip(owner);
  const editor = owner.locator("#editor .ProseMirror");
  await editor.locator("p").nth(1).hover();
  await owner.locator(".blockHandle").click();
  const [chooser] = await Promise.all([owner.waitForEvent("filechooser"),
    owner.locator('.blockMenu button[title="插入视频"]').click()]);
  assert.match(await chooser.element().getAttribute("accept"), /mp4/i);
  await chooser.setFiles({ name: "操作演示.webm", mimeType: "video/webm", buffer: clip });
  await editor.locator("video[data-video-id]").waitFor();
  await owner.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  const saved = await owner.request.get("/api/workspace/file", { params: { id: file.id } });
  const { html } = (await saved.json()).file;
  assert.match(html, /操作说明.*<video\b[^>]*data-video-id="[a-f0-9]{64}"[^>]*><\/video>.*验收结果/s);
  assert.doesNotMatch(html, /blob:|data:video|document-video-player|data-video-speed/);
  await owner.reload();
  const resourceURL = await checkPlayer(owner, clip);
  assert.match(new URL(resourceURL).pathname, /\/api\/resources\/[a-f0-9]{64}$/);

  const toggle = enabled => owner.request.post("/api/share", { data: { doc: file.id, enabled } });
  const { url, token } = await (await toggle(true)).json();
  const guest = await browser.newPage({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
  t.after(() => guest.close());
  guest.setDefaultTimeout(8000);
  await guest.goto(url);
  assert.equal(await checkPlayer(guest, clip, true), resourceURL);
  assert.ok((await toggle(false)).ok());
  await guest.getByRole("heading", { name: "分享链接不可用" }).waitFor();
  assert.equal((await guest.request.get(new URL("/api/public/" + token, url).href)).status(), 404);
  const range = await guest.request.get(resourceURL, { headers: { Range: "bytes=10-29" } });
  assert.equal(range.status(), 206);
  assert.deepEqual(await range.body(), clip.subarray(10, 30));
  assert.ok(clip.equals(await (await guest.request.get(resourceURL)).body()));
});
