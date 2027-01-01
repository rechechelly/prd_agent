import { ui } from "../i18n.js";
import { api, changed, flush, storageFailure } from "../service";
import { $, toast } from "../shared";
import "./web-capture.css";

const request = (action, body, options) => api("web-capture/" + action, body, options);
const release = id => request("close", { id }, { keepalive: true }).catch(() => {});
const inputBatchMs = 12, activeFrameMs = 60, movingFrameMs = 125, idleFrameMs = 1600;

export function installWebCapture(canCapture, redraw) {
  const bar = $("captureBar"), address = $("captureUrl"), viewport = $("captureViewport"),
    frame = $("captureFrame"), keyboard = $("captureKeyboard"), status = $("captureStatus"),
    save = $("captureSave"), cancel = $("captureClose"), nav = $("captureNav");
  let selected, active;

  function controls() {
    bar.classList.toggle("active", !!active);
    viewport.hidden = !active;
    const busy = !!active && (frame.hidden || active.saving);
    address.disabled = bar.querySelector("[type=submit]").disabled = busy;
    for (const button of nav.children) button.disabled = busy;
    save.disabled = busy;
    cancel.disabled = !!active?.saving;
  }

  function close() {
    if (active?.id) release(active.id);
    clearTimeout(active?.inputTimer);
    clearTimeout(active?.frameTimer);
    active = null;
    address.value = keyboard.value = status.textContent = "";
    frame.hidden = true;
    frame.removeAttribute("src");
    controls();
  }

  function sync(file) {
    if (selected !== file || (active && !active.saving && file.html !== active.base)) close();
    selected = file;
    bar.hidden = !file;
  }

  // Keep input ordered without waiting for an unrelated screenshot transfer.
  const send = s => request("input", { id: s.id, events: s.events.splice(0, 64) });

  function scheduleInput(s, delay) {
    if (s === active && !s.saving && !s.pending && !s.inputTimer && s.events.length)
      s.inputTimer = setTimeout(() => sendInput(s), delay);
  }

  async function sendInput(s) {
    s.inputTimer = null;
    const direct = s.drag?.started || s.events.some(e => e.type !== "move");
    s.pending = send(s);
    boostFrames(s, direct);
    try {
      await s.pending;
    } catch (error) {
      if (s !== active || s.saving) return;
      if (!error.status || error.status === 410) close();
      toast(error.message);
    } finally {
      s.pending = null;
      scheduleInput(s, 0);
      boostFrames(s, direct);
    }
  }

  function boostFrames(s, direct) {
    const now = performance.now();
    // A click or scroll must also wake a screen that was just hovering.
    if (now >= s.activeUntil || (direct && now >= s.directUntil)) scheduleFrame(s, inputBatchMs);
    if (direct) s.directUntil = now + 250;
    s.activeUntil = now + 750;
  }

  function scheduleFrame(s, delay) {
    clearTimeout(s.frameTimer);
    if (s === active && !s.saving && !s.reading && !document.hidden)
      s.frameTimer = setTimeout(() => refreshFrame(s), delay);
  }

  async function refreshFrame(s) {
    const start = performance.now();
    s.reading = request("frame", { id: s.id, previous: s.previous, moving: start < s.movingUntil });
    try {
      const result = await s.reading;
      if (s !== active || s.saving) return;
      if (document.activeElement !== address) address.value = result.url;
      s.previous = result.fingerprint;
      s.unchanged = result.image ? 0 : s.unchanged + 1;
      s.delay = result.image ? movingFrameMs : Math.min(idleFrameMs, s.delay * 2);
      if (result.image) frame.src = result.image;
      status.textContent = "";
      if (frame.hidden && result.image) {
        frame.hidden = false;
        controls();
      }
    } catch (error) {
      if (s !== active || s.saving) return;
      if (error.status === 409) {
        s.delay = 250;
        status.textContent = error.message;
      } else {
        close();
        toast(error.message);
      }
    } finally {
      s.reading = null;
      const now = performance.now();
      // Pace frame starts, including time already spent capturing and transferring.
      // Repeated pointer moves over unchanged content do not need full-rate screenshots.
      const activeInterval = now < s.directUntil || s.unchanged < 2 ? activeFrameMs : movingFrameMs;
      const interval = now < s.activeUntil ? activeInterval : s.delay;
      scheduleFrame(s, Math.max(0, start + interval - now));
    }
  }

  bar.onsubmit = async event => {
    event.preventDefault();
    if (!canCapture(selected) || address.disabled) return;
    let url;
    try {
      const value = address.value.trim();
      url = new URL(/^[a-z][\w+.-]*:/i.test(value) ? value : "https://" + value);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw Error();
    } catch {
      return toast(ui("请输入有效的 HTTP 或 HTTPS 网页地址"));
    }
    address.blur();
    if (active) return enqueue({ type: "navigate", url: url.href });
    const s = active = { file: selected, base: selected.html, events: [], saving: false,
      delay: movingFrameMs, unchanged: 0, activeUntil: 0, directUntil: 0, movingUntil: 0 };
    status.textContent = ui("正在打开网页…");
    controls();
    try {
      const browser = await request("start", { url: url.href, width: viewport.clientWidth, height: viewport.clientHeight });
      if (s !== active) return release(browser.id);
      Object.assign(s, browser);
      scheduleFrame(s, 0);
    } catch (error) {
      if (s !== active) return;
      close();
      toast(error.message);
    }
  };

  save.onclick = async () => {
    const s = active;
    if (!s || save.disabled) return;
    s.saving = true;
    status.textContent = ui("正在捕获网页…");
    controls();
    clearTimeout(s.inputTimer);
    s.inputTimer = null;
    clearTimeout(s.frameTimer);
    try {
      await Promise.all([flush(), s.pending]);
      while (s === active && s.events.length) await send(s);
      // Saving closes Chromium. Let the final screenshot settle before closing its page.
      await s.reading?.catch(() => {});
      if (s !== active) return;
      const { html, missing, interactive } = await request("save", { id: s.id });
      if (s !== active) return;
      s.id = null;
      if (!canCapture(s.file) || s.file.html !== s.base) throw Error(ui("正文已更新，请重新捕获"));
      s.file.html = html;
      changed();
      try {
        await flush();
      } catch (error) {
        // The remote browser is already closed. Keep the unsaved capture in
        // memory for the normal save retry instead of losing it on disk errors.
        if (!storageFailure(error) && s.file.html === html) {
          s.file.html = s.base;
          changed();
        }
        throw error;
      }
      if (s !== active) return;
      close();
      redraw();
      toast(interactive === false ? ui("已保存为静态快照，原网页交互不可用") :
        missing ? ui("已保存，部分资源未能捕获") : ui("已保存"));
    } catch (error) {
      if (s !== active && s.id) return;
      if (!s.id || error.status === 410) {
        if (s === active) {
          close();
          redraw();
        }
      } else {
        s.saving = false;
        status.textContent = "";
        controls();
        scheduleInput(s, 0);
        scheduleFrame(s, 0);
      }
      toast(error.message);
    }
  };

  function enqueue(event) {
    const s = active;
    if (!s || s.saving || frame.hidden) return;
    if (event.type === "wheel" || s.drag?.started) s.movingUntil = performance.now() + 180;
    const last = s.events.at(-1);
    const hover = event.type === "move" && !s.drag?.started;
    if (hover && last?.type === "move") s.events.pop();
    // Batch redundant movement between previews, without holding a click,
    // keystroke or drag behind a pending hover.
    if (!hover && last?.type === "move" && s.inputTimer) {
      clearTimeout(s.inputTimer);
      s.inputTimer = null;
    }
    if (event.type === "wheel" && last?.type === "wheel") {
      event.deltaX += last.deltaX;
      event.deltaY += last.deltaY;
      s.events.pop();
    }
    s.events.push(event);
    scheduleInput(s, hover && s.unchanged >= 2 ? 45 : inputBatchMs);
  }

  function point(event) {
    const rect = frame.getBoundingClientRect();
    const scale = (offset, size, pixels) => Math.max(0, Math.min(pixels - 1, Math.floor(offset * pixels / size)));
    return {
      x: scale(event.clientX - rect.left, rect.width, active.width),
      y: scale(event.clientY - rect.top, rect.height, active.height),
    };
  }
  frame.onpointerdown = event => {
    if (!active || active.saving || event.button !== 0 || !event.isPrimary) return;
    active.skipClick = false;
    if (event.pointerType === "touch") return;
    frame.setPointerCapture(event.pointerId);
    active.drag = { id: event.pointerId, origin: point(event), x: event.clientX, y: event.clientY };
  };
  frame.onpointermove = event => {
    if (!active || !event.isPrimary) return;
    if (event.pointerType === "touch") return enqueue({ type: "wheel", ...point(event),
      deltaX: -event.movementX, deltaY: -event.movementY });
    const drag = active.drag;
    if (drag && !drag.started) {
      // Keep ordinary clicks and double clicks intact despite small pointer movements.
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
      drag.started = true;
      active.skipClick = true;
      enqueue({ type: "down", ...drag.origin });
    }
    const pos = point(event);
    if (drag) drag.last = pos;
    enqueue({ type: "move", ...pos });
  };
  frame.onpointerup = frame.onpointercancel = frame.onlostpointercapture = event => {
    const drag = active?.drag;
    if (!drag || drag.id !== event.pointerId) return;
    active.drag = null;
    if (drag.started) enqueue({ type: "up", ...(event.type === "pointerup" ? point(event) : drag.last) });
  };
  frame.onclick = event => {
    if (!active || active.skipClick) return;
    keyboard.focus({ preventScroll: true });
    enqueue({ type: "click", ...point(event), count: event.detail === 2 ? 2 : 1 });
  };
  frame.onwheel = event => {
    event.preventDefault();
    enqueue({ type: "wheel", ...point(event), deltaX: event.deltaX, deltaY: event.deltaY });
  };

  keyboard.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    const control = event.ctrlKey || event.metaKey;
    if (control && event.key.toLowerCase() === "v") return;
    if (!/^(Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(Left|Right|Up|Down))$/.test(event.key) &&
        !(control && /^[az]$/i.test(event.key))) return;
    event.preventDefault();
    enqueue({ type: "key", key: (control ? "Control+" : "") + (event.shiftKey ? "Shift+" : "") + event.key });
  };
  // The local input only handles IME composition, mobile keyboards and paste.
  keyboard.oninput = keyboard.oncompositionend = event => {
    if (event.isComposing) return;
    const text = keyboard.value;
    keyboard.value = "";
    for (let start = 0; start < text.length;) {
      let end = start + 8192;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      enqueue({ type: "text", text: text.slice(start, end) });
      start = end;
    }
  };

  nav.onclick = event => {
    const button = event.target.closest("button");
    if (button) enqueue({ type: button.dataset.action });
  };
  cancel.onclick = close;
  window.addEventListener("pagehide", close);
  document.addEventListener("visibilitychange", () => {
    if (active?.id) scheduleFrame(active, 0);
  });
  return { sync, get active() { return !!active; } };
}
