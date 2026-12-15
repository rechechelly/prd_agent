import { ui } from "./i18n";
import { icon } from "./icons";
import { copyResourceButton } from "./resource-link";
import styles from "./video-player.css" with { type: "text" };

// The editor and the public review iframe have separate stylesheets.
export function createVideoPlayer(video, url) {
  const doc = video.ownerDocument;
  if (!doc.head.querySelector("style[data-video-player]")) {
    const sheet = doc.createElement("style");
    sheet.dataset.videoPlayer = "";
    sheet.textContent = styles;
    doc.head.append(sheet);
  }
  const player = doc.createElement("div");
  player.className = "document-video-player";
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  const actions = doc.createElement("div");
  actions.className = "video-actions";
  const label = doc.createElement("label");
  label.textContent = ui("倍速");
  const speed = doc.createElement("select");
  speed.dataset.videoSpeed = "";
  speed.ariaLabel = ui("视频播放速度");
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    const option = doc.createElement("option");
    option.value = String(rate);
    option.textContent = rate + "×";
    speed.append(option);
  }
  speed.value = "1";
  speed.onchange = () => { video.playbackRate = Number(speed.value); };
  video.onratechange = () => { speed.value = String(video.playbackRate); };
  label.append(speed);
  const download = doc.createElement("a");
  download.href = url + "?download=1";
  download.download = "";
  download.title = download.ariaLabel = ui("下载视频");
  download.innerHTML = icon("download");
  download.append(ui("下载"));
  const error = doc.createElement("div");
  error.hidden = true;
  error.setAttribute("role", "status");
  error.textContent = ui("无法播放此视频，请下载后查看");
  video.onerror = () => { error.hidden = false; };
  video.onloadedmetadata = () => { error.hidden = true; };
  video.src = url;
  actions.append(label, copyResourceButton(ui("复制视频链接"), () => url), download);
  player.append(video, error, actions);
  return player;
}
