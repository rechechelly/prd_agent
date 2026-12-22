const paths = {
  play: "M8 5l11 7-11 7z",
  pause: "M7 5h3v14H7z M14 5h3v14h-3z",
  dedup: "M3 4h12v13H3z M8 7h12v13H8z M12 11l5 5 M17 11l-5 5",
  erase: "M4 13L15 2l7 7L11 20H8z M8 9l7 7 M10 20h12",
  indent: "M3 4h18 M11 9h10 M11 15h10 M3 20h18 M3 8l4 4-4 4",
  outdent: "M3 4h18 M11 9h10 M11 15h10 M3 20h18 M7 8l-4 4 4 4",
  wrap: "M3 4h18 M3 9h13a4 4 0 0 1 0 8h-5 M14 13l-4 4 4 4 M3 15h3",
  filter: "M3 4h18l-7 8v7l-4 2v-9z",
  freeze: "M3 3h18v18H3z M3 9h18 M9 3v18 M3 5l4 4 M5 3l4 4",
  branch: "M6 4v14 M6 14c0-5 12-2 12-9 M4 4a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M16 4a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M4 19a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  quote: "M4 6h6v7H6c0 2 1 3 3 4l-1 2c-3-1-5-4-5-7z M15 6h6v7h-4c0 2 1 3 3 4l-1 2c-3-1-5-4-5-7z",
  pencil: "M4 16l11-11 4 4L8 20l-5 1z M13 7l4 4",
  chat: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3H3V6a2 2 0 0 1 2-2z",
  share: "M12 15V3 M7 8l5-5 5 5 M5 12v8h14v-8",
  history: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z M12 7v5l3 2",
  panel: "M3 5h18v14H3z M15 5v14",
  clip: "M8 13l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9a4 4 0 0 1 6 6l-8 8",
  up: "M12 19V5 M6 11l6-6 6 6",
  arrowRight: "M4 12h16 M13 5l7 7-7 7",
  globe: "M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0 M3 12h18 M12 3c5 5 5 13 0 18-5-5-5-13 0-18",
  reload: "M21 4v6h-6 M21 10a9 9 0 1 0 0 4",
  camera: "M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0a4 4 0 1 1 8 0",
  down: "M7 10l5 5 5-5",
  copy: "M8 3h12v14H8z M5 7H3v14h12v-2",
  brand: "M4 6l8-3 8 3v12l-8 3-8-3z M4 6l8 3 8-3 M12 9v12 M8 4.5l8 3",
  doc: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  board: "M3 3h8v7H3z M14 5h7v12h-7z M5 13h6v8H5z",
  folder: "M2 7h7l2 2h10v11H2z",
  folderPlus: "M2 6h7l2 2h10v12H2z M11 11v6 M8 14h6",
  plus: "M12 4v16 M4 12h16",
  settings: "M3 7h18 M3 17h18 M8 4v6 M16 14v6",
  spark:
    "M13 2l2.2 6.8L22 11l-6.8 2.2L13 20l-2.2-6.8L4 11l6.8-2.2z M4 2v4 M2 4h4",
  bolt: "M13 2L5 13h6l-1 9 9-13h-7z",
  list: "M4 6h1m3 0h12 M4 12h1m3 0h12 M4 18h1m3 0h12",
  image: "M3 4h18v16H3z M4 17l5-5 4 4 3-3 4 5 M15 8h2",
  alignLeft: "M3 5h18 M3 10h11 M3 15h16 M3 20h9",
  alignCenter: "M3 5h18 M7 10h10 M4 15h16 M8 20h8",
  alignRight: "M3 5h18 M10 10h11 M5 15h16 M12 20h9",
  alignMixed: "M3 5h18 M3 10h11 M8 15h13 M6 20h12",
  alignTop: "M3 4h18 M12 20V8 M7 13l5-5 5 5",
  alignMiddle: "M12 2v6 M9 5l3 3 3-3 M3 12h18 M12 22v-6 M9 19l3-3 3 3",
  alignBottom: "M3 20h18 M12 4v12 M7 11l5 5 5-5",
  table: "M3 4h18v16H3z M3 10h18 M10 4v16",
  undo: "M8 4L3 9l5 5 M3 9h10a7 7 0 0 1 7 7",
  zoomOut: "M15.5 15.5L21 21 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M7 10h6",
  zoomIn: "M15.5 15.5L21 21 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M7 10h6 M10 7v6",
  rotateLeft: "M5 6h11a5 5 0 0 1 5 5 M9 2L5 6l4 4 M3 12h11v9H3z",
  download: "M12 3v12 M7 10l5 5 5-5 M3 16v4h18v-4",
  close: "M6 6l12 12 M18 6L6 18",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  replace: "M4 7h15m-4-4 4 4-4 4 M20 17H5m4-4-4 4 4 4",
  check: "M4 12l5 5L20 6",
  trash: "M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7",
  code: "M8 7l-5 5 5 5 M16 7l5 5-5 5",
};
export function fileGlyph(type) {
  return type === "表格" ? "table" : type === "画布" ? "board" : type === "交互 HTML" ? "code" : "doc";
}
export function icon(name) {
  return (
    '<i data-ico="' +
    name +
    '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    paths[name] +
    '"/></svg></i>'
  );
}
export function decorate(root = document) {
  root
    .querySelectorAll("i[data-ico]:empty")
    .forEach((el) => (el.outerHTML = icon(el.dataset.ico)));
}
