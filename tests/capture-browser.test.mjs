import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";

const data = await mkdtemp(path.join(tmpdir(), "capture-browser-"));
process.env.XUYE_DATA = data;
const { db, setting, unseal } = await import("../server/storage.mjs");
const { isCaptureURL, openCaptureBrowser } = await import("../server/capture/browser.mjs");
after(async () => {
  db.close();
  await rm(data, { recursive: true, force: true });
});

test("web capture URLs require public web destinations and default ports", () => {
  for (const url of ["https://capture.example/page", "http://capture.example:80/", "https://例子.测试:443"])
    assert.equal(isCaptureURL(url), true, url);
  for (const url of ["", null, {}, "about:blank", "data:text/html,foo", "file:///etc/hosts", "ftp://capture.example",
    "https://capture.example:8443", "http://user:pass@capture.example", "http://localhost", "http://host.local",
    "http://127.1", "http://[::1]", "http://[::ffff:127.0.0.1]", "https://10.0.0.4", "http://172.16.0.1",
    "http://169.254.169.254", "http://168.63.129.16", "http://100.100.100.200", "http://192.168.1.2"])
    assert.equal(isCaptureURL(url), false, String(url));
});

test("Chromium routes redirects, subresources and WebSockets through pinned public addresses",
  { timeout: 20000 }, async t => {
    const hits = [], dials = [];
    const fixture = http.createServer((req, res) => {
      hits.push(req.url);
      if (req.url === "/redirect") res.writeHead(302, { Location: "http://blocked.example/leak" });
      else if (req.url === "/local") res.writeHead(302, { Location: loopback + "/leak" });
      else res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<title>Local test fixture</title>");
    });
    const sockets = new WebSocketServer({ server: fixture });
    sockets.on("connection", ws => { ws.send("ok"); ws.close(); });
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    const loopback = "http://127.0.0.1:" + fixture.address().port;
    t.after(() => {
      sockets.close();
      fixture.close();
      fixture.closeAllConnections();
    });
    // No external sites: route only the fixture's checked address to local HTTP.
    const fakeIP = "93.184.216.34", original = net.connect;
    t.mock.method(dns, "lookup", async host => ({
      address: host === "fixture.example" ? fakeIP : "127.0.0.1", family: 4,
    }));
    t.mock.method(net, "connect", (port, address, ready) => {
      dials.push({ port, address });
      if (address !== fakeIP || port !== 80) throw Error("Unexpected connection");
      return original(fixture.address().port, "127.0.0.1", ready);
    });
    const browser = await openCaptureBrowser({ width: 800, height: 600 });
    t.after(browser.close);
    const page = await browser.context.newPage();
    page.setDefaultTimeout(4500);
    await page.goto("http://fixture.example/");
    assert.equal(await page.title(), "Local test fixture");
    assert.equal(await page.evaluate(() => typeof RTCPeerConnection), "undefined");
    const outcome = await page.evaluate(async local => {
      async function load(url) {
        try { await fetch(url, { mode: "no-cors" }); return true; }
        catch { return false; }
      }
      function ws(url) {
        return new Promise(resolve => {
          const socket = new WebSocket(url);
          socket.onmessage = event => resolve(event.data);
          socket.onerror = () => resolve(false);
        });
      }
      return Promise.all([
        load("/asset"), load("/redirect"), load("http://blocked.example/secret"), load(local), load("/local"),
        ws("ws://fixture.example/"), ws("ws://blocked.example/"), ws("ws://fixture.example:9000/"),
        ws(local.replace(/^http/, "ws")),
      ]);
    }, loopback);
    assert.deepEqual(outcome, [true, false, false, false, false, "ok", false, false, false]);
    assert.ok(!hits.includes("/leak"));
    assert.ok(hits.includes("/redirect") && hits.includes("/asset"));
    assert.ok(dials.length >= 2 && dials.every(d => d.address === fakeIP && d.port === 80));
  });

const site = "https://account.example", other = "https://another.example";

async function withCapture(work) {
  const { context, close } = await openCaptureBrowser({ width: 800, height: 600 });
  try {
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (![site, other].includes(url.origin)) return route.abort();
      const headers = {};
      if (url.pathname === "/login")
        headers["Set-Cookie"] = "sid=fixture-http-only; Secure; HttpOnly; Path=/";
      if (url.pathname === "/logout")
        headers["Set-Cookie"] = "sid=; Max-Age=0; Secure; HttpOnly; Path=/";
      return route.fulfill({ contentType: "text/html", headers, body: "<title>Test account</title>" });
    });
    await work(await context.newPage());
  } finally {
    await close();
  }
}

async function signIn(page, origin) {
  await page.goto(origin + "/login");
  await page.evaluate(() => {
    document.cookie = "user=fixture-cookie; Secure; Path=/";
    localStorage.setItem("user", "fixture-local-storage");
    sessionStorage.setItem("temporary", "fixture-tab-only");
  });
}

async function checkAccount(page, origin, signedIn) {
  await page.goto(origin + "/details");
  const state = await page.evaluate(() => [document.cookie, localStorage.getItem("user"), sessionStorage.getItem("temporary")]);
  assert.deepEqual(state, signedIn ? ["user=fixture-cookie", "fixture-local-storage", null] : ["", null, null]);
  const cookies = await page.context().cookies(origin);
  const sid = cookies.find(c => c.name === "sid");
  if (signedIn) {
    assert.equal(sid?.value, "fixture-http-only");
    assert.equal(sid.httpOnly, true);
    assert.equal(sid.secure, true);
  } else assert.deepEqual(cookies, []);
}

async function signOut(page, origin) {
  await page.goto(origin + "/logout");
  await page.evaluate(() => {
    document.cookie = "user=; Max-Age=0; Secure; Path=/";
    localStorage.clear();
  });
}

test("fresh capture restores sealed cookies and origin storage, and honors website logout", { timeout: 25000 }, async () => {
  await withCapture(page => signIn(page, site));
  const sealed = setting("capture_profile_v1");
  assert.ok(sealed);
  assert.doesNotMatch(sealed, /fixture-|account\.example/);
  const profile = unseal(sealed);
  for (const marker of ["fixture-cookie", "fixture-http-only", "fixture-local-storage"])
    assert.ok(profile.includes(marker));
  assert.doesNotMatch(profile, /fixture-tab-only/);

  await withCapture(async page => {
    await checkAccount(page, other, false);
    await checkAccount(page, site, true);
    await signOut(page, site);
  });
  await withCapture(page => checkAccount(page, site, false));
});

test("closing an older capture preserves its own changes without undoing a concurrent logout", { timeout: 25000 }, async () => {
  await withCapture(page => signIn(page, site));
  await withCapture(async first => {
    await checkAccount(first, site, true);
    await withCapture(second => signOut(second, site));
    await signIn(first, other);
  });
  await withCapture(async page => {
    await checkAccount(page, site, false);
    await checkAccount(page, other, true);
  });
});

test("the site expiry is preserved across captures and expired cookies are no longer restored", async t => {
  const { captureProfile } = await import("../server/capture/profile.mjs");
  const profile = captureProfile();
  const expires = Math.floor(Date.now() / 1000) + 60;
  await profile.save({ storageState: async () => ({
    ...profile.storageState,
    cookies: [...profile.storageState.cookies, { name: "expiresSoon", value: "test", domain: "expires.example", path: "/", expires }],
  }) });
  const cookie = () => captureProfile().storageState.cookies.find(c => c.name === "expiresSoon");
  assert.equal(cookie().expires, expires);
  t.mock.method(Date, "now", () => expires * 1000);
  assert.equal(cookie(), undefined);
});

test("only owner input renews a capture, frame polling cannot keep the session alive", async t => {
  const { createCaptureService } = await import("../server/capture/service.mjs");
  const url = "https://fixture.example/";
  const closed = [];
  const service = createCaptureService("https://workspace.example", async size => {
    const page = {
      url: () => url, goto: async () => {}, isClosed: () => false, viewportSize: () => size,
      screenshot: async () => Buffer.from("static frame"), keyboard: { insertText: async () => {} },
    };
    return {
      context: { on() {}, setDefaultTimeout() {}, newPage: async () => page, pages: () => [page] },
      close: async () => { closed.push(size.width); },
    };
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const start = (owner, width) => service.action(owner, "start", { url, width });
  const a = await start("owner", 800), b = await start("other", 600);
  await start("owner", 700);
  await assert.rejects(start("owner", 900), { status: 429 });
  await service.action("other", "close", { id: a.id });
  await assert.rejects(service.action("other", "save", a), { status: 410 });
  assert.deepEqual(closed, []);
  const frame = await service.action("owner", "frame", a);
  assert.ok(frame.image);
  t.mock.timers.tick(9 * 60000);
  assert.equal((await service.action("owner", "frame", {...a, previous: frame.fingerprint})).image, null);
  await service.action("other", "input", {id: b.id, events: [{type:"text", text:"继续"}]});
  t.mock.timers.tick(61000);
  await assert.rejects(service.action("owner", "frame", a), {status:410});
  assert.deepEqual(closed.sort(), [700, 800]);
  assert.ok((await service.action("other", "frame", b)).image);
  await service.close("other");
  assert.deepEqual(closed, [700, 800, 600]);
});
