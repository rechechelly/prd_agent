// One-based spreadsheet coordinates keep references stable even in a sparse preview.
export function cellAddress(row, column) {
  let letters = "";
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  return letters + row;
}

export const tableCellLimit = 1800;
export const tableTextLimit = 18000;
export const tableCellTextLimit = 1000;

export const completionTableLimit = 3;
