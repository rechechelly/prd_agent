import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { closeHistory } from "@tiptap/pm/history";
import { speechModels } from "../../workspace/speech-providers";
import { toast } from "../../shared";
import { startRecognition } from "./recognition";
import { transcriptionPanel } from "./panel";

const combined = d => d.text + (d.text && d.partial && !/\s$/.test(d.text) && /^[a-z\d]/i.test(d.partial) ? " " : "") + d.partial;
function microphoneError(error) {
  return { NotAllowedError:"麦克风权限未开启，请允许此网站使用麦克风后点击开始", NotFoundError:"未找到麦克风，请连接麦克风后再试",
    NotReadableError:"麦克风暂时不可用，请检查设备是否被占用" }[error?.name] || error?.message || "转录未能开始，请重试";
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
  async function choices(d) {
    try {
      const { providers } = await speechModels();
      if (drafts.get(d.fileId) === d) d.panel.models(providers);
    } catch (error) { if (drafts.get(d.fileId) === d) { d.error = error.message; d.panel.render(); } }
  }
  async function start(d) {
    if (d.fileId !== current || d.state !== "paused") return;
    for (const other of drafts.values()) if (other !== d && other.controller) pause(other);
    const controller = d.controller = new AbortController();
    d.state = "starting"; d.error = ""; d.panel.render();
    const live = () => d.controller === controller && !controller.signal.aborted && drafts.get(d.fileId) === d;
    try {
      await choices(d);
      if (!live()) return;
      if (!d.choice) throw Error("请先在「模型设置」中添加语音供应商");
      const [providerId, model] = JSON.parse(d.choice);
      const recording = await startRecognition({
        config: { providerId, model, language:d.language }, signal:controller.signal,
        threshold: () => d.threshold, level: value => { if (live()) d.panel.meter(value); },
        partial: text => { if (live()) { d.partial = text; d.panel.render(); } },
        settled: () => { if (live()) { d.text = combined(d); d.partial = ""; d.panel.render(); } },
        failed: error => { if (live()) pause(d, microphoneError(error)); },
      });
      if (!live()) return;
      d.recording = recording; d.state = "recording"; d.panel.render();
    } catch (error) { if (live()) pause(d, microphoneError(error)); }
  }
  function remove(d) {
    pause(d); drafts.delete(d.fileId); d.panel.dom.remove(); refresh();
  }
  async function finish(d) {
    if (d.state === "finishing" || current !== d.fileId) return;
    if (d.recording) {
      d.state = "finishing"; d.panel.render();
      await d.recording.finish();
      if (drafts.get(d.fileId) !== d || current !== d.fileId || d.error || d.state !== "finishing") return;
    }
    const text = combined(d), pos = Math.min(d.pos, editor.state.doc.content.size);
    remove(d);
    if (!text.trim()) return;
    const nodes = text.replace(/\r\n?/g, "\n").split("\n").map(line =>
      editor.schema.nodes.paragraph.create(null, line ? editor.schema.text(line) : null));
    editor.view.dispatch(closeHistory(editor.state.tr).insert(pos, nodes).scrollIntoView());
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
  function providersChanged() { for (const d of drafts.values()) if (d.state === "paused") void choices(d); }
  function unloading(e) {
    if ([...drafts.values()].some(d => combined(d).trim() || d.controller)) { e.preventDefault(); e.returnValue = ""; }
  }
  return { plugin,
    attach(value) {
      editor = value;
      document.addEventListener("speech-providers-changed", providersChanged);
      window.addEventListener("beforeunload", unloading);
      editor.on("destroy", () => {
        drafts.forEach(d => pause(d)); drafts.clear();
        document.removeEventListener("speech-providers-changed", providersChanged);
        window.removeEventListener("beforeunload", unloading);
      });
    },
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
      if (prior) { prior.panel.focus(); toast("当前文档已有转录草稿，请先完成或丢弃"); return; }
      const point = editor.state.selection.$from;
      const d = { id:crypto.randomUUID(), fileId:current, pos:point.depth ? point.before(1) : point.pos,
        text:"", partial:"", language:"auto", threshold:.012, state:"paused", choice:"", error:"" };
      d.slot = document.createElement("div"); d.slot.className = "transcriptionSlot"; d.slot.contentEditable = "false";
      d.panel = transcriptionPanel(d, { text:() => combined(d), start:() => start(d), pause:() => pause(d),
        finish:() => void finish(d), discard:() => remove(d) });
      d.slot.append(d.panel.dom); drafts.set(current, d); refresh();
      d.panel.focus(); void start(d);
    },
  };
}
