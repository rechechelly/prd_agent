import { ui } from "../../i18n.js";
import { createWorkbook } from "../../../shared/workbook.mjs";
import { $, toast } from "../../shared";
import { installToolbarPopover } from "../../editor/toolbar-popover";
import { mountSpreadsheet } from "./index";
import { readSpreadsheet, writeSpreadsheet } from "./io";
import { workbookPreview, acceptedWorkbookEdits } from "../workbook-review";
import { reviewCard } from "../review-card";
import { workbookReviewParts } from "../../../shared/workbook-review-parts.mjs";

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

export function spreadsheetPage({ changed, refresh, quote, completion, currentReview, reviewCreation, reviewDirectoryChange }) {
  let entry, grid, displayed, editable, shownProposal, original = false, rendering = 0;
  let cached, localDecision;
  const trigger = $("exportWorkbook"), menu = $("sheetDownloadMenu");
  installToolbarPopover(menu, trigger, () => menu.firstElementChild);
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && !displayed) return event.preventDefault();
    if (event.newState === "open")
      menu.querySelector('[value="csv"]').textContent = displayed.sheets.length > 1 ? ui("CSV 压缩包 (.zip)") : "CSV (.csv)";
  });
  function close() {
    rendering++;
    if (menu.matches(":popover-open")) menu.hidePopover();
    grid?.dispose();
    entry = grid = displayed = shownProposal = cached = localDecision = undefined;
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
    const proposal = currentReview(file);
    const base = file.workbook;
    if (proposal !== shownProposal) original = false;
    const showBase = original;
    let book = base, stale = false, failure;
    if (proposal?.workbookEdit) {
      // Remove the previous editable grid while verifying a newly arrived proposal.
      if (file !== entry || editable) close();
      const attempt = ++rendering;
      reviewCard({label: ui("正在核对工作簿版本…")});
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
    const choices = proposal?.reviewParts || {};
    let plan, preview = showBase ? base : book;
    if (proposal && !stale) {
      plan = cached?.book === book && cached?.base === base ? cached.plan : workbookReviewParts(base,book,proposal.workbookEdit);
      preview = plan.materialize(choices, !showBase);
    }
    function delta() {
      if (!plan) return;
      return (sheet,row,col) => {
        const mark = plan.delta(showBase, sheet, row, col);
        return mark && !choices[mark.part] ? mark : undefined;
      };
    }
    if (file !== entry || editable !== !proposal || proposal !== shownProposal) {
      close();
      entry = file;
      editable = !proposal;
      shownProposal = proposal;
      grid = mountSpreadsheet($("sheetMount"), preview, {
        reviewDelta: delta(),
        decidePart: proposal && !file.pendingCreate ? (part, keep) => localDecision?.(part,keep) : undefined,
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
    } else if (displayed !== preview || cached?.choices !== proposal?.reviewParts) grid.update(preview, delta());
    cached = {base, book, plan, choices: proposal?.reviewParts};
    displayed = preview;
    if (!proposal) return reviewDirectoryChange(file);
    localDecision = (part, keep) => {
      if (!plan || shownProposal !== proposal || file.workbook !== base || choices[part]) return;
      const updated = {...choices,[part]: keep ? "keep" : "undo"};
      if (Object.keys(updated).length === plan.count()) return decide(keep, updated);
      proposal.reviewParts = updated;
      changed();
      render(file);
    };
    function decide(keep, selected = choices) {
      const index = file.externalReviews.indexOf(proposal);
      if (file !== entry || index < 0) return;
      if (keep && file.workbook !== base) return render(file);
      if (file.pendingCreate && !reviewCreation(file, keep)) return;
      if (plan && file.workbook === base) {
        const result = plan.materialize(selected, keep);
        if (proposal.workbookEdit && result !== base && result !== book)
          acceptedWorkbookEdits.set(result, {base,edit:proposal.workbookEdit,parts:{choices:selected,keep}});
        file.workbook = result;
      }
      file.externalReviews.splice(index, 1);
      changed();
      refresh();
    }
    reviewCard({
      label: failure || (stale ? ui("工作簿已变更，请放弃旧建议后重新提问") : file.title + ui(" · 待审阅")),
      compareLabel: showBase ? ui("查看修改后") : ui("查看修改前"),
      compare: !file.pendingCreate && !stale && (() => { original = !original; render(file); }),
      keep: !stale && (() => decide(true)), undo: () => decide(false),
    });
  }
  return { render, close, openSearch: mode => grid?.openSearch(mode), clearCompletion: () => grid?.clearCompletion() };
}
