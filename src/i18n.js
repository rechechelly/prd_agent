import translations from "./en.json" with { type: "json" };

const preference = "papersail.language";
function preferredLanguage() {
  try {
    const saved = localStorage.getItem(preference);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch { /* Private previews can disable storage. */ }
  return globalThis.navigator?.language?.startsWith("en") ? "en" : "zh-CN";
}
export const locale = preferredLanguage();
export const english = locale === "en";
export const ui = text => english && Object.hasOwn(translations, text) ? translations[text] : text;

// Run once on the empty application shell. Never walk document, chat or prototype content.
export function initLanguage(beforeChange) {
  document.documentElement.lang = locale;
  if (english) {
    const nodes = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      if (node.parentElement.matches("style,script")) continue;
      const key = node.data.trim();
      if (key && ui(key) !== key) node.data = node.data.replace(key, ui(key));
    }
    for (const attr of ["title", "aria-label", "placeholder", "alt"]) {
      for (const node of document.querySelectorAll("[" + attr + "]"))
        node.setAttribute(attr, ui(node.getAttribute(attr)));
    }
  }
  const button = document.getElementById("languageSwitch");
  button.textContent = english ? "简体中文" : "English";
  button.lang = english ? "zh-CN" : "en";
  button.onclick = async () => {
    if (beforeChange && !await beforeChange()) return;
    try {
      localStorage.setItem(preference, english ? "zh-CN" : "en");
      location.reload();
    } catch {
      alert(ui("请允许浏览器存储语言偏好"));
    }
  };
}

export function taskDuration(ms) {
  if (ms < 1000) return ui("耗时不足 1 秒");
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  const parts = [];
  if (hours) parts.push(hours + ui(" 小时"));
  if (minutes) parts.push(minutes + ui(" 分"));
  if (seconds % 60) parts.push(seconds % 60 + ui(" 秒"));
  return ui("耗时 ") + parts.join(" ");
}

export function progressLabel(label) {
  for (const prefix of ["正在执行 ", "模型请求失败，正在重试："]) {
    if (label?.startsWith(prefix)) return ui(prefix) + label.slice(prefix.length);
  }
  return ui(label);
}
