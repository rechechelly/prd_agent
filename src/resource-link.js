import { ui } from "./i18n";
import { icon } from "./icons";

const resources = new URL("./api/resources/", document.baseURI);
export const resourceURL = id => new URL(id, resources).href;

export async function imageAddress(src) {
  if (typeof src === "string" && src.startsWith(resources.href)) return src;
  const upload = src instanceof Blob;
  const res = await fetch("./api/images", {
    method: "POST",
    headers: { "Content-Type": upload ? src.type : "application/json" },
    body: upload ? src : JSON.stringify({ src }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) throw Error(ui(data.error || "图片读取失败"));
  return data.url;
}

export function copyResourceButton(label, source) {
  const button = document.createElement("button");
  button.type = "button";
  button.ariaLabel = button.title = label;
  button.innerHTML = icon("copy");
  let reset;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const url = await imageAddress(source());
      try {
        await navigator.clipboard.writeText(url);
        button.innerHTML = icon("check");
        button.title = ui("链接已复制");
        clearTimeout(reset);
        reset = setTimeout(() => {
          button.innerHTML = icon("copy");
          button.title = label;
        }, 1800);
      } catch {
        window.prompt(ui("请复制选中的链接"), url);
      }
    } catch {
      window.alert(ui("无法获取资源链接，请稍后重试"));
    } finally {
      button.disabled = false;
    }
  };
  return button;
}
