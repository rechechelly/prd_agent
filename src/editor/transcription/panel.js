import { openSpeechSettings } from "../../workspace/speech-providers";
import "./transcription.css";

export function transcriptionPanel(draft, actions) {
  const dom = document.createElement("section");
  dom.className = "transcriptionDraft"; dom.contentEditable = "false";
  dom.setAttribute("aria-label", "语音转录草稿"); dom.dataset.transcriptionDraft = "";
  dom.innerHTML = `<div class="transcriptionHead"><strong>语音转录</strong><span role="status"></span>
    <button type="button" class="speechSettingsLink">模型设置</button></div>
    <div class="transcriptionControls">
    <select aria-label="语音模型"></select><select aria-label="转录语言">
    <option value="auto">自动</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option></select>
    <button type="button" class="speechToggle">开始</button>
    <canvas width="160" height="28" aria-label="麦克风音量波形"></canvas>
    <label class="speechThreshold">噪音阈值<input type="range" min="1" max="60" value="12" aria-label="噪音阈值"><output>1.2%</output></label></div>
    <textarea aria-label="转录文本" rows="3" placeholder="识别的文字会显示在这里，暂停后可编辑…"></textarea>
    <div class="transcriptionFoot"><small>临时草稿 · 完成后写入正文</small><button type="button" class="speechDiscard">丢弃</button><button type="button" class="speechFinish primary">完成</button></div>`;
  const area = dom.querySelector("textarea"), models = dom.querySelector('[aria-label="语音模型"]'),
    language = dom.querySelector('[aria-label="转录语言"]'), toggle = dom.querySelector(".speechToggle"),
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
    models.disabled = language.disabled = recording || finishing;
    toggle.textContent = recording ? "暂停" : "开始"; toggle.disabled = finishing;
    finish.disabled = finishing;
    dom.dataset.state = draft.state;
    status.textContent = draft.error || ({starting:"正在连接麦克风…",recording:"正在转录",paused:"已暂停 · 可编辑",finishing:"正在整理最后一句…"}[draft.state]);
    status.classList.toggle("speechError", !!draft.error);
    const text = actions.text();
    if (area.value !== text) area.value = text;
    resize();
  }
  models.onchange = () => { draft.choice = models.value; };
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
  dom.querySelector(".speechSettingsLink").onclick = openSpeechSettings;
  meter(0); render();
  return { dom, render, meter, focus() { dom.scrollIntoView({ block:"nearest" }); area.focus(); },
    models(providers) {
      models.replaceChildren();
      for (const provider of providers) {
        const group = document.createElement("optgroup"); group.label = provider.name;
        for (const model of provider.models) {
          const option = document.createElement("option"); option.value = JSON.stringify([provider.id, model]); option.textContent = model; group.append(option);
        }
        models.append(group);
      }
      if (!models.options.length) {
        const option = document.createElement("option"); option.textContent = "请先配置语音模型"; option.value = ""; models.append(option);
      }
      if ([...models.options].some(o => o.value === draft.choice)) models.value = draft.choice;
      draft.choice = models.value;
    },
  };
}
