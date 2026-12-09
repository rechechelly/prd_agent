import { createWorkbook } from "../../../shared/workbook.mjs";
import { $, toast } from "../../shared";
import { installToolbarPopover } from "../../editor/toolbar-popover";
import { mountSpreadsheet } from "./index";
import { readSpreadsheet, writeSpreadsheet } from "./io";
import { workbookPreview } from "../workbook-review";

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
  let entry, grid, displayed, editable, rendering = 0;
  const trigger = $("exportWorkbook"), menu = $("sheetDownloadMenu");
  installToolbarPopover(menu, trigger, () => menu.firstElementChild);
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && !displayed) return event.preventDefault();
    if (event.newState === "open")
      menu.querySelector('[value="csv"]').textContent = displayed.sheets.length > 1 ? "CSV 压缩包 (.zip)" : "CSV (.csv)";
  });
  function close() {
    rendering++;
    if (menu.matches(":popover-open")) menu.hidePopover();
    grid?.dispose();
    entry = grid = displayed = undefined;
  }
  menu.onclick = async event => {
    const option = event.target.closest("button");
    if (!option || !grid || trigger.disabled) return;
    menu.hidePopover();
    trigger.disabled = true;
    try {
      const { blob, filename } = await writeSpreadsheet(displayed, option.value, entry.title);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) {
      toast(error.message);
    } finally {
      trigger.disabled = false;
    }
  };
  async function render(file) {
    const proposal = file.externalReviews?.find(item => (item.workbook || item.workbookEdit) && !item.resolved);
    const base = file.workbook;
    const bar = $("sheetReview");
    let book = base, stale = false, failure;
    if (proposal?.workbookEdit) {
      // Remove the previous editable grid while verifying a newly arrived proposal.
      if (file !== entry || editable) close();
      const attempt = ++rendering;
      bar.hidden = false;
      bar.textContent = "正在核对工作簿版本…";
      try {
        book = await workbookPreview(base, proposal.workbookEdit);
        stale = !book;
      } catch (error) {
        stale = true;
        failure = error.message;
      }
      if (rendering !== attempt) return;
      if (base !== file.workbook) return render(file);
      book ||= base;
    } else {
      rendering++;
      if (proposal) {
        stale = JSON.stringify(proposal.workbookBase) !== JSON.stringify(base);
        if (!stale) book = proposal.workbook;
      }
    }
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
    bar.hidden = !proposal;
    if (!proposal) return;
    bar.textContent = failure || (stale ? "工作簿已变更，请放弃旧建议后重新提问" : "工作簿修改预览");
    for (const keep of [true, false]) {
      const button = document.createElement("button");
      button.textContent = keep ? "采用 Keep" : "放弃 Undo";
      button.disabled = keep && stale;
      button.onclick = () => {
        const index = file.externalReviews.indexOf(proposal);
        if (index < 0 || (keep && file.workbook !== base)) return render(file);
        if (keep) file.workbook = book;
        file.externalReviews.splice(index, 1);
        changed();
        refresh();
      };
      bar.append(button);
    }
  }
  return { render, close, openSearch: mode => grid?.openSearch(mode), clearCompletion: () => grid?.clearCompletion() };
}
