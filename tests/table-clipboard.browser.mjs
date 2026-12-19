import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("文档表格框选后切换到工作簿，原生复制粘贴保留行列和相对公式", async t => {
  const doc = { id:randomUUID(), title:"原始文档", type:"文档", html:
    "<p>订阅明细</p><table><tbody>" +
    "<tr><td>渠道</td><td>数量</td><td>单价</td><td>金额</td></tr>" +
    '<tr><td>广告</td><td>2</td><td>3</td><td data-formula="=B2*C2">6</td></tr>' +
    "<tr><td>搜索</td><td><strong>0023</strong></td><td></td><td>甲<br>乙</td></tr>" +
    '<tr><td>备注</td><td colspan="2">合并项</td><td>末格</td></tr></tbody></table>' };
  const book = {id:randomUUID(), title:"目标工作簿", type:"表格",
    workbook:{sheets:[{id:"s",name:"数据",cells:{D5:{value:"旧值"}, F5:{value:"保留"}}}]}};
  const page = await savedWorkspace(t, await launchBrowser(t), [doc,book]);
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  const cells = page.locator('#editor [contenteditable="true"] td');
  const open = file => page.locator("#tree").getByText(file.title, {exact:true}).click();
  const grid = page.getByRole("grid", {name:"工作表网格"});
  const at = address => grid.locator('[data-cell="' + address + '"]');
  const formula = page.getByRole("textbox", {name:"公式编辑栏"});
  const copy = () => page.keyboard.press("ControlOrMeta+c");
  const pasteAt = async (address, firstValue) => {
    await at(address).click();
    await page.keyboard.press("ControlOrMeta+v");
    await at(address).filter({hasText:firstValue}).waitFor();
  };

  // Use native shortcuts: dispatching paste on the grid masks stale browser selections.
  const from = await cells.nth(11).boundingBox(), to = await cells.nth(5).boundingBox();
  await page.mouse.move(from.x+24, from.y+14);
  await page.mouse.down();
  await page.mouse.move(to.x+24, to.y+14, {steps:12});
  await page.mouse.up();
  assert.equal(await page.locator("#editor .selectedCell").count(), 6);
  await copy();
  const plain = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(plain.replaceAll("\r\n","\n"), '2\t3\t6\n0023\t\t"甲\n乙"');
  await open(book);
  await pasteAt("C4","2");
  assert.deepEqual(await Promise.all(["C4","D4","E4","C5","D5","E5","F5"].map(a=>at(a).textContent())),
    ["2","3","6","0023","","甲\n乙","保留"]);
  await at("E4").click();
  assert.equal(await formula.inputValue(),"=C4*D4");
  await page.keyboard.press("ControlOrMeta+z");
  await at("D5").filter({hasText:"旧值"}).waitFor();
  assert.equal(await at("D5").textContent(),"旧值");
  assert.equal(await at("C4").textContent(),"");
  await pasteAt("C4","2");
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  await page.reload();
  await at("E4").click();
  assert.equal(await formula.inputValue(),"=C4*D4");

  await at("B7").click();
  await page.getByRole("combobox", {name:"粘贴",exact:true}).click();
  await page.getByRole("option", {name:"粘贴为数值"}).click();
  await at("D7").filter({hasText:"6"}).waitFor();
  await at("D7").click();
  assert.equal(await formula.inputValue(),"6");

  await page.evaluate(text => navigator.clipboard.writeText(text), plain);
  await pasteAt("B12","2");
  assert.deepEqual(await Promise.all(["B12","C12","D12","C13","D13"].map(a=>at(a).textContent())),
    ["2","3","6","","甲\n乙"]);

  await open(doc);
  await cells.nth(13).click();
  await cells.nth(14).click({modifiers:["Shift"]});
  await copy();
  await open(book);
  await pasteAt("B8","合并项");
  assert.deepEqual(await Promise.all(["B8","C8","D8"].map(a=>at(a).textContent())),["合并项","","末格"]);
  await open(doc);
  await cells.nth(8).click();
  await copy();
  await open(book);
  await pasteAt("B10","搜索");
  assert.equal(await at("B10").textContent(),"搜索");
});

test("Office 剪贴板与表格排版", async t => {
  const browser = await launchBrowser(t);
  const officeTable = '<table><tbody><tr><td align="left" style="text-align:left"><p style="text-align:left"><b>供应商</b></p></td>' +
    '<td align="left"><p>月份</p></td></tr><tr><td>甲</td><td>三月</td></tr></tbody></table>';
  function pasteOffice(target) {
    return target.evaluate((el, html) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", "供应商\t月份\n甲\t三月");
      el.dispatchEvent(new ClipboardEvent("paste", {clipboardData:data, bubbles:true, cancelable:true}));
    }, officeTable);
  }
  await t.test("Office 表格粘贴到文档后可调整对齐，颜色和对齐菜单紧邻按钮", async sub => {
    const page = await savedWorkspace(sub, browser, {id:randomUUID(), title:"粘贴排版", type:"文档",
      html:"<p>供应商清单</p>" + "<p>记录</p>".repeat(6) +
        "<table><tbody>" + "<tr><td></td><td></td></tr>".repeat(2) + "</tbody></table>"});
    const editor = page.locator('#editor [contenteditable="true"]').first();
    const cell = editor.locator("td").first();
    await cell.click();
    await pasteOffice(cell);
    assert.equal(await editor.locator("table").count(), 1);
    await editor.locator("p").first().click();
    await cell.click();
    await editor.locator("td").nth(1).click({modifiers:["Shift"]});
    assert.equal(await editor.locator(".selectedCell").count(), 2);
    const bar = page.getByRole("toolbar", {name:"单元格工具"});
    const align = bar.getByRole("button", {name:"单元格对齐方式"});
    async function openNear(trigger, panel) {
      await trigger.click();
      await panel.waitFor();
      const a = await trigger.boundingBox(), b = await panel.boundingBox();
      assert.ok(a.x < b.x + b.width && b.x < a.x + a.width, "菜单必须与按钮水平相交");
      assert.ok(Math.min(Math.abs(b.y - a.y - a.height), Math.abs(a.y - b.y - b.height)) <= 6);
    }
    for (const [label,value] of [["居中对齐","center"],["右对齐","right"]]) {
      await openNear(align, bar.getByRole("menu"));
      await bar.getByRole("menuitemradio", {name:label}).click();
      assert.deepEqual(await editor.locator("tr").first().locator("p").evaluateAll(nodes =>
        nodes.map(el => getComputedStyle(el).textAlign)), [value, value]);
      assert.equal(await cell.locator("strong").innerText(),"供应商");
    }
    await openNear(bar.getByRole("button", {name:"字体和背景颜色",exact:true}),bar.getByRole("dialog"));
    await bar.getByRole("button", {name:"字体颜色 · 红色",exact:true}).click();
    assert.equal(await bar.getByText(/^向[下右]填充$/).count(),0);
    await page.locator(".docFillHandle").waitFor();
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    await page.reload();
    assert.equal(await cell.locator("p").evaluate(el => getComputedStyle(el).textAlign),"right");
  });
  await t.test("Office 单元格粘贴到工作表后居中和右对齐，编辑与重开一致", async sub => {
    const page = await savedWorkspace(sub,browser,{id:randomUUID(),title:"工作表粘贴",type:"表格",
      workbook:{sheets:[{id:"s",name:"数据",cells:{}}]}});
    const grid = page.getByRole("grid", {name:"工作表网格"});
    await grid.focus();
    await pasteOffice(grid);
    const cell = grid.locator('[data-cell="A1"]');
    for (const [label,value] of [["居中","center"],["右对齐","right"]]) {
      await page.getByRole("toolbar",{name:"工作表工具"}).getByRole("button",{name:label,exact:true}).click();
      await page.waitForFunction(v => getComputedStyle(document.querySelector('[data-cell="A1"]')).textAlign === v,value);
    }
    await cell.dblclick();
    const input = grid.getByRole("textbox", {name:"编辑单元格"});
    assert.equal(await input.evaluate(el => getComputedStyle(el).textAlign),"right");
    await input.press("Escape");
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    await page.reload();
    await cell.waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-cell="A1"]')).textAlign === "right");
    assert.equal(await cell.innerText(),"供应商");
  });
});
