import { hash, randomBytes } from "node:crypto";
import { fault, storageFault } from "../storage.mjs";
import { openCaptureBrowser, isCaptureURL } from "./browser.mjs";
import { trackCapture } from "./snapshot.mjs";
import { pageDocument, recordPage } from "./recording.mjs";
import { checkReplay, interactiveHTML } from "./interactive.mjs";
import { saveCapture } from "./assets.mjs";

const invalid = () => fault("捕获操作无效");
const ended = () => fault("捕获会话已结束，请重新打开网页", 410);
const loading = () => fault("网页仍在加载，请稍后重试", 409);
const bounded = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));

function destination(url) {
  if (!isCaptureURL(url)) fault("请输入有效的 HTTP 或 HTTPS 网页地址");
  return url;
}

async function navigate(page, url) {
  destination(url);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    destination(page.url());
  } catch {
    fault("无法打开网页，请检查网址和服务器网络", 502);
  }
}

async function interact(page, event) {
  if (!event) invalid();
  const { type, x, y, key, text } = event;
  const view = page.viewportSize();
  if (["click", "move", "down", "up", "wheel"].includes(type)) {
    if (!(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x < view.width && y >= 0 && y < view.height))
      invalid();
    if (type === "click") return page.mouse.click(x, y, { clickCount: event.count === 2 ? 2 : 1 });
    await page.mouse.move(x, y);
    if (type === "down") return page.mouse.down();
    if (type === "up") return page.mouse.up();
    if (type === "wheel") {
      if (![event.deltaX, event.deltaY].every(Number.isFinite)) invalid();
      await page.mouse.wheel(bounded(event.deltaX, -5000, 5000), bounded(event.deltaY, -5000, 5000));
    }
    return;
  }
  if (type === "text" && typeof text === "string" && text.length <= 8192) return page.keyboard.insertText(text);
  if (type === "key" && typeof key === "string" && key.length <= 48) return page.keyboard.press(key);
  if (type === "navigate") return navigate(page, event.url);
  const options = { waitUntil: "domcontentloaded", timeout: 20000 };
  if (type === "back") return page.goBack(options);
  if (type === "forward") return page.goForward(options);
  if (type === "reload") return page.reload(options);
  invalid();
}

// Each remote browser belongs to the exact signed-in session that opened it.
// Only the workspace's encrypted browser profile is reused across captures.
export function createCaptureService(origin, openBrowser = openCaptureBrowser) {
  const sessions = new Map(), closing = new Set();
  async function dispose(state) {
    if (!sessions.delete(state.id)) return;
    clearTimeout(state.expiry);
    if (!state.browser) return;
    const done = state.browser.close().catch(() => console.warn("Remote capture did not close cleanly"));
    closing.add(done);
    try { await done; }
    finally { closing.delete(done); }
  }
  function keepAlive(state) {
    clearTimeout(state.expiry);
    state.expiry = setTimeout(() => void dispose(state), 10 * 60_000).unref();
  }
  async function close(owner, id) {
    await Promise.all([...sessions.values()].filter(s => s.owner === owner && (id === undefined || s.id === id)).map(dispose));
    return { ok: true };
  }
  async function start(owner, { url, width, height }) {
    destination(url);
    // A rapid reopen must see the cookies persisted by the preceding close.
    if (closing.size) await Promise.all(closing);
    if (sessions.size >= 3) fault("正在捕获的网页过多，请先关闭其他页面", 429);
    const size = {
      width: Number.isFinite(width) ? bounded(width, 320, 1920) : 1280,
      height: Number.isFinite(height) ? bounded(height, 240, 1200) : 800,
    };
    const id = randomBytes(24).toString("hex");
    const state = { id, owner, pending: 0, queue: Promise.resolve() };
    sessions.set(id, state);
    keepAlive(state);
    try {
      state.browser = await openBrowser(size);
      if (!sessions.has(id)) {
        await state.browser.close();
        ended();
      }
      const { context } = state.browser;
      state.snapshot = trackCapture(context);
      state.record = recordPage(context);
      context.setDefaultTimeout(10000);
      context.on("page", page => {
        if (context.pages().length > 4) void page.close().catch(() => {});
      });
      const page = await context.newPage();
      await navigate(page, url);
      return { id, ...size, url: page.url() };
    } catch (error) {
      await dispose(state);
      if (error.status) throw error;
      fault("捕获浏览器启动失败，请检查服务器上的 Chromium", 503);
    }
  }
  function current(state) {
    if (!sessions.has(state.id)) ended();
    const pages = state.browser.context.pages();
    if (!pages.length) {
      void dispose(state);
      ended();
    }
    // A sign-in popup can briefly be blank and may never navigate.
    const page = pages.findLast(p => !p.isClosed() && isCaptureURL(p.url()));
    if (!page) loading();
    return page;
  }
  async function frame(state, moving) {
    const page = current(state);
    // Reduce transfer size in motion. The next still frame restores full preview
    // quality. Neither preview is used when saving the actual HTML and assets.
    const jpeg = await page.screenshot({ type: "jpeg", quality: moving ? 65 : 80, timeout: 6000 }).catch(loading);
    if (current(state) !== page) loading();
    return { jpeg, url: page.url(), fingerprint: hash("sha256", jpeg) };
  }
  async function action(owner, name, input) {
    if (!owner || !input || typeof input !== "object") invalid();
    if (name === "start") return start(owner, input);
    if (typeof input.id !== "string") invalid();
    if (name === "close") return close(owner, input.id);
    const state = sessions.get(input.id);
    if (!state || state.owner !== owner) ended();
    if (name === "frame") {
      // Polling a forgotten tab must not keep a logged-in browser alive.
      state.frame ??= frame(state, input.moving === true).finally(() => { state.frame = null; });
      const { jpeg, url, fingerprint } = await state.frame;
      const image = input.previous === fingerprint ? null : "data:image/jpeg;base64," + jpeg.toString("base64");
      return { image, url, fingerprint };
    }
    if (name !== "save" && name !== "input") invalid();
    if (state.pending >= 8) loading();
    keepAlive(state);
    state.pending++;
    const task = state.queue.then(async () => {
      const page = current(state);
      if (name === "input") {
        if (!Array.isArray(input.events) || input.events.length > 64) invalid();
        for (const event of input.events) {
          try { await interact(page, event); }
          catch (error) {
            if (error.status) throw error;
            invalid();
          }
        }
        return { ok: true };
      }
      try {
        const result = await saveCapture(origin, async (store, batch) => {
          const url = page.url();
          const record = await state.record(page);
          let snapshot;
          if (record) {
            try {
              const html = await pageDocument(page, record);
              const candidate = html && await interactiveHTML({ ...record, html }, store, batch);
              if (candidate) {
                const outline = await checkReplay(page, candidate.html, batch);
                snapshot = {...candidate, outline};
              }
            } catch {
              // Unsupported page scripts and offline boot failures use the rendered snapshot below.
            }
          }
          if (!snapshot) {
            batch.reset();
            snapshot = { ...await state.snapshot(page, store), interactive: false };
          }
          if (current(state) !== page || page.url() !== url) loading();
          return snapshot;
        });
        await dispose(state);
        return result;
      } catch (error) {
        if (error.status || storageFault(error)) throw error;
        fault("网页捕获失败，请重试", 422);
      }
    }).finally(() => { state.pending--; });
    state.queue = task.catch(() => {});
    return task;
  }
  return { action, close };
}
