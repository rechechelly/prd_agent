import assert from "node:assert/strict";
import test from "node:test";
import { FUNCTION_NAMES, functionSignature } from "xlcalc";
import { formulaDescriptions } from "../src/workspace/spreadsheet/formula-reference/descriptions.zh-CN.mjs";
import { formulaParameterName } from "../src/workspace/spreadsheet/formula-reference/parameters.zh-CN.mjs";
import { formulaExample } from "../src/workspace/spreadsheet/formula-reference/examples.mjs";

test("每个可选公式都有中文说明、完整的中文参数和对应的示例", () => {
  assert.deepEqual(Object.keys(formulaDescriptions).sort(), [...FUNCTION_NAMES].sort());
  for (const name of FUNCTION_NAMES) {
    assert.match(formulaDescriptions[name], /\p{Script=Han}/u, name);
    for (const arg of functionSignature(name).args) {
      const label = formulaParameterName(name, arg.name);
      assert.match(label, /\p{Script=Han}/u, name + "." + arg.name);
    }
    assert.ok(formulaExample(name)?.startsWith("=" + name + "("), name + " 缺少公式示例");
  }
});

test("中文签名保留重复参数编号，并区分同名参数的不同含义", () => {
  const labels = functionSignature("SUMIFS").args.map(arg => formulaParameterName("SUMIFS", arg.name));
  assert.deepEqual(labels, ["求和区域", "条件区域1", "条件1", "条件区域2", "条件2"]);
  assert.equal(formulaParameterName("ADDRESS", "a1"), "是否使用A1地址");
  assert.equal(formulaParameterName("BETA.DIST", "a"), "区间下限");
  assert.equal(formulaParameterName("T.TEST", "type"), "检验类型");
  assert.equal(formulaParameterName("PMT", "type"), "付款时点");
});
