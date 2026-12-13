import { english } from "../i18n.js";
const numberFormat = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 14 });

export function cellStatistics(visit) {
  let count = 0, numbers = 0, sum = 0;
  visit((value, hasFormula = false) => {
    if (!hasFormula && (value == null || value === "")) return;
    count++;
    if (Number.isFinite(value)) {
      numbers++;
      sum += value;
    }
  });
  return { count, average: numbers ? sum / numbers : null, sum };
}

export function formatCellStatistics({ count, average, sum }) {
  const mean = average == null ? "—" : numberFormat.format(average);
  return (english ? `Avg ${mean}　Count ${count}　Sum ${numberFormat.format(sum)}` : `平均值 ${mean}　计数 ${count}　求和 ${numberFormat.format(sum)}`);
}
