import { storedDocumentType } from "../../shared/workspace-files.mjs";

// History uses the original PRD label. The owner of a historical HTML delivery
// can itself be a document, so route by the resolved file, never its owner.
export function onlineToolType(type) {
  if (type === "图文 PRD") return "doc";
  if (type === "文件夹") return "folder";
  switch (storedDocumentType(type)) {
    case "文档": return "doc";
    case "交互 HTML": return "html";
    case "表格": return "table";
    case "画布": return "canvas";
    default: throw Error("不支持的在线文件类型。");
  }
}

export function onlineReader(type) {
  const suffix = onlineToolType(type);
  return suffix === "folder" ? "list_online_files" : "read_online_" + suffix;
}
