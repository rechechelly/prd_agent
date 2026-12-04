import SSF from "ssf";
import { formatCellValue } from "../../../shared/workbook-format.mjs";
export { numberFormat } from "../../../shared/workbook-format.mjs";

export const formatValue = (value, style, date1904) => formatCellValue(SSF.format, value, style, date1904);
