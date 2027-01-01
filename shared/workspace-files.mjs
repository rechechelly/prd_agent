export const onlineFileTypes = Object.freeze({
  document: "文档",
  spreadsheet: "表格",
  canvas: "画布",
  html: "交互 HTML",
  folder: "文件夹",
});
export const workspaceSaveBytes = 128 * 1024 * 1024;
export const isPrdShotName = name => typeof name === "string" && /^[-\w]{1,80}$/.test(name);
export const boardType = (type) => type === onlineFileTypes.canvas || type === "原型画布";
export function storedDocumentType(type) {
  if (type === onlineFileTypes.spreadsheet) return type;
  if (boardType(type)) return onlineFileTypes.canvas;
  if (type === onlineFileTypes.html || type === "HTML") return onlineFileTypes.html;
  if (type == null || type === "文档" || type === "需求文档" || type === "备忘录")
    return onlineFileTypes.document;
}
export function onlineFileTypeKey(type) {
  const stored = storedDocumentType(type) ?? type;
  return Object.keys(onlineFileTypes).find(key => onlineFileTypes[key] === stored) ?? type;
}
export function sameFileSlot(a, b) {
  return (a.parent || "") === (b.parent || "") && a.title === b.title &&
    (storedDocumentType(a.type) ?? a.type) === (storedDocumentType(b.type) ?? b.type);
}
export function receivedDeliveryRuns(file) {
  const runs = file?.workspaceChangeRuns ?? [];
  return file?.workspaceChangeRun && !runs.includes(file.workspaceChangeRun)
    ? [...runs, file.workspaceChangeRun] : runs;
}
export const generatedId = (doc, version, file) =>
  doc + "-" + version + "-" + file;

export function generatedFiles(owner, output) {
  const keys = [...new Set([...(output.fileOrder || []), "prd", "html"])];
  return keys
    .filter((key) => ["prd", "html"].includes(key) && output[key])
    .map((key) => {
      const origin = { doc: owner.id, version: output.version, file: key };
      const isPrd = key === "prd";
      const file = {
        id: generatedId(owner.id, output.version, key),
        type: isPrd ? "文档" : "交互 HTML",
        title: output.fileNames?.[key] || (isPrd ? "图文 PRD" : "交互 HTML"),
        html: output[key],
        parent: owner.id,
        ...output.fileLocations?.[key],
        origin,
      };
      if (isPrd)
        for (const field of ["chatSessions", "selectedChat", "messages"])
          if (output[field] !== undefined) file[field] = output[field];
      return file;
    });
}

// Versions are still used by historical public URLs and Pi conversations.
export function findDelivery(docs = [], id, version) {
  const owner = docs.find((d) => d.id === id);
  if (version === 0)
    return owner && !boardType(owner.type) && owner.type !== "交互 HTML" && owner.type !== onlineFileTypes.spreadsheet
      ? { prd: owner.html || "<p></p>", title: owner.title }
      : null;
  const previous = owner?.outputs?.find((o) => o.version === version);
  if (previous) return previous;
  const parts = docs.filter(
    (d) => d.origin?.doc === id && d.origin.version === version,
  );
  if (!parts.length) return null;
  const output = {
    title: owner?.title || parts[0].title,
    fileNames: {},
    version,
  };
  for (const file of parts) {
    output[file.origin.file] = file.html;
    output.fileNames[file.origin.file] = file.title;
  }
  return output;
}

const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
function folderContents(folder, files) {
  const seen = new Set([folder.id]),
    items = [];
  function visit(parent) {
    for (const file of files.filter((f) => f.parent === parent)) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      items.push(file);
      visit(file.id);
    }
  }
  visit(folder.id);
  return items;
}
export function folderListing(folder, files) {
  return (
    "<ul>" +
    folderContents(folder, files)
      .map((child) => "<li>" + escape(child.title) + "</li>")
      .join("") +
    "</ul>"
  );
}
