import { ui } from "../../i18n.js";
import { icon } from "../../icons";
import "./transcription.css";

export function transcriptionPanel(draft, actions) {
  const dom = document.createElement("section");
  dom.className = "transcriptionDraft"; dom.contentEditable = "false";
  dom.setAttribute("aria-label", ui("语音转录草稿")); dom.dataset.transcriptionDraft = "";
  dom.innerHTML = `<div class="transcriptionHead"><strong>${ui("语音转录")}</strong><span role="status"></span></div>
    <div class="transcriptionControls">
    <select aria-label="${ui("转录语言")}">
    <option value="auto">${ui("自动")}</option><option value="zh">${ui("中文")}</option><option value="en">${ui("英语")}</option><option value="ja">${ui("日语")}</option></select>
    <button type="button" class="speechToggle" title="${ui("开始转录")}" aria-label="${ui("开始转录")}">${icon("play")}</button>
    <canvas width="160" height="28" aria-label="${ui("麦克风音量波形")}"></canvas>
    <label class="speechThreshold">${ui("噪音阈值")}<input type="range" min="1" max="60" value="12" aria-label="${ui("噪音阈值")}"><output>1.2%</output></label></div>
    <textarea aria-label="${ui("转录文本")}" rows="3" placeholder="${ui("识别的文字会显示在这里，暂停后可编辑…")}"></textarea>
    <div class="transcriptionFoot"><small>${ui("临时草稿 · 完成后写入正文")}</small><button type="button" class="speechDiscard">${ui("丢弃")}</button><button type="button" class="speechFinish primary">${ui("完成")}</button></div>`;
  const area = dom.querySelector("textarea"),
    language = dom.querySelector("select"), toggle = dom.querySelector(".speechToggle"),
    finish = dom.querySelector(".speechFinish"), status = dom.querySelector("[role=status]"),
    threshold = dom.querySelector("input"), canvas = dom.querySelector("canvas"), ctx = canvas.getContext("2d");
  const levels = Array(40).fill(0);
  function meter(value) {
    levels.push(value); levels.shift(); ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#7560c9"; ctx.lineWidth = 1.5; ctx.beginPath();
    levels.forEach((n, i) => { const x = i * 4, y = 14 + (i % 2 ? 1 : -1) * Math.min(12, n * 120);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
  }
  function resize() { area.style.height = "auto"; area.style.height = Math.max(84, area.scrollHeight) + "px"; }
  function render() {
    const recording = ["starting", "recording"].includes(draft.state), finishing = draft.state === "finishing";
    area.readOnly = recording || finishing;
    language.disabled = recording || finishing;
    const symbol = recording || finishing ? "pause" : "play";
    if (toggle.firstElementChild?.dataset.ico !== symbol) toggle.innerHTML = icon(symbol);
    toggle.title = finishing ? ui("正在完成转录") : recording ? ui("暂停转录") : ui("开始转录");
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-busy", String(draft.state === "starting" || finishing));
    toggle.disabled = finishing;
    finish.disabled = finishing;
    dom.dataset.state = draft.state;
    status.textContent = draft.error || ({starting:ui("正在连接麦克风…"),recording:ui("正在转录"),paused:ui("已暂停 · 可编辑"),finishing:ui("正在整理最后一句…")}[draft.state]);
    status.classList.toggle("speechError", !!draft.error);
    const text = actions.text();
    if (area.value !== text) area.value = text;
    resize();
  }
  language.onchange = () => { draft.language = language.value; };
  threshold.oninput = () => { draft.threshold = Number(threshold.value) / 1000;
    dom.querySelector("output").textContent = (draft.threshold * 100).toFixed(1) + "%"; };
  area.oninput = () => { draft.text = area.value; draft.partial = ""; resize(); };
  area.onkeydown = e => {
    if (e.key !== "Tab") return;
    e.preventDefault(); e.stopPropagation();
    if (area.readOnly) return;
    if (e.shiftKey) {
      const pos = area.selectionStart;
      if (area.value[pos - 1] === "\t") area.setRangeText("", pos - 1, pos, "end");
    } else area.setRangeText("\t", area.selectionStart, area.selectionEnd, "end");
    area.oninput();
  };
  for (const name of ["keydown", "keyup", "paste", "copy", "cut", "drop", "pointerdown", "mousedown"])
    dom.addEventListener(name, e => e.stopPropagation());
  toggle.onclick = () => ["starting", "recording"].includes(draft.state) ? actions.pause() : actions.start();
  finish.onclick = actions.finish;
  dom.querySelector(".speechDiscard").onclick = actions.discard;
  meter(0); render();
  return { dom, render, meter, focus() { dom.scrollIntoView({ block:"nearest" }); area.focus(); } };
}
