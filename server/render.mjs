import { launchChromium } from "./chromium.mjs";
import { fault } from "./storage.mjs";
import { origin } from "./address.mjs";
import { capturePath, captureResource } from "./capture/assets.mjs";
import { imageUrlPattern, readImage, storeImage } from "./attachments/image-store.mjs";
import { imageMime } from "./attachments/image-files.mjs";
import { isPrdShotName } from "../shared/workspace-files.mjs";
import { withCaptureMedia } from "../shared/html-preview.mjs";
const captures = new URL(origin + capturePath).href;
const images = new URL(origin + "/api/resources/").href;
const policy =
  `default-src 'none'; script-src 'unsafe-inline' ${captures}; style-src 'unsafe-inline' ${captures}; img-src data: blob: ${captures} ${images}; font-src data: ${captures}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
function isolate(html) {
  const meta =
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  return "<!doctype html>" + meta + html.replace(/<!doctype[^>]*>/gi, "");
}
async function offlineContext(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    deviceScaleFactor: 2,
    offline: true,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  // Only the supplied prototype's images and stored capture assets are visible.
  await ctx.routeWebSocket("**/*", socket => socket.close());
  await ctx.route("**/*", async route => {
    const request = route.request(), url = request.url();
    if (request.method() === "GET" && request.resourceType() === "image" && imageUrlPattern.test(url)) {
      const bytes = await readImage(url.slice(images.length)).catch(() => null);
      if (!bytes) return route.abort();
      return route.fulfill({contentType:imageMime(bytes) || "image/svg+xml", body:bytes});
    }
    if (request.method() === "GET" && url.startsWith(captures) &&
        ["image", "font", "script", "stylesheet"].includes(request.resourceType())) {
      const asset = await captureResource(url.slice(captures.length)).catch(() => null);
      if (asset) return route.fulfill(asset);
    }
    return route.abort();
  });
  return ctx;
}

export async function renderDelivery(raw) {
  if (!raw.prd || !raw.html) fault("请提供需求文档和 HTML 原型", 422);
  const browser = await launchChromium();
  try {
    const html = isolate(withCaptureMedia(raw.html, images));
    const ctx = await offlineContext(browser);
    const prd = await ctx.newPage(),
      proto = await ctx.newPage();
    ctx.on("page", (p) => {
      if (p !== prd && p !== proto) p.close();
    });
    await prd.setContent(
      isolate(raw.prd.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")),
    );
    const slots = await prd
      .locator("img[data-prd-shot]")
      .evaluateAll((els) => els.map((el) => el.dataset.prdShot));
    if (
      !slots.length ||
      slots.length > 30 ||
      !slots.every(isPrdShotName)
    )
      fault("PRD 缺少有效截图标记，请重新生成", 422);
    const views = new Set(slots);
    const shots = [];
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
      const image = await storeImage(png);
      shots.push(image.url);
      await prd
        .locator('img[data-prd-shot="' + name + '"]')
        .evaluateAll(
          (els, src) => els.forEach((e) => (e.src = src)),
          image.url,
        );
    }
    // A document checkout is a body fragment. Do not import the screenshot
    // browser's page wrapper or its private CSP into the user's document.
    return { prd: await prd.locator("body").innerHTML(), views: [...views], image_urls:shots };
  } finally {
    await browser.close();
  }
}
