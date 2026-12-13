import { ui } from "../../i18n.js";
import { control } from "./toolbar";

export function sheetTabs(host, actions, readOnly) {
  let dragged;
  return (book, current) => {
    host.replaceChildren();
    const select = (id) => {
      actions.switch(id);
      for (const button of host.querySelectorAll('[role="tab"]'))
        button.setAttribute("aria-selected", String(button.dataset.sheet === id));
    };
    for (const sheet of book.sheets) {
      const group = document.createElement("div");
      group.className = "ss-tab-group";
      const tab = control(group, sheet.name, () => select(sheet.id));
      tab.dataset.sheet = sheet.id;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(sheet.id === current));
      host.append(group);
      if (readOnly) continue;
      tab.ondblclick = () => {
        const input = document.createElement("input");
        input.setAttribute("aria-label", ui("工作表名称"));
        input.value = sheet.name;
        tab.replaceWith(input);
        group.draggable = false;
        input.focus();
        input.select();
        let done = false;
        function finish(save) {
          if (done) return;
          done = true;
          group.draggable = true;
          input.replaceWith(tab);
          if (save && input.value.trim() !== sheet.name) actions.rename(sheet.id, input.value.trim());
        }
        input.onkeydown = (e) => {
          if (!e.isComposing && ["Enter", "Escape"].includes(e.key)) {
            e.preventDefault();
            finish(e.key === "Enter");
          }
        };
        input.onblur = () => finish(true);
      };
      const remove = control(
        group,
        ui("删除工作表「") + sheet.name + "」",
        () => {
          if (window.confirm(ui("删除工作表「") + sheet.name + "」？")) actions.remove(sheet.id);
        },
        "trash",
      );
      remove.className = "ss-tab-delete";
      remove.disabled = book.sheets.length === 1;
      group.draggable = true;
      group.ondragstart = (e) => {
        dragged = sheet.id;
        e.dataTransfer.setData("text/plain", sheet.id);
        e.dataTransfer.effectAllowed = "move";
      };
      group.ondragover = (e) => {
        if (!dragged || dragged === sheet.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      };
      group.ondrop = (e) => {
        if (!dragged || dragged === sheet.id) return;
        e.preventDefault();
        actions.reorder(dragged, sheet.id);
        dragged = null;
      };
      group.ondragend = () => {
        dragged = null;
      };
    }
  };
}
