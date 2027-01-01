import { launchChromium } from "./chromium.mjs";
import { fault } from "./storage.mjs";
import { origin } from "./address.mjs";
import { openCapturedFrame } from "./capture/interactive.mjs";
import { capturePath, captureResource } from "./capture/assets.mjs";
import { isPrdShotName } from "../shared/workspace-files.mjs";
const captures = new URL(origin + capturePath).href;
const policy =
  `default-src 'none'; script-src 'unsafe-inline' ${captures}; style-src 'unsafe-inline' ${captures}; img-src data: blob: ${captures}; font-src data: ${captures}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
function isolate(html) {
  const meta =
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  return "<!doctype html>" + meta + html.replace(/<!doctype[^>]*>/gi, "");
}
async function offlineContext(browser, scale) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    deviceScaleFactor: scale,
    offline: true,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  // Use only the local capture store, including for dynamically loaded chunks.
  await ctx.routeWebSocket("**/*", socket => socket.close());
  await ctx.route("**/*", async route => {
    const request = route.request(), url = request.url();
    if (request.method() === "GET" && url.startsWith(captures) &&
        ["image", "font", "script", "stylesheet"].includes(request.resourceType())) {
      const asset = await captureResource(url.slice(captures.length)).catch(() => null);
      if (asset) return route.fulfill(asset);
    }
    return route.abort();
  });
  return ctx;
}

// Load the saved file in the same opaque sandbox as the editor. Never reuse a
// capture profile, contact the original site or interact with its controls.
export async function inspectCapture(html, inspect, signal, options) {
  signal?.throwIfAborted();
  const browser = await launchChromium({ timeout: 5000 });
  const stop = () => void browser.close().catch(() => {});
  const deadline = AbortSignal.timeout(4500);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  cancel.addEventListener("abort", stop, { once: true });
  try {
    cancel.throwIfAborted();
    const ctx = await offlineContext(browser, 1);
    const page = await ctx.newPage();
    const frame = await openCapturedFrame(page, isolate(html), captures);
    return await frame.evaluate(inspect, options);
  } finally {
    cancel.removeEventListener("abort", stop);
    await browser.close();
  }
}

export async function renderDelivery(raw, trace) {
  const browser = await launchChromium();
  try {
    const ctx = await offlineContext(browser, 2);
    const prd = await ctx.newPage(),
      proto = await ctx.newPage();
    ctx.on("page", (p) => {
      if (p !== prd && p !== proto) p.close();
    });
    if (!raw.prd) {
      const html = isolate(raw.html);
      await proto.setContent(html, { timeout: 15000 });
      if (
        !(await proto
          .locator("body")
          .evaluate(
            (el) =>
              !!el.innerText.trim() ||
              !!el.querySelector("img,svg,canvas,input,button,iframe,video"),
          ))
      )
        fault("HTML 原型未渲染出可见内容", 422);
      return { html };
    }
    await prd.setContent(
      isolate(raw.prd.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")),
    );
    const slots = await prd
      .locator("img[data-prd-shot]")
      .evaluateAll((els) => els.map((el) => el.dataset.prdShot));
    if (!raw.html) {
      if (slots.length)
        fault(
          "独立 PRD 使用了尚无配套原型的截图标记，请改为已有图片或文字说明",
          422,
        );
      if (!(await prd.locator("body").innerText()).trim())
        fault("PRD 正文为空", 422);
      return { prd: await prd.content() };
    }
    if (
      !slots.length ||
      slots.length > 30 ||
      !slots.every(isPrdShotName)
    )
      fault("PRD 缺少有效截图标记，请重新生成", 422);
    const html = isolate(raw.html);
    const views = new Set(slots);
    let captured = 0;
    trace?.recordEvent({ screenshots: { captured, total: views.size } });
    for (const name of views) {
      await proto.goto("about:blank");
      await proto.setContent(html, { timeout: 15000 });
      try {
        await proto.evaluate(
          (n) =>
            Promise.race([
              Promise.resolve(window.showPrdView?.(n)),
              new Promise((_, reject) =>
                setTimeout(() => reject(Error("视图未就绪")), 5000),
              ),
            ]),
          name,
        );
      } catch (error) {
        const detail = error.message.split("\n")[0].slice(0, 180);
        fault("原型打开截图视图 " + name + " 失败：" + detail, 422);
      }
      const block = proto.locator('[data-prd-view="' + name + '"]').first();
      if (!(await block.count())) fault("原型找不到 PRD 对应区块 " + name, 422);
      const png = await block.screenshot({
        timeout: 6500,
        animations: "disabled",
      });
      await prd
        .locator('img[data-prd-shot="' + name + '"]')
        .evaluateAll(
          (els, src) => els.forEach((e) => (e.src = src)),
          "data:image/png;base64," + png.toString("base64"),
        );
      trace?.recordEvent({
        screenshots: { captured: ++captured, total: views.size },
      });
    }
    // A document checkout is a body fragment. Do not import the screenshot
    // browser's page wrapper or its private CSP into the user's document.
    return { html, prd: await prd.locator("body").innerHTML(), views: [...views] };
  } finally {
    await browser.close();
  }
}
