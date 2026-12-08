import { createWorkbook } from "../../../shared/workbook.mjs";
import { $, toast } from "../../shared";
import { mountSpreadsheet } from "./index";
import { readSpreadsheet, writeSpreadsheet } from "./io";

export function installSheetImport() {
  const kind = $("kind"), input = $("sheetImport"), name = $("name"), submit = $("submit");
  let imported, generation = 0;
  kind.addEventListener("change", () => {
    generation++;
    input.parentElement.hidden = kind.value !== "表格";
    input.value = "";
    input.setCustomValidity("");
    imported = undefined;
    submit.disabled = false;
  });
  input.onchange = async () => {
    const serial = ++generation, file = input.files[0];
    imported = undefined;
    input.setCustomValidity("");
    if (!file) { submit.disabled = false; return; }
    submit.disabled = true;
    try {
      const book = await readSpreadsheet(file);
      if (serial !== generation || !input.isConnected) return;
      imported = book;
      if (!name.value.trim()) name.value = file.name.replace(/\.[^.]+$/, "");
    } catch (error) {
      if (serial === generation && input.isConnected) {
        input.setCustomValidity(error.message);
        input.reportValidity();
      }
    } finally {
      if (serial === generation && input.isConnected) submit.disabled = false;
    }
  };
  return () => imported || createWorkbook();
}

export function spreadsheetPage({ changed, refresh, quote, completion }) {
  let entry, grid, displayed, editable;
  function close() {
    grid?.dispose();
    entry = grid = displayed = undefined;
  }
  async function download(format) {
    if (!grid) return;
    const name = entry.title, { sheetId } = grid.getSelection();
    try {
      const blob = await writeSpreadsheet(displayed, format, sheetId);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = name + "." + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) { toast(error.message); }
  }
  $("exportWorkbook").onclick = () => download("xlsx");
  $("exportWorksheet").onclick = () => download("csv");
  function render(file) {
    const proposal = file.externalReviews?.find(item => item.workbook && !item.resolved);
    const stale = !!proposal && JSON.stringify(proposal.workbookBase) !== JSON.stringify(file.workbook);
    const book = proposal && !stale ? proposal.workbook : file.workbook;
    if (file !== entry || editable !== !proposal) {
      close();
      entry = file;
      editable = !proposal;
      grid = mountSpreadsheet($("sheetMount"), book, {
        readOnly: !editable,
        completion: completion && {
          ...completion,
          request: (input, signal) => completion.request(file, input, signal),
        },
        onAskAgent: editable ? quote : undefined,
        onChange(next) {
          displayed = file.workbook = next;
          changed();
        },
      });
    } else if (displayed !== book) grid.update(book);
    displayed = book;
    $("sheetTitle").textContent = file.title;
    const bar = $("sheetReview");
    bar.hidden = !proposal;
    if (!proposal) return;
    bar.textContent = stale ? "工作簿已变更，请放弃旧建议后重新提问" : "工作簿修改预览";
    for (const keep of [true, false]) {
      const button = document.createElement("button");
      button.textContent = keep ? "采用 Keep" : "放弃 Undo";
      button.disabled = keep && stale;
      button.onclick = () => {
        if (keep) {
          if (JSON.stringify(file.workbook) !== JSON.stringify(proposal.workbookBase)) return render(file);
          file.workbook = proposal.workbook;
        }
        file.externalReviews.splice(file.externalReviews.indexOf(proposal), 1);
        changed();
        refresh();
      };
      bar.append(button);
    }
  }
  return { render, close, openSearch: mode => grid?.openSearch(mode), clearCompletion: () => grid?.clearCompletion() };
}
