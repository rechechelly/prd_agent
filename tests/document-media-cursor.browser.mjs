import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { completionMedia, mockCompletionProvider, savedDocument } from "./completion-provider.mjs";

// Compare block order, media identities and table contents independently of editor wrappers.
async function blocks(page, html) {
  return page.evaluate(html => [...new DOMParser().parseFromString(html,"text/html").body.children].map(node => {
    if (node.localName === "img") return ["img", node.alt, node.src];
    if (node.localName === "video") return ["video", node.dataset.videoId];
    if (node.localName === "table") return ["table", ...[...node.rows].map(row => [...row.cells].map(c => c.textContent))];
    return [node.localName, node.textContent];
  }), html);
}

test("文档图文、视频和表格混排时按光标位置补全", { timeout:60000 }, async t => {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const { images, videos } = await completionMedia(page);
  const [i1, i2, i3] = images.map((src, i) => `<img src="${src}" alt="界面${i+1}">`);
  const [v1, v2] = videos.map(id => `<video controls data-video-id="${id}"></video>`);
  const table = value => `<table><tr><th>用量</th></tr><tr><td>${value}</td></tr></table>`;
  const cases = [
    { title:"文档开头的标题紧邻视频", left:"", right:v1+i1+"<p>相关链接</p>",
      before:"", after:"用量统计", add:"模型", boundary:"video", photos:[0], tag:"h2", block:"H2" },
    { title:"图片之后、视频之前的引用段落", left:i1+"<blockquote>", right:"</blockquote>"+v1+"<p>下方操作</p>",
      before:"注意", after:"应用范围。", add:"检查", photos:[0], block:"blockquote / paragraph" },
    { title:"视频之后、图片之前的列表项", left:v1+"<ul><li>", right:"</li></ul>"+i1+"<p>定价规则</p>",
      before:"先检查套餐", after:"", add:"有效期。", photos:[0], block:"bulletList / listItem / paragraph" },
    { title:"段首插入，前为视频，后为连续图片", left:v1, right:i1+i2+"<p>原始截图</p>",
      before:"", after:"先选模型。", add:"操作说明：", boundary:"image", photos:[0,1] },
    { title:"段中纠错，连续图片与连续视频之间", left:i1+i2, right:v1+v2+"<p>保留这段。</p>",
      before:"本次调用", after:"已成攻。", replace:"成攻", add:"成功", boundary:"video", photos:[1,0], cancel:true },
    { title:"空行续写，上下都是视频", left:"<p>接入步骤</p>"+v1, right:v2+"<p>完成后再提交。</p>",
      before:"", after:"", add:"请确认模型名称。", boundary:"video", photos:[] },
    { title:"段尾续写，连续视频后引用两个图表的数据", left:v1+v2, right:table(8)+i1+table(12)+i2+"<p>统计口径</p>",
      before:"本周用量", after:"", add:"较上周增加。", boundary:"table", photos:[0,1], tables:[8,12] },
    { title:"视频后的表格仅作参考，取消后重新采纳", left:i1, right:v1+table(42)+i2+"<p>订阅说明</p>",
      before:"模型", after:"计费", add:"按量", boundary:"video", photos:[0,1], references:[42], cancel:true },
    { title:"文档末尾，交错表格、视频和图片，重复图片只发送一次", left:table(5)+i1+v1+i2+table(9)+i1+i3,
      right:"", before:"验收结论", after:"", add:"满足上线条件。", photos:[2,0,1], references:[5,9] },
  ];
  const render = ({ left, before, after, right, tag = "p", replace = "" }, add) =>
    left+"<"+tag+">"+before+(add ? after.replace(replace,add) : after)+"</"+tag+">"+right;
  const docs = cases.map(sample => ({
    id:randomUUID(), type:"文档", title:sample.title, html:render(sample),
  }));
  const { complete } = await mockCompletionProvider(t, page, docs);
  const prose = page.getByRole("textbox", { name:"文档正文" });
  const preview = prose.locator(".completionAddition").first();

  for (const [index, sample] of cases.entries()) await t.test(sample.title, async () => {
    const { right, before, after, replace = "", add, boundary, photos, tables, references } = sample;
    const { id, html } = docs[index];
    if (index) await page.goto("/qa/" + id);
    const paragraph = before || after ? prose.getByText(before+after, { exact:true }) :
      prose.locator(":scope > p").filter({hasText:/^$/});
    await paragraph.waitFor();
    assert.equal(await paragraph.textContent(), before+after);
    // Click the actual text boundary. Moving a synthetic selection immediately
    // after focusing can race the editor's restoration of its previous caret.
    await paragraph.scrollIntoViewIfNeeded();
    const point = await paragraph.evaluate((el, offset) => {
      const range = document.createRange();
      range.setStart(el.textContent ? el.firstChild : el, offset);
      range.collapse(true);
      const box = range.getBoundingClientRect(), fallback = el.getBoundingClientRect();
      return box.height ? {x:box.left+1, y:box.top+box.height/2} : {x:fallback.left+1,y:fallback.top+fallback.height/2};
    }, before.length);
    await page.mouse.click(point.x,point.y);
    const propose = input => [{ target:input.cursor.target, old_text:replace, new_text:add }];
    const { input, tools, images:sent, trigger } = await complete(propose);
    assert.equal(trigger, "manual");
    assert.deepEqual(tools.map(tool => tool.function.name), ["edit_online_file"]);
    assert.equal(input.id, id);
    assert.equal(input.blockPath, sample.block ?? "paragraph");
    assert.equal(input.cursor.blockOffset, before.length);
    assert.equal(input.cursorAt, before ? (after ? "middle" : "end") : (after ? "start" : "empty"));
    assert.equal(input.boundary, boundary);
    assert.equal(input.atFileEnd, !right);
    assert.ok(input.before.endsWith(before));
    assert.equal(input.targets.find(t => t.key === input.cursor.target)?.text, after);
    assert.deepEqual(sent, photos.map(i => images[i]));
    assert.deepEqual((input.images || []).map(img => img.alt), photos.map(i => "界面"+(i+1)));
    assert.ok(videos.every(id => !JSON.stringify(input).includes(id)));
    if (tables) assert.deepEqual(input.tables.map(t => Number(t.cells.A2)), tables);
    if (references) assert.deepEqual(input.referenceTables.map(t => Number(t.cells.A2)), references);
    await preview.waitFor();
    if (sample.cancel) {
      await page.keyboard.press("Escape");
      await preview.waitFor({ state:"detached" });
      assert.equal(await savedDocument(page, id), html);
      await complete(propose);
      await preview.waitFor();
    }
    await page.keyboard.press("Tab");
    await preview.waitFor({ state:"detached" });
    assert.deepEqual(await blocks(page, await savedDocument(page,id)), await blocks(page,render(sample,add)));
    await page.reload();
    await prose.getByText(before+after.replace(replace,add), { exact:true }).waitFor();
    const ids = [...html.matchAll(/data-video-id="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(await prose.locator("video").evaluateAll(nodes => nodes.map(n => n.dataset.videoId)), ids);
  });
});
