import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { completionMedia, mockCompletionProvider, savedDocument } from "./completion-provider.mjs";

function table(cells) {
  const row = (start, tag) => "<tr>" + cells.slice(start, start+3).map(text => `<${tag}>${text}</${tag}>`).join("") + "</tr>";
  return "<table>" + row(0,"th") + row(3,"td") + row(6,"td") + "</table>";
}

test("文档表格双 Tab 在连续表格和图片、视频间准确定位，采纳后仅保存目标格", { timeout:60000 }, async t => {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const { images, videos } = await completionMedia(page);
  const labels = ["接口调用", "活跃用户", "新增订阅"];
  const expected = labels.map(label => ["", "上月", "本月", label, "", "25", "两月", "合计", ""]);
  // Exercise replacements as well as blank-cell insertions at the same coordinates.
  expected[2][0] = "指表";
  expected[2][4] = "999";
  expected[2][8] = "0";
  const file = { id:randomUUID(), type:"文档", title:"渠道统计",
    html:`<img src="${images[0]}" alt="上期">` + table(expected[0]) + table(expected[1]) +
      `<video controls data-video-id="${videos[0]}"></video><img src="${images[1]}" alt="本期">` + table(expected[2]) };
  const { complete } = await mockCompletionProvider(t, page, [file]);
  const editor = page.getByRole("textbox", { name:"文档正文" });
  const tables = editor.locator("table");
  const additions = editor.locator(".completionAddition");
  await tables.nth(2).waitFor();
  async function snapshot() {
    return page.evaluate(html => {
      const body = new DOMParser().parseFromString(html, "text/html").body;
      return {
        media:[...body.querySelectorAll("img,video")].map(node => node.dataset.videoId ?? [node.alt,node.src]),
        tables:[...body.querySelectorAll("table")].map(node => [...node.querySelectorAll("th,td")].map(cell => cell.textContent)),
        formulas:[...body.querySelectorAll("[data-formula]")].map(node => node.dataset.formula),
      };
    }, await savedDocument(page, file.id));
  }
  const original = await snapshot();
  assert.deepEqual(original.media, [["上期",images[0]],videos[0],["本期",images[1]]]);
  const formula = "=B2+C2";
  for (const [i,label] of labels.entries()) {
    const id = "T" + (i+1);
    const grid = tables.nth(i);
    const put = (...cells) => ({ operations:[{ op:"set_cells", table:id, cells }] });
    for (const [index, cursor, ranges, content] of [
      [0, "A1", ["A1:C3"], { value:"指标" }],
      [4, "B2", ["B2:C2","A3:C3"], { value:10+i }],
      [8, "C3", ["C3"], { formula }],
    ]) {
      await t.test(id + "!" + cursor, async () => {
        const cell = grid.locator("th,td").nth(index);
        await cell.click();
        const target = { cell:cursor, ...content };
        if (i === 0 && cursor === "A1") {
          await complete(put(target));
          await cell.locator(".completionAddition").waitFor();
          await page.keyboard.press("Escape");
          await additions.waitFor({ state:"detached" });
          assert.deepEqual(await snapshot(), original);
        }
        if (i === 1 && cursor === "B2") {
          await complete(put({ cell:"A2", value:"禁止回写" }), 502);
          await complete({ operations:[{ op:"set_cells", table:"T3", cells:[target] }] }, 502);
          assert.equal(await additions.count(), 0);
        }
        const edits = cursor === "C3" ? [{ cell:"B3", value:999 }, target, { cell:"D3", value:999 }] : [target];
        const { input, tools, images:sent, trigger, result } = await complete(put(...edits));
        assert.equal(trigger, "manual");
        assert.equal(input.id, file.id);
        assert.deepEqual(sent, []);
        assert.deepEqual(tools.map(tool => tool.function.name), ["edit_online_doc"]);
        assert.equal(input.cellContext.table, id);
        assert.equal(input.cellContext.cursor, cursor);
        assert.deepEqual(input.cellContext.writableRanges, ranges);
        assert.equal(input.cellContext.cells.A2.value, label);
        const context = JSON.stringify(input);
        assert.deepEqual(labels.filter(name => context.includes(name)), [label]);
        assert.ok(!context.includes(videos[0]));
        assert.deepEqual(result.cellEdits, [{ target:cursor, old_text:expected[i][index], ...content }]);
        await cell.locator(".completionAddition").waitFor();
        assert.equal(await additions.count(), 1);
        await page.keyboard.press("Tab");
        await additions.waitFor({ state:"detached" });
        expected[i][index] = String(content.value ?? (35+i));
        assert.equal(await cell.textContent(), expected[i][index]);
        if (content.formula) assert.equal(await cell.getAttribute("data-formula"), formula);
        const saved = await snapshot();
        assert.deepEqual(saved.tables, expected);
        assert.deepEqual(saved.media, original.media);
        assert.deepEqual(saved.formulas, Array(i + Number(cursor === "C3")).fill(formula));
      });
    }
  }
  await page.reload();
  await tables.nth(2).waitFor();
  assert.deepEqual(await tables.locator("td[data-formula]").allTextContents(), ["35","36","37"]);
});

test("空表可按引言补全，双 Tab 换一版不采纳前一版，同值公式仍可保存", async t => {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const intro = "填写产品、用量、费用三个表头。";
  const file = {id:randomUUID(), type:"文档", title:"模型用量",
    html:table(["旁表数据","", "", "", "", "", "", "", ""]) +
      "<p>" + intro + "</p>" + table(Array(9).fill("")) + "<p>下个章节</p>"};
  const { complete } = await mockCompletionProvider(t,page,[file]);
  const grid = page.getByRole("textbox",{name:"文档正文"}).locator("table").nth(1);
  const at = i => grid.locator("th,td").nth(i);
  const set = cells => ({operations:[{op:"set_cells",table:"T2",cells}]});
  const preview = grid.locator(".completionAddition");
  for (const [i,cell] of [[0,"A1"],[4,"B2"],[8,"C3"]]) {
    await at(i).click();
    const { input } = await complete(set([{cell,value:"草案"}]));
    assert.equal(input.title,file.title);
    assert.equal(input.cellContext.cursor,cell);
    assert.equal(input.cellContext.table,"T2");
    assert.equal(input.cellContext.leadIn,intro);
    assert.deepEqual(input.cellContext.cells,{});
    assert.doesNotMatch(JSON.stringify(input),/旁表数据|下个章节/);
    await at(i).locator(".completionAddition").waitFor();
    await page.keyboard.press("Escape");
    await preview.first().waitFor({state:"detached"});
  }
  await at(0).click();
  const headers = ["产品","用量","费用"];
  await complete(set(headers.map((value,i)=>({cell:"ABC"[i]+"1",value}))));
  await at(0).locator(".completionAddition").waitFor();
  assert.ok(!(await savedDocument(page,file.id)).includes("<p>产品</p>"));
  await page.keyboard.press("Tab");
  await preview.first().waitFor({state:"detached"});
  assert.deepEqual(await grid.locator("th").allTextContents(),headers);
  await at(4).click();
  await complete(set([{cell:"B2",value:3},{cell:"C2",value:15}]));
  await preview.first().waitFor();
  await page.keyboard.press("Tab");
  await preview.first().waitFor({state:"detached"});
  await at(5).click();
  await complete(set([{cell:"C2",formula:"=B2*7"}]));
  await preview.waitFor();
  const { input } = await complete(set([{cell:"C2",formula:"=B2*5"}]));
  assert.match(input.previousSuggestion,/B2\*7/);
  await preview.filter({hasText:"=B2*5"}).waitFor();
  assert.equal(await at(5).getAttribute("data-formula"),null);
  assert.doesNotMatch(await savedDocument(page,file.id),/data-formula/);
  await page.keyboard.press("Tab");
  await preview.first().waitFor({state:"detached"});
  assert.match(await savedDocument(page,file.id),/data-formula="=B2\*5"/);
  await page.reload();
  assert.equal(await at(5).textContent(),"15");
  assert.equal(await at(5).getAttribute("data-formula"),"=B2*5");
});

test("文档表格补全提示新公式错误的表号和位置，插入行后使用预览坐标", async t => {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const file = {id:randomUUID(),type:"文档",title:"费用",
    html:table(Array(9).fill("")) + table(["项目","次数","金额","甲","0","","乙","0",""])};
  const { complete } = await mockCompletionProvider(t,page,[file]);
  const grid = page.getByRole("textbox",{name:"文档正文"}).locator("table").nth(1);
  const status = page.locator("#completionToggle");
  const set = cells => ({op:"set_cells",table:"T2",cells});
  await grid.locator("td").nth(2).click();
  await complete({operations:[set([{cell:"C2",formula:'="#DIV/0!"'}])]});
  await grid.locator(".completionAddition").waitFor();
  assert.doesNotMatch(await status.textContent(),/⚠/);
  await complete({operations:[
    set([{cell:"C3",formula:"=1/B3"}]),
    {op:"insert_rows",table:"T2",cell:"C2",side:"after"}
  ]});
  await status.filter({hasText:"T2!C4 #DIV/0!"}).waitFor();
  assert.match(await status.textContent(),/Tab/);
  await page.keyboard.press("Escape");
  await page.locator(".completionAddition").first().waitFor({state:"detached"});
  assert.doesNotMatch(await status.textContent(),/⚠/);
  assert.doesNotMatch(await savedDocument(page,file.id),/data-formula/);
});

test("单元格中间补全携带光标两侧的原文，采纳保留左右两端", async t => {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const file = {id:randomUUID(),type:"文档",title:"退款时效",
    html:"<p>企业版退款在 3 天内完成。</p>"+table(["版本","时效","说明","企业版","需在天内完成","","","",""])};
  const { complete } = await mockCompletionProvider(t,page,[file]);
  const cell = page.getByRole("textbox",{name:"文档正文"}).locator("td").nth(1);
  await cell.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const {input} = await complete({operations:[{op:"set_cells",table:"T1",cells:[{cell:"B2",value:"需在3天内完成"}]}]});
  assert.equal(input.cellContext.cursor,"B2");
  assert.deepEqual(input.cellContext.caret,{left:"需在",right:"天内完成"});
  assert.equal(input.cellContext.leadIn,"企业版退款在 3 天内完成。");
  await cell.locator(".completionAddition").waitFor();
  await page.keyboard.press("Tab");
  await cell.locator(".completionAddition").waitFor({state:"detached"});
  assert.equal(await cell.textContent(),"需在3天内完成");
  assert.match(await savedDocument(page,file.id),/需在3天内完成/);
});
