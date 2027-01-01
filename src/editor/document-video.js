import { Node } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { MAX_VIDEO_BYTES, VIDEO_ID_PATTERN, VIDEO_TYPES } from "../../shared/document-video.mjs";
import { ui } from "../i18n";
import { online } from "../service";
import { $, icon, toast } from "../shared";
import { resourceURL } from "../resource-link";
import { createVideoPlayer } from "../video-player";

export const DocumentVideo = Node.create({
  name: "video",
  group: "block",
  atom: true,
  addAttributes: () => ({
    videoId: { parseHTML: element => element.dataset.videoId, rendered: false },
  }),
  parseHTML: () => [{
    tag: "video[data-video-id]",
    getAttrs: element => VIDEO_ID_PATTERN.test(element.dataset.videoId) ? {} : false,
  }],
  renderHTML: ({ node }) => ["video", {
    "data-video-id": node.attrs.videoId, src:resourceURL(node.attrs.videoId), controls: "", playsinline: "", preload: "metadata",
  }],
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const video = document.createElement("video");
      video.dataset.videoId = node.attrs.videoId;
      const dom = createVideoPlayer(video, resourceURL(node.attrs.videoId));
      dom.contentEditable = "false";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "video-delete";
      remove.title = remove.ariaLabel = ui("删除视频");
      remove.innerHTML = icon("trash");
      remove.onclick = () => {
        const pos = getPos();
        if (pos == null || !editor.isEditable || !editor.state.doc.nodeAt(pos)?.eq(node)) return;
        editor.view.dispatch(closeHistory(editor.state.tr).delete(pos, pos + node.nodeSize));
        editor.view.focus();
      };
      dom.querySelector(".video-actions").append(remove);
      return {
        dom,
        stopEvent: () => true,
        ignoreMutation: () => true,
        destroy: () => video.pause(),
      };
    };
  },
});

function chooseVideo() {
  const input = $("videoFile");
  return new Promise(resolve => {
    input.value = "";
    input.onchange = input.oncancel = () => {
      const file = input.files[0];
      input.onchange = input.oncancel = null;
      input.value = "";
      resolve(file);
    };
    input.click();
  });
}

function videoType(file) {
  const mime = file.type.toLowerCase();
  if (Object.values(VIDEO_TYPES).includes(mime)) return mime;
  const ext = file.name.toLowerCase().split(".").pop();
  return Object.hasOwn(VIDEO_TYPES, ext) ? VIDEO_TYPES[ext] : null;
}

async function uploadVideo(request, file) {
  const type = videoType(file);
  if (!type) throw Error(ui("请上传 MP4、WebM 或 MOV 视频"));
  if (!file.size) throw Error(ui("视频文件为空"));
  if (file.size > MAX_VIDEO_BYTES) throw Error(ui("每个视频最多 128 MiB"));
  const progress = document.createElement("output");
  progress.textContent = ui("正在上传视频…");
  $("documentCounts").append(progress);
  try {
    return await new Promise((resolve, reject) => {
      request.open("POST", "./api/videos");
      request.setRequestHeader("Content-Type", type);
      request.responseType = "json";
      request.timeout = 10 * 60 * 1000;
      request.upload.onprogress = event => {
        if (event.lengthComputable && event.total)
          progress.textContent = ui("正在上传视频…") + " " + Math.floor(100 * event.loaded / event.total) + "%";
      };
      const fail = () => reject(Error(ui(request.response?.error) || ui("视频上传失败，请重试")));
      request.onerror = request.ontimeout = request.onabort = fail;
      request.onload = () => {
        const id = request.response?.id;
        if (request.status >= 200 && request.status < 300 && VIDEO_ID_PATTERN.test(id)) resolve(id);
        else fail();
      };
      request.send(file);
    });
  } finally {
    progress.remove();
  }
}

export function transferDocumentVideo(editor, getFile, data, pos) {
  const file = Array.from(data?.files || []).find(item => item.type.startsWith("video/") || videoType(item));
  if (!file) return false;
  void insertDocumentVideo(editor, getFile, file, pos);
  return true;
}

export async function insertDocumentVideo(editor, getFile, file, pos = editor.state.selection.from) {
  if (!online) return toast(ui("请连接工作区服务器后再上传视频"));
  const owner = getFile();
  if (!owner || !editor.isEditable) return;
  const request = new XMLHttpRequest();
  let valid = true;
  const current = () => !editor.isDestroyed && editor.isEditable && owner === getFile();
  // Track the insertion point through edits, including time spent in the native picker.
  const track = ({ transaction, appendedTransactions }) => {
    for (const tr of [transaction, ...appendedTransactions]) {
      const mapped = tr.mapping.mapResult(pos, -1);
      valid &&= current() && !mapped.deletedAcross;
      pos = mapped.pos;
    }
    if (!valid) request.abort();
  };
  editor.on("transaction", track);
  try {
    file ??= await chooseVideo();
    if (!file || !current()) return;
    const videoId = valid && await uploadVideo(request, file);
    if (!current()) return;
    if (!valid) return toast(ui("插入位置已变化，请重新插入视频"));
    const tr = closeHistory(editor.state.tr);
    const target = tr.doc.resolve(pos);
    const video = editor.schema.nodes.video.create({ videoId });
    if (target.parent.type.name === "paragraph" && !target.parent.content.size && target.after() === tr.doc.content.size)
      tr.insert(target.before(), video);
    else tr.replaceRangeWith(pos, pos, video);
    if (!tr.docChanged) return toast(ui("插入位置已变化，请重新插入视频"));
    editor.view.dispatch(tr.setMeta("skipAutoCompletion", true));
    toast(ui("视频已插入"));
  } catch (error) {
    if (current()) toast(valid ? error.message : ui("插入位置已变化，请重新插入视频"));
  } finally {
    editor.off("transaction", track);
  }
}
