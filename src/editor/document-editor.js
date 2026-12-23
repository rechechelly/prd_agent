import { ui } from "../i18n.js";
import { Editor, Extension, Mark } from "@tiptap/core";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { cellAround, CellSelection, selectedRect } from "@tiptap/pm/tables";
import StarterKit from "@tiptap/starter-kit";
import { CellAlignment } from "./cell-alignment";
import { DocumentCellFormulas } from "./document-cell-formulas";
import { DocumentCellStatistics } from "./document-cell-statistics";
import { TableRulers } from "./table-rulers";
import { cellRangeText } from "./table-csv";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { $ } from "../shared";
import { DocumentImage, insertDocumentImage, pasteDocumentImages } from "./document-image";
import { DocumentIndent, indentDocumentLine } from "./document-indent";
import { DocumentVideo, insertDocumentVideo, transferDocumentVideo } from "./document-video";
import { installBlockTools } from "./block-tools";
import { installDocumentOutline } from "./document-outline";
import { createTranscription } from "./transcription";
import { searchHighlights } from "./text-search";

function copyTableCells(view, event) {
  if (!event.clipboardData || !view.hasFocus()) return false;
  const { state } = view;
  const { selection } = state;
  const cursor = selection instanceof TextSelection && selection.empty && cellAround(selection.$head);
  if (!cursor && !(selection instanceof CellSelection)) return false;
  const rect = selectedRect(state);
  const cells = cursor ? new CellSelection(cursor) : selection;
  // Keep ProseMirror's slice metadata for document pastes and the source position for relative formulas.
  const { dom, text } = view.serializeForClipboard(cells.content());
  const table = dom.querySelector("table");
  if (!table) return false;
  table.dataset.xuyeRow = rect.top;
  table.dataset.xuyeCol = rect.left;
  event.clipboardData.setData("text/html", dom.innerHTML);
  event.clipboardData.setData("text/plain", cursor ? cellRangeText(rect) : text);
  event.preventDefault();
  return true;
}

function colorMark(name, property) {
  return Mark.create({
    name,
    addAttributes: () => ({ color: {} }),
    parseHTML: () => [{ style: property, getAttrs: color => ({ color }) }],
    renderHTML: ({ mark }) => ["span", { style: property + ": " + mark.attrs.color }, 0],
  });
}

export function createDocumentEditor({ completion, getFile, quoteSelection, onChange }) {
  const transcription = createTranscription();
  function addImage(file) {
    const owner = getFile();
    if (owner && file) void insertDocumentImage(editor, file, () => getFile() === owner);
  }
  const editor = new Editor({
    element: $("editor"),
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      colorMark("textColor", "color"),
      colorMark("backgroundColor", "background-color"),
      TaskList,
      TaskItem.configure({ nested: true }),
      DocumentIndent,
      CellAlignment,
      DocumentCellFormulas,
      DocumentCellStatistics,
      TableRulers,
      TableKit.configure({ table: { resizable: true } }),
      DocumentVideo,
      DocumentImage.configure({
        allowBase64: true,
        resize: {
          enabled: true,
          minWidth: 32,
          minHeight: 24,
          directions: ["bottom-right", "right", "bottom"],
          alwaysPreserveAspectRatio: false,
        },
      }),
      Markdown,
      Extension.create({ name: "fileSearch", addProseMirrorPlugins: () => [searchHighlights] }),
      Extension.create({ name: "transcription", addStorage: () => transcription,
        addProseMirrorPlugins: () => [transcription.plugin] }),
      Extension.create({ name: "inlineCompletion", addProseMirrorPlugins: () => [completion.plugin] }),
    ],
    editorProps: {
      attributes: { "aria-label": ui("文档正文") },
      handleDOMEvents: { copy: copyTableCells },
      clipboardTextSerializer(_, {state}) {
        if (state.selection instanceof CellSelection) return cellRangeText(selectedRect(state));
      },
      handleDrop: (view, event) => {
        const target = view.posAtCoords({ left: event.clientX, top: event.clientY });
        return !!target && transferDocumentVideo(editor, getFile, event.dataTransfer, target.pos);
      },
      handlePaste: (_, event, slice) => {
        const data = event.clipboardData;
        if (!data) return false;
        if (transferDocumentVideo(editor, getFile, data)) return true;
        const files = Array.from(data.files).filter(file => file.type.startsWith("image/"));
        if (data.getData("text/html") && slice.size) {
          const owner = getFile();
          return pasteDocumentImages(editor, slice, files, () => getFile() === owner);
        }
        if (!files.length) return false;
        addImage(files[0]);
        return true;
      },
      handleKeyDown: (view, e) => {
        if (e.key === "Tab" && (e.shiftKey || !completion.hasSuggestion) && indentDocumentLine(view, e))
          return true;
        if (
          !e.isComposing &&
          !e.altKey &&
          (e.ctrlKey || e.metaKey) &&
          e.key.toLowerCase() === "z"
        ) {
          e.preventDefault();
          return e.shiftKey ? editor.commands.redo() : editor.commands.undo();
        }
        const selection = view.state.selection;
        if (
          !e.isComposing &&
          ["Backspace", "Delete"].includes(e.key) &&
          selection instanceof NodeSelection &&
          ["image", "video"].includes(selection.node.type.name) &&
          !view.dom.querySelector(".marqueeSelected")
        ) {
          view.dispatch(
            closeHistory(view.state.tr).deleteSelection().scrollIntoView(),
          );
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => onChange(editor),
  });
  transcription.attach(editor);
  installBlockTools(editor, {
    chooseImage: () => $("file").click(),
    chooseVideo: () => insertDocumentVideo(editor, getFile),
    quoteSelection,
    getFile,
    transcribe: () => transcription.insert(),
  });
  installDocumentOutline(editor.view.dom);
  $("file").onchange = (e) => {
    addImage(e.target.files[0]);
    e.target.value = "";
  };
  return editor;
}
