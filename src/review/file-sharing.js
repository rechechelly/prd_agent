import { ui } from "../i18n.js";
import { $, dialog, toast } from "../shared";
import { api, flush, online } from "../service";

export async function shareFile(doc) {
  if (!online) return toast(ui("请在登录版工作台分享文件"));
  const ref = doc.origin || { doc: doc.id, file: "document" };
  const title = doc.title;
  const button = $("share");
  button.disabled = true;
  try {
    await flush();
    let state = await api("share", { ...ref, lookup: true });
    dialog(ui("分享「") + title + "」",
      `<label class="shareSetting"><span>${ui("开启链接分享")}</span><input type="checkbox" role="switch" id="shareEnabled"></label><input aria-label="${ui("分享链接")}" id="fileShareUrl" readonly>${["文档","交互 HTML"].includes(doc.type) ? "<small>" + ui("关闭分享后，已有的图片和视频直链仍可访问。") + "</small>" : ""}`,
      () => {
        navigator.clipboard.writeText(state.url).then(() => toast(ui("链接已复制")))
          .catch(() => { $("fileShareUrl").select(); toast(ui("请复制选中的链接")); });
        return false;
      }, ui("复制链接"));
    const toggle = $("shareEnabled"), link = $("fileShareUrl");
    const refresh = () => {
      toggle.checked = state.enabled;
      link.hidden = $("submit").hidden = !state.enabled;
      link.value = state.url || "";
    };
    refresh();
    $("cancel").textContent = ui("关闭");
    toggle.onchange = async () => {
      toggle.disabled = true;
      try { state = await api("share", { ...ref, enabled: toggle.checked }); }
      catch (error) { toast(error.message); }
      finally {
        toggle.disabled = false;
        if (toggle.isConnected) refresh();
      }
    };
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

export async function publicBoard() {
  const { mountBoard, unmountBoard } = await import("../workspace/board");
  const endpoint = "./api/public/" + document.querySelector("meta[name=public-token]").content;
  const title = document.createElement("h1"),
    mount = document.createElement("div");
  const layout = document.createElement("main");
  layout.style.cssText = "height:100vh;height:100dvh";
  mount.style.cssText = "flex:1;min-height:0";
  title.style.cssText = "font-size:18px;padding:10px 20px;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  layout.append(title, mount);
  document.body.replaceChildren(layout);
  let revision,
    seq = 0;
  const stream = new EventSource(endpoint + "/events");
  async function refresh() {
    const id = ++seq;
    try {
      const response = await fetch(endpoint);
      if (id !== seq) return;
      if (!response.ok) {
        if (response.status === 404) {
          stream.close();
          unmountBoard();
          title.textContent = document.title = ui("分享链接不可用");
        }
        return;
      }
      const file = await response.json();
      if (id !== seq) return;
      if (revision === file.revision) return;
      revision = file.revision;
      title.textContent = document.title = file.title;
      mountBoard(file, mount, null, file.scene);
    } catch {
      title.textContent = ui("暂时无法读取画布");
    }
  }
  stream.onopen = stream.onmessage = stream.onerror = refresh;
  await refresh();
}
