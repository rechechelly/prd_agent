import { $, icon } from "../shared";
import "./file-toolbar.css";

const rails = { work: "workRail", sheetPage: "sheetRail", boardPage: "boardRail", result: "resultRail" };
const kinds = { work: "document", sheetPage: "sheet", boardPage: "canvas" };
const glyphs = { document: "doc", sheet: "table", canvas: "board", html: "code", folder: "folder" };

export function showCompletionControls(visible, online) {
  $("completionTools").hidden = !visible;
  $("completionModel").hidden = !online;
}

export function renderFileToolbar(page, file, { online, completion }) {
  const toolbar = $("fileToolbar");
  const rail = rails[page];
  toolbar.hidden = !rail || !file;
  if (toolbar.hidden) return;
  if (toolbar.parentElement.id !== rail) $(rail).append(toolbar);

  const kind = kinds[page] || (file.type === "交互 HTML" ? "html" : "folder");
  const title = $("fileBarTitle");
  if (toolbar.dataset.kind !== kind) {
    toolbar.dataset.kind = kind;
    title.previousElementSibling.outerHTML = icon(glyphs[kind]);
    $("htmlModes").hidden = kind !== "html";
    $("sheetTools").hidden = kind !== "sheet";
    $("canvasTools").hidden = kind !== "canvas";
    toolbar.querySelector(".fileTools").hidden = kind === "document" || kind === "folder";
  }
  if (title.textContent !== file.title) title.textContent = title.title = file.title;
  $("generationRuns").hidden = !online || (page !== "boardPage" && page !== "result");
  showCompletionControls(completion, online);
}
