import { ui } from "./i18n";
import { icon } from "./icons";

const resources = new URL("./api/resources/", document.baseURI);
export const resourceURL = id => new URL(id, resources).href;

async function address(src) {
  if (src.startsWith(resources.href)) return src;
  const res = await fetch("./api/images", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ src }),
  });
  if (!res.ok) throw Error();
  return resourceURL((await res.json()).id);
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
      const url = await address(source());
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
