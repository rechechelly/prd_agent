function decimalParts(value) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [integer, digits = ""] = mantissa.split(".");
  return { coefficient: BigInt(integer + digits), exponent: Number(exponent) - digits.length };
}

const scale = (parts, exponent) => parts.coefficient * 10n ** BigInt(parts.exponent - exponent);

// Advance in base ten, then verify each result survives storage as a spreadsheet number.
function numericSequence(start, step) {
  if (!Number.isFinite(start) || !Number.isFinite(step)) throw Error("数列的 start 和 step 需要有限数值");
  const first = decimalParts(start), stride = decimalParts(step);
  const exponent = Math.min(first.exponent, stride.exponent);
  const base = scale(first, exponent), increment = scale(stride, exponent);
  return index => {
    const exact = base + increment * BigInt(index);
    const value = Number(exact + "e" + exponent);
    if (Number.isFinite(value)) {
      const stored = decimalParts(value);
      const common = Math.min(stored.exponent, exponent);
      if (scale(stored, common) === exact * 10n ** BigInt(exponent - common)) return value;
    }
    throw Error("数列结果超出工作表可精确保存的数值范围");
  };
}

export function workbookSeries(series, box) {
  if (!series || typeof series !== "object" || Array.isArray(series)) throw Error("series 需要数列或循环序列");
  const axis = series.axis ?? (box.top === box.bottom ? "column" : "row");
  if (!["row", "column"].includes(axis)) throw Error("series.axis 需要 row 或 column");
  const length = axis === "row" ? box.bottom - box.top + 1 : box.right - box.left + 1;
  let valueAt;
  if (Object.hasOwn(series, "values")) {
    const { values } = series;
    if (Object.hasOwn(series, "start") || Object.hasOwn(series, "step") ||
        !Array.isArray(values) || values.length < 1 || values.length > 2000 ||
        !values.every(v => v === null || ["string", "boolean"].includes(typeof v) || Number.isFinite(v)))
      throw Error("循环只需提供 1–2000 个文本、数字、布尔值或空值");
    valueAt = index => values[index % values.length];
  } else valueAt = numericSequence(series.start, series.step);
  const values = Array.from({ length }, (_, i) => valueAt(i));
  return { axis, values };
}
