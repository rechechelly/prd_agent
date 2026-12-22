import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { launchBrowser, savedWorkspace } from './browser-workspace.mjs';

const login = String.raw`<!doctype html><meta charset="utf-8">
  <form><input type="password" autocomplete="off"><button>登录</button></form>
  <script>
    document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      if (document.querySelector('input').value !== 'test-pass') return;
      sessionStorage.setItem('token','private-session');
      document.body.innerHTML = '<button onclick="document.querySelector(\'dialog\').showModal()">设置</button>' +
        '<label>额度<input type="range" value="50" style="width:240px"></label><span id="amount">50</span>' +
        '<dialog>额度调整<img src="/icon.svg"><img src="/icon.svg"></dialog>';
      document.querySelector('input').onchange = event => {
        document.querySelector('#amount').textContent = event.target.value;
      };
    };
  </script>`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="16"><rect width="20" height="16" fill="purple"/></svg>';

test('remote login and slider drag → editable HTML → public share with independent assets', async t => {
  const browser = await launchBrowser(t);
  const file = { id: randomUUID(), type: '交互 HTML', title: '在线原型', html: '<p>旧内容</p>' };
  const page = await savedWorkspace(t, browser, file, {onDirectory: dir => { process.env.XUYE_DATA = dir; }});
  const origin = new URL(page.url()).origin;
  const guest = await browser.newPage();
  t.after(() => guest.close());
  guest.setDefaultTimeout(8000);
  const endpoint = origin + '/api/web-capture/start';
  const data = {url: 'http://localhost/'};
  assert.equal((await guest.request.post(endpoint, {data})).status(), 401);
  assert.equal((await page.request.post(endpoint, {data})).status(), 400);
  const { createCaptureService } = await import('../server/capture/service.mjs');
  const { openCaptureBrowser } = await import('../server/capture/browser.mjs');
  const { db } = await import('../server/storage.mjs');
  t.after(() => db.close());
  let remote, id;
  // The real capture service runs in-process so the remote site can be a
  // deterministic Chromium fixture, without a public server or real account.
  const service = createCaptureService(origin, async size => {
    const instance = await openCaptureBrowser(size);
    instance.context.on('page', target => { remote = target; });
    await instance.context.route('https://capture.example/**', route => route.fulfill(
      route.request().url().endsWith('icon.svg') ? {contentType:'image/svg+xml', body:svg} : {contentType:'text/html', body:login}));
    return instance;
  });
  t.after(() => service.close('test'));
  await page.route('**/api/web-capture/*', async route => {
    const request = route.request();
    const result = await service.action('test', request.url().split('/').pop(), request.postDataJSON());
    if (result.id) id = result.id;
    await route.fulfill({json:result});
  });
  const address = page.locator('#captureUrl');
  await address.fill('https://capture.example/');
  await address.press('Enter');
  const frame = page.locator('#captureFrame');
  await frame.waitFor({timeout:12000});
  await assert.rejects(service.action('other', 'frame', {id}), {status:410});
  async function point(selector, fraction = 0.5) {
    const target = await remote.locator(selector).boundingBox();
    const area = await frame.boundingBox(), size = remote.viewportSize();
    return [area.x + (target.x + target.width * fraction) * area.width/size.width,
      area.y + (target.y + target.height/2) * area.height/size.height];
  }
  await page.mouse.click(...await point('input'));
  await page.keyboard.insertText('test-pass');
  await page.keyboard.press('Enter');
  await remote.getByText('设置').waitFor();
  await page.setViewportSize({width:1200, height:720});
  const slider = 'input[type=range]';
  assert.equal(await remote.inputValue(slider), '50');
  await page.mouse.move(...await point(slider));
  await page.mouse.down();
  await page.mouse.move(...await point(slider, 0.85), {steps:8});
  // Check the thumb while held so a click at the release position cannot pass.
  await remote.waitForFunction(() => document.querySelector('input').valueAsNumber > 75);
  await page.mouse.up();
  await remote.waitForFunction(() => Number(document.querySelector('#amount').textContent) > 75);
  const amount = await remote.inputValue(slider);
  await page.mouse.click(...await point('button'));
  await remote.locator('dialog[open]').waitFor();
  await remote.waitForFunction(() => document.images[0].naturalWidth === 20);
  await page.click('#captureSave');
  await frame.waitFor({state:'hidden'});
  assert.ok(remote.isClosed());
  await assert.rejects(service.action('test', 'frame', {id}), {status:410});
  async function verify(content) {
    await content.getByText('额度调整').waitFor();
    assert.equal(await content.locator('#amount').textContent(), amount);
    const images = content.locator('img');
    await images.first().evaluate(el => el.decode());
    assert.equal(await images.count(), 2);
    assert.equal(await images.first().evaluate(el => el.naturalWidth), 20);
    const url = await images.first().getAttribute('src');
    assert.equal(url, await images.last().getAttribute('src'));
    assert.ok(url.startsWith(origin + '/api/web-captures/'));
    return url;
  }
  const url = await verify(page.frameLocator('#resultFrame'));
  await page.reload();
  assert.equal(await verify(page.frameLocator('#resultFrame')), url);
  const share = enabled => page.request.post('/api/share', {data:{doc:file.id, enabled}});
  const link = await (await share(true)).json();
  await guest.goto(link.url);
  assert.equal(await verify(guest.frameLocator('#view')), url);
  await guest.click('#sourceMode');
  assert.doesNotMatch(await guest.innerText('#source'), /test-pass|private-session|capture\.example|<script|onclick=|旧内容/);
  await share(false);
  assert.equal((await guest.request.get(url)).status(), 200);
  const dir = path.join(process.env.XUYE_DATA, 'web-captures');
  const batches = await readdir(dir);
  assert.equal(batches.length, 1);
  const folder = path.join(dir, batches[0]);
  assert.equal((await readdir(folder)).length, 1);
  await rm(folder, {recursive:true});
  assert.equal((await guest.request.get(url)).status(), 404);
});
