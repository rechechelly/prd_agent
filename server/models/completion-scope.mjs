import { cellAddress } from "../../shared/table-cells.mjs";
import { coordinate, translateFormula } from "../../shared/workbook-formulas.mjs";
import { workbookSeries } from "../../shared/workbook-series.mjs";
import { isCompletionRange } from "../../shared/table-completion-context.mjs";

function label({top,left,bottom,right}) {
  const start = cellAddress(top,left), end = cellAddress(bottom,right);
  return start === end ? start : start + ":" + end;
}

// The first writable row starts at the cursor. Later rows can start further left.
function writableBoxes(context, limit = context.writable) {
  const {row,column} = coordinate(context.cursor);
  const boxes = [];
  for (const area of context.selectedRanges ?? [context.writable]) {
    const top = Math.max(row,area.top,limit.top), bottom = Math.min(area.bottom,limit.bottom);
    const left = Math.max(area.left,limit.left), right = Math.min(area.right,limit.right);
    if (top > bottom || left > right) continue;
    if (top === row && left < column) {
      if (column <= right) boxes.push({top,bottom:top,left:column,right});
      if (top < bottom) boxes.push({top:top+1,bottom,left,right});
    } else boxes.push({top,bottom,left,right});
  }
  return boxes;
}

export function describeWritableRanges(context) {
  const boxes = writableBoxes(context);
  if (boxes.length === 1) context.writable = boxes[0];
  context.writableRanges = boxes.map(label);
}

export function inCompletionBounds(context, address) {
  const {row,column} = coordinate(address);
  return isCompletionRange(context,{top:row,bottom:row,left:column,right:column});
}

// Only recover a mixed preview when it actually includes the requested cell.
export function checkCompletionBounds(context, outside, includesCursor) {
  if (outside && !includesCursor)
    throw RangeError(`单元格或区域 ${outside} 超出本次可编辑范围（${context.writableRanges.join("、")}）`);
}

// Keep large fills compact. Rebase from the original anchor, including the series phase.
export function clipCompletionFill(context, fill, box) {
  const sequence = fill.series && workbookSeries(fill.series,box);
  return writableBoxes(context,box).map(part => {
    const rows = part.top - box.top, columns = part.left - box.left;
    const next = {...fill,range:label(part)};
    if (fill.formula) next.formula = translateFormula(fill.formula,rows,columns);
    if (sequence) {
      const {axis} = sequence, offset = axis === "row" ? rows : columns;
      const {values,step} = fill.series;
      const shift = values && offset % values.length;
      next.series = values ? {axis,values:values.slice(shift).concat(values.slice(0,shift))} :
        {axis,start:sequence.values[offset],step};
    }
    return next;
  });
}
