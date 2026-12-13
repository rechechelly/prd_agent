import { ui } from "../../i18n.js";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { closeHistory } from "@tiptap/pm/history";
import { speechModels } from "../../workspace/speech-providers";
import { toast } from "../../shared";
import { startRecognition } from "./recognition";
import { transcriptionPanel } from "./panel";

const combined = (d, partial = d.partial) => d.text + (d.text && partial && !/\s$/.test(d.text) && /^[a-z\d]/i.test(partial) ? " " : "") + partial;
function microphoneError(error) {
  return { NotAllowedError:ui("麦克风权限未开启，请允许此网站使用麦克风后点击开始"), NotFoundError:ui("未找到麦克风，请连接麦克风后再试"),
    NotReadableError:ui("麦克风暂时不可用，请检查设备是否被占用") }[error?.name] || error?.message || ui("转录未能开始，请重试");
}
export function createTranscription() {
  const key = new PluginKey("transcriptionDraft"), drafts = new Map();
  let editor, current;
  function refresh() {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, true).setMeta("addToHistory", false));
  }
  function pause(d, error) {
    if (!d) return;
    d.text = combined(d); d.partial = "";
    d.controller?.abort(); d.controller = undefined; d.recording = undefined;
    d.state = "paused"; d.error = error || ""; d.panel.meter(0); d.panel.render();
  }
  async function start(d) {
    if (d.fileId !== current || d.state !== "paused") return;
    for (const other of drafts.values()) if (other !== d && other.controller) pause(other);
    const controller = d.controller = new AbortController();
    d.state = "starting"; d.error = ""; d.panel.render();
    const live = () => d.controller === controller && !controller.signal.aborted && drafts.get(d.fileId) === d;
    try {
      const { selection } = await speechModels(true);
      if (!live()) return;
      if (!selection) throw Error(ui("请先在「工作区设置 → 语音模型」中添加语音供应商"));
      const recording = await startRecognition({
        config: { ...selection, language:d.language }, signal:controller.signal,
        threshold: () => d.threshold, level: value => { if (live()) d.panel.meter(value); },
        partial: text => { if (live()) { d.partial = text; d.panel.render(); } },
        settled: text => { if (live()) { d.text = combined(d, text); d.partial = ""; d.panel.render(); } },
        failed: error => { if (live()) pause(d, microphoneError(error)); },
      });
      if (!live()) return;
      d.recording = recording; d.state = "recording"; d.panel.render();
    } catch (error) { if (live()) pause(d, microphoneError(error)); }
  }
  function release(d) {
    d.controller?.abort(); d.controller = undefined; d.recording = undefined;
    drafts.delete(d.fileId);
  }
  function remove(d) {
    release(d); refresh(); d.panel.dom.remove();
  }
  async function finish(d) {
    if (d.state === "finishing" || current !== d.fileId) return;
    try {
      if (d.recording) {
        d.state = "finishing"; d.panel.render();
        await d.recording.finish();
        if (drafts.get(d.fileId) !== d || current !== d.fileId || d.error || d.state !== "finishing") return;
      }
      const text = combined(d), pos = Math.min(d.pos, editor.state.doc.content.size);
      const nodes = text.trim() ? text.replace(/\r\n?/g, "\n").split("\n").map(line =>
        editor.schema.nodes.paragraph.create(null, line ? editor.schema.text(line) : null)) : [];
      const tr = closeHistory(editor.state.tr).setMeta(key, true);
      if (nodes.length) tr.insert(pos, nodes).scrollIntoView();
      else tr.setMeta("addToHistory", false);
      release(d);
      editor.view.dispatch(tr);
      d.panel.dom.remove();
    } catch (error) {
      if (drafts.get(d.fileId) === d && current === d.fileId) pause(d, microphoneError(error));
    }
  }
  function decorate(state) {
    const d = drafts.get(current);
    if (!d) return DecorationSet.empty;
    d.pos = Math.min(d.pos, state.doc.content.size);
    return DecorationSet.create(state.doc, [Decoration.widget(d.pos, () => d.slot, {
      key:d.id, side:-1, ignoreSelection:true, stopEvent:() => true,
    })]);
  }
  const plugin = new Plugin({ key,
    state: {
      init: (_, state) => decorate(state),
      apply(tr, previous, old, next) {
        const d = drafts.get(current);
        if (d && tr.docChanged) {
          // Whole-document agent edits still preserve an anchor outside the changed span.
          const start = old.doc.content.findDiffStart(next.doc.content), end = old.doc.content.findDiffEnd(next.doc.content);
          const mapped = start == null ? d.pos : d.pos <= start ? d.pos : end && d.pos >= end.a
            ? d.pos + end.b - end.a : tr.mapping.map(d.pos, 1);
          const point = next.doc.resolve(Math.min(next.doc.content.size, Math.max(0, mapped)));
          d.pos = point.depth ? point.before(1) : point.pos;
        }
        return (d && tr.docChanged) || tr.getMeta(key) ? decorate(next) : previous;
      },
    },
    props: { decorations: state => key.getState(state) },
  });
  function unloading(e) {
    if ([...drafts.values()].some(d => combined(d).trim() || d.controller)) { e.preventDefault(); e.returnValue = ""; }
  }
  return { plugin,
    attach(value) {
      editor = value;
      window.addEventListener("beforeunload", unloading);
      editor.on("destroy", () => {
        drafts.forEach(d => pause(d)); drafts.clear();
        window.removeEventListener("beforeunload", unloading);
      });
    },
    hasDraft: () => drafts.size > 0,
    pauseForNavigation() { pause(drafts.get(current)); },
    activate(file) {
      if (current === file?.id) return;
      pause(drafts.get(current)); current = file?.id; refresh();
      const d = drafts.get(current);
      if (d) { d.slot.append(d.panel.dom); d.panel.render(); }
    },
    review(reviewHost, visible) {
      const d = drafts.get(current);
      if (d) {
        const host = visible ? reviewHost : d.slot;
        if (d.panel.dom.parentNode !== host) host.append(d.panel.dom);
        d.panel.render();
      }
    },
    insert() {
      if (!current || !editor.isEditable) return;
      const prior = drafts.get(current);
      if (prior) { prior.panel.focus(); toast(ui("当前文档已有转录草稿，请先完成或丢弃")); return; }
      const point = editor.state.selection.$from;
      const d = { id:crypto.randomUUID(), fileId:current, pos:point.depth ? point.before(1) : point.pos,
        text:"", partial:"", language:"auto", threshold:.012, state:"paused", error:"" };
      d.slot = document.createElement("div"); d.slot.className = "transcriptionSlot"; d.slot.contentEditable = "false";
      d.panel = transcriptionPanel(d, { text:() => combined(d), start:() => start(d), pause:() => pause(d),
        finish:() => void finish(d), discard:() => remove(d) });
      d.slot.append(d.panel.dom); drafts.set(current, d); refresh();
      d.panel.focus(); void start(d);
    },
  };
}
