import { ui } from "../../i18n.js";
// The worklet delivers 100 ms PCM16 frames without blocking typing or editor rendering.
function processorModule() {
  class SpeechPCM extends AudioWorkletProcessor {
    constructor() {
      super(); this.frame = new Int16Array(1600); this.index = 0;
      this.phase = 0; this.sum = 0; this.count = 0; this.energy = 0;
    }
    process(inputs) {
      const input = inputs[0]?.[0];
      if (!input) return true;
      for (const value of input) {
        this.sum += value; this.count++; this.phase += 16000;
        if (this.phase < sampleRate) continue;
        this.phase -= sampleRate;
        const sample = Math.max(-1, Math.min(1, this.sum / this.count));
        this.sum = this.count = 0; this.energy += sample * sample;
        this.frame[this.index++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
        if (this.index === this.frame.length) {
          this.port.postMessage({ pcm: this.frame, level: Math.sqrt(this.energy / this.index) }, [this.frame.buffer]);
          this.frame = new Int16Array(1600); this.index = 0; this.energy = 0;
        }
      }
      return true;
    }
  }
  registerProcessor("speech-pcm", SpeechPCM);
}
export async function microphone(signal, frame, ended) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    throw Error(ui("当前浏览器不支持语音录制，请在 HTTPS 页面使用新版浏览器"));
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
  } });
  let context, node, source, stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true; signal.removeEventListener("abort", stop);
    stream.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (node) { node.port.onmessage = null; node.disconnect(); }
    source?.disconnect(); void context?.close().catch(() => {});
  }
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) { stop(); throw signal.reason; }
  try {
    context = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob(["(" + processorModule.toString() + ")()"], { type: "text/javascript" }));
    try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    if (stopped) throw signal.reason;
    node = new AudioWorkletNode(context, "speech-pcm");
    node.port.onmessage = event => { if (!stopped) frame(event.data); };
    source = context.createMediaStreamSource(stream); source.connect(node); node.connect(context.destination);
    stream.getAudioTracks().forEach(track => { track.onended = () => { stop(); ended(); }; });
    await context.resume();
    return stop;
  } catch (error) { stop(); throw error; }
}

export function speechFrames(threshold, append, end) {
  let pre = [], frames = 0, active = false, silence = 0, onset = 0;
  function flush() {
    if (active) end();
    pre = []; frames = 0; active = false; silence = onset = 0;
  }
  return {
    push({ pcm, level }) {
      const voice = level >= threshold();
      if (!active) {
        pre.push(pcm); if (pre.length > 4) pre.shift();
        onset = voice ? onset + 1 : 0;
        if (onset < 2) return;
        active = true; frames = pre.length;
        for (const frame of pre) append(frame);
        pre = [];
      } else { append(pcm); frames++; }
      silence = voice ? 0 : silence + 1;
      if (silence >= 7 || frames >= 120) flush();
    },
    flush,
  };
}
