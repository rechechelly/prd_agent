// Keep the full error count even when a large fill repeats the same mistake.
const limit = 8;

export class FormulaErrors {
  count = 0;
  examples = [];

  add(table, address, formula, code) {
    this.count++;
    if (this.examples.length >= limit) return;
    const source = formula.length > 160 ? formula.slice(0, 159) + "…" : formula;
    this.examples.push(table + "!" + address + " " + code + " " + JSON.stringify(source));
  }

  merge(other) {
    this.count += other.count;
    this.examples.push(...other.examples.slice(0, limit - this.examples.length));
  }

  verify({ hint = "", creating = false } = {}) {
    if (!this.count) return;
    const truncated = this.count > limit ? "，仅展示前 " + limit + " 个" : "";
    const retry = creating ? "请修正公式后重新提交完整的创建请求。" : "请修正公式后沿用原版本重试整批操作。";
    throw Error("本批已回滚。共 " + this.count + " 个公式错误" + truncated + "：" +
      this.examples.join("、") + "。" + hint + retry);
  }
}
