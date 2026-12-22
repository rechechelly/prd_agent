import { captureProfile } from "./profile.mjs";
import dns from "node:dns/promises";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { launchChromium } from "../chromium.mjs";
import { isPublicIPv4 } from "../runtime/task-network.mjs";

// Azure's platform services also use a virtual IP outside the private ranges.
const allowedIP = address => isPublicIPv4(address) && address !== "168.63.129.16";
const allowedHost = host => net.isIPv4(host) ? allowedIP(host)
  : /^[a-z0-9.-]+\.[a-z][a-z0-9-]*\.?$/i.test(host) && !/\.(localhost|local|internal)\.?$/i.test(host);

export function isCaptureURL(value) {
  if (typeof value !== "string" || value.length > 8192 || !/^https?:\/\//i.test(value)) return false;
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && !url.port && allowedHost(url.hostname);
}

// Chromium uses SOCKS5 CONNECT for HTTP, HTTPS and WebSockets, including
// redirects. Parse just the greeting and destination, never headers or bodies.
async function destination(client) {
  let greeted = false, data = Buffer.alloc(0);
  for await (const chunk of client.iterator({ destroyOnReturn: false })) {
    data = Buffer.concat([data, chunk]);
    if (!greeted) {
      if (data.length < 2 || data.length < 2 + data[1]) continue;
      if (data[0] !== 5 || !data.subarray(2, 2 + data[1]).includes(0)) break;
      client.write(Buffer.from([5, 0]));
      greeted = true;
      data = data.subarray(2 + data[1]);
    }
    if (data.length < 5) continue;
    if (data[0] !== 5 || data[1] !== 1 || data[2] || ![1, 3].includes(data[3])) break;
    const end = data[3] === 1 ? 8 : 5 + data[4];
    if (data.length < end + 2) continue;
    const host = data[3] === 1 ? data.subarray(4, 8).join(".") : data.toString("latin1", 5, end);
    const port = data.readUInt16BE(end);
    if (!allowedHost(host) || (port !== 80 && port !== 443)) break;
    return { host, port, head: data.subarray(end + 2) };
  }
  throw Error("Invalid capture destination");
}

async function openProxy() {
  const sockets = new Set();
  const local = new Set(Object.values(networkInterfaces()).flat().map(n => n.address));
  const proxy = net.createServer(async client => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    client.setTimeout(15000, () => client.destroy());
    try {
      const { host, port, head } = await destination(client);
      // Bind the connection to the exact IPv4 we checked, without a second lookup.
      const { address } = await dns.lookup(host, { family: 4 });
      if (!allowedIP(address) || local.has(address) || client.destroyed) throw Error();
      const target = net.connect(port, address, () => {
        client.setTimeout(0);
        client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (head.length) target.write(head);
        client.pipe(target).pipe(client);
      });
      target.on("error", () => client.destroy());
      client.on("close", () => target.destroy());
    } catch {
      client.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
    }
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  return {
    server: "socks5://127.0.0.1:" + proxy.address().port,
    close() {
      proxy.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

export async function openCaptureBrowser({ width, height }) {
  const profile = captureProfile();
  const proxy = await openProxy();
  let browser, context, closing;
  async function dispose() {
    try {
      if (context) await profile.save(context);
    } finally {
      proxy.close();
      await browser?.close();
    }
  }
  const close = () => closing ??= dispose();
  try {
    browser = await launchChromium({
      proxy: { server: proxy.server, bypass: "<-loopback>" },
      args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    context = await browser.newContext({
      storageState: profile.storageState,
      viewport: { width, height }, acceptDownloads: false, serviceWorkers: "block",
    });
    // Remote captures only need web traffic. Don't let pages initiate peer
    // connections with independent address discovery and transport settings.
    await context.addInitScript(() => {
      for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
        Object.defineProperty(globalThis, name, { value: undefined });
      }
    });
    await context.route("**/*", route =>
      isCaptureURL(route.request().url()) ? route.continue() : route.abort("blockedbyclient"));
    return { context, close };
  } catch (error) {
    await close();
    throw error;
  }
}
