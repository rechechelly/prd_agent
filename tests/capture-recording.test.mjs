import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pageDocument, recordPage } from "../server/capture/recording.mjs";
import { launchBrowser } from "./browser-workspace.mjs";

const origin = "https://capture.invalid";
const cdn = "https://cdn.invalid";

test("interactive capture keeps only original HTML, loaded assets and sanitized reads for this page", async t => {
  const browser = await launchBrowser(t);
  const context = await browser.newContext();
  const save = recordPage(context);
  const page = await context.newPage();
  const font = await readFile(new URL("../node_modules/@excalidraw/excalidraw/dist/prod/fonts/Assistant/Assistant-Regular.woff2", import.meta.url));
  const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="//cdn.invalid/main.css">' +
    '<body>Tasks<img src="/check.svg"><iframe src="/other"></iframe>' +
    '<script src="//cdn.invalid/app.js"></script><script>document.body.append("rendered-only")</script></body>';
  const requests = [];
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    requests.push(url.href);
    const headers = { "Access-Control-Allow-Origin": "*", "Set-Cookie": "session=never-saved; Secure" };
    const reply = (contentType, body) => route.fulfill({ contentType, body, headers });
    switch (url.pathname) {
      case "/login": return reply("text/html", '<input type="password"><script src="/legacy.js"></script>');
      case "/admin": return reply("text/html", html);
      case "/other": return reply("text/html", '<script src="/other.js"></script>');
      case "/app.js": return reply("application/javascript", 'window.fields = { apiKey:"API_KEY", token:"Access Token", "select-token":"Select Token", password:"Password", href:"?token=" }');
      case "/legacy.js":
      case "/other.js": return reply("text/javascript", "window.legacy = 1");
      case "/main.css": return reply("text/css", "@font-face{font-family:App;src:url(app.woff2)} body{font-family:App}");
      case "/app.woff2": return reply("font/woff2", font);
      case "/check.svg": return reply("image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>');
      case "/invalid": return reply("application/json", "malformed");
      case "/large": return reply("application/json", '"' + "x".repeat(1024 * 1024) + '"');
      default: return reply("application/json", JSON.stringify({
        code: 200, rows: [{ name: "任务", access_token: "remove", apiKey: "remove" }],
        password: "remove", sessionId: "remove", nested: { refreshToken: "remove" },
        privateUrl: "https://test.invalid?token=remove", total_tokens: 20,
      }));
    }
  });
  await page.goto(origin + "/login");
  assert.equal(await save(page), null);
  await page.goto(origin + "/admin");
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([
      "/rows?page=1", "/rows?page=2", "/login", "/api/session", "/api/tokens", "/data?api_key=private",
      "/invalid", "/large", "https://cdn.invalid/unrelated",
    ].map(path => fetch(path).then(response => response.text())));
    await (await fetch("/mutate", { method: "POST", body: "ignore" })).text();
  });
  const popup = await context.newPage();
  await popup.goto(origin + "/other");
  const before = requests.length;
  const captured = await save(page);
  assert.equal(captured.html, html);
  assert.equal(captured.documentURL, origin + "/admin");
  assert.equal(captured.url, captured.documentURL);
  const files = captured.resources;
  assert.deepEqual([...files.keys()].sort(), [
    cdn + "/main.css", cdn + "/app.woff2", cdn + "/app.js",
    origin + "/check.svg", origin + "/rows?page=1", origin + "/rows?page=2",
  ].sort());
  assert.equal(files.get(cdn + "/app.js").type, "script");
  assert.equal(files.get(cdn + "/main.css").type, "style");
  assert.equal(files.get(cdn + "/app.woff2").type, "font");
  assert.equal(files.get(origin + "/check.svg").type, "image");
  const data = files.get(origin + "/rows?page=1");
  assert.deepEqual(Object.keys(data).sort(), ["body", "mime", "type"]);
  assert.deepEqual(JSON.parse(data.body), { code: 200, rows: [{ name: "任务" }], nested: {}, total_tokens: 20 });
  assert.deepEqual([...(await save(popup)).resources.keys()], [origin + "/other.js"]);
  assert.equal(requests.length, before);

  await page.evaluate(async () => {
    history.pushState({}, "", "/admin/other");
    await (await fetch("/rows?page=3")).text();
  });
  const next = await save(page);
  assert.equal(next.url, origin + "/admin/other");
  assert.equal(next.documentURL, origin + "/admin");
  assert.ok(next.resources.has(cdn + "/app.js"));
  assert.ok(next.resources.has(origin + "/rows?page=3"));
  assert.ok(!next.resources.has(origin + "/rows?page=1"));
});

test("sensitive or stale documents and late responses cannot cross navigation boundaries", async () => {
  const events = new EventEmitter();
  const save = recordPage(events);
  let url;
  const frame = { parentFrame: () => null, url: () => url };
  const page = { mainFrame: () => frame, url: () => url };
  const start = (path, type = "document", body = "<main>Page</main>", size = body.length, redirect) => {
    const target = origin + path;
    const request = {
      frame: () => frame, url: () => target, method: () => "GET", isNavigationRequest: () => type === "document",
      resourceType: () => type, redirectedFrom: () => redirect,
    };
    events.emit("request", request);
    return () => {
      if (type === "document") url = target;
      events.emit("response", {
        request: () => request, url: () => target, status: () => 200,
        headers: () => ({ "content-type": type === "document" ? "text/html" : "application/javascript", "content-length": size }),
        body: async () => Buffer.from(body),
      });
      events.emit("requestfinished", request);
    };
  };
  events.emit("request", { frame() { throw Error("Worker"); } });
  start("/home", "document", '<input type="password" value="secret">')();
  assert.equal(await save(page), null);
  start("/home", "document", '<script>window.accessToken = "123456789"</script>')();
  assert.equal(await save(page), null);
  start("/home?access_token=private")();
  assert.equal(await save(page), null);
  start("/home#access_token=private")();
  assert.equal(await save(page), null);
  start("/home")();
  const finishOld = start("/slow.js", "script");
  start("/next")();
  finishOld();
  start("/big.js", "script", "ignored", 11 * 1024 * 1024)();
  start("/config.js", "script", 'window.secretConfig = {"apiKey":"123456789"}')();
  assert.equal((await save(page)).resources.size, 0);
  const from = { url: () => origin + "/redirect", method: () => "GET", redirectedFrom: () => null };
  start("/app.js", "script", "alert(1)", 8, from)();
  const { resources } = await save(page);
  assert.equal(resources.size, 2);
  assert.equal(resources.get(origin + "/app.js"), resources.get(origin + "/redirect"));
});

test("route capture requests only the final same-origin HTML and rejects redirects and secrets", async () => {
  const initial = { documentURL: origin + "/home", html: "<main>Original</main>" };
  const calls = [];
  let closed = 0;
  async function load(path, status = 200, body = "<main>Report</main>", mime = "text/html") {
    const url = new URL(path, origin).href;
    const reader = {
      request: {
        async get(target, options) {
          calls.push(target);
          assert.equal(options.maxRedirects, 0);
          return { status: () => status, headers: () => ({ "content-type": mime }), body: () => Buffer.from(body) };
        },
      },
      close: () => { closed++; },
    };
    const context = { cookies: () => [], browser: () => ({ newContext: () => reader }) };
    return pageDocument({ url: () => url, context: () => context }, { ...initial, url });
  }
  assert.equal(await load("/home?filter=1#monthly"), initial.html);
  assert.equal(await load("/login"), undefined);
  assert.equal(await load("/report?access_token=do-not-forward"), undefined);
  assert.equal(await load(cdn + "/dashboard"), undefined);
  assert.deepEqual(calls, []);
  assert.equal(await load("/report?year=2026#chart"), "<main>Report</main>");
  assert.deepEqual(calls, [origin + "/report?year=2026"]);
  assert.equal(await load("/report", 302), undefined);
  assert.equal(await load("/report", 200, '<input type="password">'), undefined);
  assert.equal(await load("/report", 200, '<script>window.apiKey="123456789"</script>'), undefined);
  assert.equal(await load("/report", 200, "{}", "application/json"), undefined);
  assert.equal(await load("/client-route", 404), initial.html);
  assert.equal(closed, calls.length);
});
