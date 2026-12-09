import { installToolbarPopover } from "../../editor/toolbar-popover";

// Keep the trigger visible while choosing, including inside a modal dialog.
export function optionPicker(parent, label, items, change, { command = false, initial } = {}) {
  const wrap = document.createElement("span"), trigger = document.createElement("button"),
    list = document.createElement("div"), options = new Map(items);
  wrap.className = "ss-choice";
  trigger.type = "button";
  trigger.className = "ss-choice-trigger";
  trigger.title = trigger.ariaLabel = label;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  list.className = "ss-options";
  list.id = "choices-" + crypto.randomUUID();
  list.setAttribute("role", "listbox");
  list.ariaLabel = label;
  trigger.setAttribute("aria-controls", list.id);
  wrap.append(trigger, list);
  parent.append(wrap);
  let value;
  function add(key, text) {
    const item = document.createElement("button");
    item.type = "button";
    item.tabIndex = -1;
    item.setAttribute("role", "option");
    item.value = key;
    item.textContent = text;
    item.onclick = () => {
      list.hidePopover();
      trigger.focus({ preventScroll: true });
      if (!command) setValue(key);
      change(key);
    };
    list.append(item);
  }
  function setValue(next) {
    if (next === value) return;
    value = next;
    if (!options.has(next) && !command) {
      options.set(next, next);
      add(next, next);
    }
    trigger.textContent = command ? label : options.get(next);
    for (const item of list.children)
      item.setAttribute("aria-selected", String(!command && item.value === next));
  }
  for (const [key, text] of options) add(key, text);
  setValue(options.has(initial) ? initial : options.keys().next().value);
  installToolbarPopover(list, trigger, () => list.querySelector('[aria-selected="true"]') || list.firstChild);
  trigger.onkeydown = e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      trigger.click();
    }
  };
  let prefix = "", typedAt = 0;
  list.onkeydown = e => {
    const buttons = [...list.children], at = buttons.indexOf(document.activeElement);
    let next;
    switch (e.key) {
      case "ArrowDown": next = (at + 1) % buttons.length; break;
      case "ArrowUp": next = (at - 1 + buttons.length) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      case "Escape":
      case "Tab":
        list.hidePopover();
        trigger.focus({ preventScroll: true });
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); }
        return;
      default:
        if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        prefix = (e.timeStamp - typedAt < 700 ? prefix : "") + e.key.toLowerCase();
        typedAt = e.timeStamp;
        next = buttons.findIndex(item => item.textContent.toLowerCase().startsWith(prefix));
        if (next < 0) return;

    }
    e.preventDefault();
    buttons[next].focus();
  };
  return { trigger, get value() { return value; }, set value(next) { setValue(next); } };
}
