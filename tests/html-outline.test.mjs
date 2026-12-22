import assert from "node:assert/strict";
import test from "node:test";
import { htmlOutline } from "../server/attachments/html-outline.mjs";

test("HTML reference groups visible labels and ignores scripts, hidden UI and form values", () => {
  const outline = htmlOutline(`<!doctype html><html><head><title>private</title></head><body>
    <nav><a href="https://private.example"><span>模型广场</span></a></nav>
    <h2>Token &amp; GPU</h2><p>余额   消费</p>
    <button onclick="private()"><span>充值</span></button><button aria-label="兑换"></button>
    <label>数量<input placeholder="输入张数" value="private"></label>
    <table><tr><th>型号</th><td>RTX 5090</td></tr></table>
    <style>private</style><script>private()</script><template>private</template>
    <div hidden>private</div><div aria-hidden="true"><button>private</button></div>
    <div style="color:blue; DISPLAY: none !important">private</div>
    <input type="hidden" aria-label="private"><textarea>private</textarea>
    <eusoft-chrome-extension-root-en><p>private</p></eusoft-chrome-extension-root-en>
    <p>https://private.example/token //private.example/path mailto:private@example.com</p>
  </body></html>`);
  assert.match(outline, /partial.+reference/i);
  assert.match(outline, /\[Headings\]\nToken & GPU/);
  assert.match(outline, /\[Navigation\]\n模型广场/);
  assert.match(outline, /\[Actions\]\n充值 \| 兑换/);
  assert.match(outline, /\[Fields\]\n数量 \| 输入张数/);
  assert.match(outline, /\[Columns\]\n型号/);
  assert.match(outline, /余额 消费/);
  assert.match(outline, /RTX 5090/);
  assert.doesNotMatch(outline, /private|https:|onclick/);
});

test("repeated card markup and long text leave room for controls at the end", () => {
  const cards = Array.from({ length: 1500 }, (_, i) =>
    `<div>机型 ${i} ${"算力".repeat(90)}<button>租用</button></div>`).join("");
  const outline = htmlOutline("<body>" + cards + "<button>确认</button></body>");
  assert.equal(outline.match(/租用/g)?.length, 1);
  assert.match(outline, /确认/);
  assert.ok(outline.length <= 5120);
});

test("empty, non-HTML and hidden content have no reference file", () => {
  for (const source of ["", "name,value\n01,2", "<script>test()</script>", "<body hidden>skip</body>"])
    assert.equal(htmlOutline(source), "");
});
