// Bundled applications often derive their routes from window.location.
// Keep the original URL local to the bundle. A plain script must retain
// global declarations used by other scripts and inline event handlers.
export function wrapScript(source) {
  return "(function(window,self,location,history){\n" + source +
    "\n}).call(globalThis,window.__psWindow,window.__psWindow,window.__psWindow.location,window.__psWindow.history);";
}

// This runs before the captured page scripts in an opaque sandboxed srcdoc.
// The document's CSP enforces the resource allowlist independently of JS.
function replay(original, resources, baseURL, mediaRoot) {
  const route = new URL(original);
  const noop = () => {};
  route.assign = route.replace = route.reload = noop;
  const update = (state, _title, path) => {
    if (path != null) route.href = new URL(path, route).href;
    history.state = state;
  };
  const history = { state: null, length: 1, back: noop, forward: noop, go: noop, pushState: update, replaceState: update };
  const view = new Proxy(window, {
    get(target, key) {
      if (key === "location") return route;
      if (key === "history") return history;
      if (key === "self" || key === "window") return view;
      const value = target[key];
      return typeof value === "function" && !value.prototype && typeof key === "string" && /^[a-z]/.test(key)
        ? value.bind(target) : value;
    },
    set(target, key, value) {
      return key === "location" || Reflect.set(target, key, value);
    },
  });
  Object.defineProperty(window, "__psWindow", { value: view });

  // Opaque origins throw on access. Give each render empty, ephemeral stores.
  Object.defineProperty(document, "cookie", { get: () => "", set: noop });
  for (const key of ["localStorage", "sessionStorage"]) {
    const entries = new Map();
    Object.defineProperty(window, key, { value: {
      getItem: k => entries.get(String(k)) ?? null,
      setItem(k, v) { entries.set(String(k), String(v)); },
      removeItem(k) { entries.delete(String(k)); },
      clear() { entries.clear(); },
      key: i => [...entries.keys()][i] ?? null,
      get length() { return entries.size; },
    } });
  }
  for (const key of ["RTCPeerConnection", "webkitRTCPeerConnection"])
    Object.defineProperty(window, key, { value: undefined });

  // Let the page handle clicks and form events locally.
  window.navigation?.addEventListener("navigate", event => {
    if (event.cancelable && !event.destination.sameDocument) event.preventDefault();
  });
  window.addEventListener("submit", event => {
    if ((event.submitter?.formMethod || event.target.method) !== "dialog") event.preventDefault();
  });
  window.addEventListener("click", event => {
    if (event.defaultPrevented) return;
    // The share sandbox blocks form submits before dispatching a submit
    // event. For method=dialog only, run the local cancelable event ourselves.
    const submitter = event.target.closest?.("button,input");
    const form = submitter?.type === "submit" && submitter.form;
    const dialog = form && form.closest("dialog[open]");
    if (dialog && (submitter.formMethod || form.method) === "dialog") {
      event.preventDefault();
      if (!form.noValidate && !submitter.formNoValidate && !form.reportValidity()) return;
      const submit = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter });
      if (form.dispatchEvent(submit) && dialog.open) dialog.close(submitter.value);
      return;
    }
    const href = event.target.closest?.("a[href],area[href]")?.getAttribute("href");
    if (href == null) return;
    event.preventDefault();
    // A bare fragment in srcdoc would otherwise resolve against PaperSail's base URL.
    if (href.startsWith("#") && href.length > 1) window.location.hash = href;
  });
  window.addEventListener("hashchange", () => { route.hash = window.location.hash; });

  function resolve(value) {
    try { return new URL(value, baseURL || route).href.split("#")[0]; }
    catch { return ""; }
  }
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const method = init?.method ?? request?.method ?? "GET";
    const entry = resources[resolve(request?.url ?? input)];
    if (String(method).toUpperCase() !== "GET" || entry?.type !== "json")
      throw new TypeError("Request unavailable in this capture");
    return new Response(entry.text, { headers: { "Content-Type": "application/json" } });
  };

  // Chunk loaders identify scripts by the original src, even when the
  // browser actually loads a data URI or a PaperSail capture asset.
  const read = HTMLScriptElement.prototype.getAttribute;
  HTMLScriptElement.prototype.getAttribute = function (key) {
    if (key === "src" && this.dataset.psSrc) return this.dataset.psSrc;
    return read.call(this, key);
  };
  const local = new Set(Object.values(resources).map(item => item.url).filter(Boolean));
  function remap(prototype, attribute, type) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, attribute);
    const missing = new WeakSet();
    const assign = function (value) {
      const direct = /^(data|blob):/i.test(value) || local.has(value) ||
        (type === "image" && typeof value === "string" && value.startsWith(mediaRoot) &&
          /^[a-f0-9]{64}$/.test(value.slice(mediaRoot.length)));
      const entry = !direct && resources[resolve(value)];
      if (!direct && entry?.type !== type) {
        // A missing image may have another missing placeholder as its onerror fallback.
        if (!missing.has(this)) {
          missing.add(this);
          queueMicrotask(() => { if (missing.has(this)) this.dispatchEvent(new Event("error")); });
        }
        return;
      }
      missing.delete(this);
      if (type === "script" && entry) this.dataset.psSrc = value;
      return descriptor.set.call(this, direct ? value : entry.url);
    };
    Object.defineProperty(prototype, attribute, { ...descriptor, set: assign });
    const write = prototype.setAttribute;
    prototype.setAttribute = function (key, value) {
      if (key === attribute) return assign.call(this, value);
      return write.call(this, key, value);
    };
  }
  remap(HTMLScriptElement.prototype, "src", "script");
  remap(HTMLImageElement.prototype, "src", "image");
  remap(HTMLLinkElement.prototype, "href", "style");
}

export function replayScript(pageURL, resources, baseURL, mediaRoot) {
  const encode = value => JSON.stringify(value).replaceAll("<", "\\u003c");
  return "(" + replay.toString() + ")(" + [pageURL, resources, baseURL, mediaRoot].map(encode).join(",") + ");";
}
