import { ui } from "../i18n.js";
import { Editor, Extension, Mark } from "@tiptap/core";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { CellAlignment } from "./cell-alignment";
import { DocumentCellFormulas } from "./document-cell-formulas";
import { DocumentCellStatistics } from "./document-cell-statistics";
import { TableRulers } from "./table-rulers";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { $ } from "../shared";
import { DocumentImage, insertDocumentImage, pasteDocumentImages } from "./document-image";
import { DocumentVideo, insertDocumentVideo, transferDocumentVideo } from "./document-video";
import { installBlockTools } from "./block-tools";
import { installDocumentOutline } from "./document-outline";
import { createTranscription } from "./transcription";
import { searchHighlights } from "./text-search";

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
