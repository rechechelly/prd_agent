import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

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
