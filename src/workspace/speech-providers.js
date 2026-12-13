import { ui } from "../i18n.js";
import { api, online } from "../service";
import { $, confirmDelete } from "../shared";

let cached;
export async function speechModels(refresh = false) {
  if (!online) throw Error(ui("请在登录版工作台使用语音转录"));
  if (refresh || !cached) cached = api("asr/providers").catch(error => { cached = undefined; throw error; });
  return cached;
}
export function installSpeechSettings() {
  const host = $("speechPage");
  host.innerHTML = `<section class="speechDirectory">
    <div class="providerHeading"><h3>${ui("语音供应商")}</h3><button type="button" class="primary speechNew">${ui("新增语音供应商")}</button></div>
    <label>${ui("当前使用的语音模型")}<select aria-label="${ui("当前使用的语音模型")}" disabled></select></label>
    <ul class="providerList" aria-label="${ui("已配置的语音供应商")}"></ul></section>
    <form class="providerForm speechForm" hidden>
    <button type="button" class="speechBack">${ui("← 语音供应商列表")}</button><h3></h3>
    <fieldset class="providerFields">
    <label>${ui("供应商名称")}<input name="name" maxlength="100" required></label>
    <label>${ui("语音接口地址")}<input name="endpoint" type="url" required placeholder="wss://api.example.com/v1/realtime"></label>
    <label>API Key<input name="apiKey" type="password" autocomplete="new-password"></label>
    <label>${ui("语音模型（每行一个）")}<textarea name="models" rows="3" required spellcheck="false"></textarea></label>
    <div class="providerFooter"><button type="button" class="danger speechRemove">${ui("删除供应商")}</button><button type="submit" class="primary">${ui("保存语音供应商")}</button></div>
    </fieldset></form><p role="status" class="speechConfigStatus"></p>`;
  const list = host.querySelector("ul"), directory = host.querySelector("section"), form = host.querySelector("form"),
    fields = form.elements, status = host.querySelector("[role=status]"), fieldset = host.querySelector("fieldset"),
    modelSelect = directory.querySelector("select");
  let providers = [], selectedValue = "", epoch = 0;
  function edit(provider) {
    epoch++; directory.hidden = true; form.hidden = false; fieldset.disabled = false;
    form.dataset.id = provider?.id || "";
    form.querySelector("h3").textContent = provider ? ui("编辑语音供应商") : ui("新增语音供应商");
    fields.name.value = provider?.name || ""; fields.endpoint.value = provider?.endpoint || "";
    fields.apiKey.value = ""; fields.apiKey.required = !provider;
    fields.apiKey.placeholder = provider ? ui("留空沿用当前接口的密钥") : ui("输入 API Key");
    fields.models.value = provider?.models.join("\n") || "";
    host.querySelector(".speechRemove").hidden = !provider;
    status.textContent = ""; fields.name.focus();
  }
  function render(data) {
    providers = data.providers; list.replaceChildren(); modelSelect.replaceChildren();
    for (const provider of providers) {
      for (const model of provider.models) {
        const option = document.createElement("option");
        option.value = JSON.stringify([provider.id, model]); option.textContent = provider.name + " / " + model;
        modelSelect.append(option);
      }
      const li = document.createElement("li"), row = document.createElement("button"),
        name = document.createElement("strong"), endpoint = document.createElement("small"), count = document.createElement("span");
      row.type = "button"; name.textContent = provider.name; endpoint.textContent = provider.endpoint;
      count.textContent = provider.models.length + ui(" 个模型");
      row.append(name, endpoint, count); row.onclick = () => edit(provider); li.append(row); list.append(li);
    }
    if (!providers.length) {
      const option = document.createElement("option"); option.value = ""; option.textContent = ui("请先添加语音供应商");
      modelSelect.append(option);
    }
    selectedValue = data.selection ? JSON.stringify([data.selection.providerId, data.selection.model]) : "";
    modelSelect.value = selectedValue; modelSelect.disabled = !providers.length;
  }
  async function show() {
    const pass = ++epoch; form.reset(); form.hidden = true; directory.hidden = false;
    status.textContent = ui("加载中…"); modelSelect.disabled = true;
    try {
      const data = await speechModels(true);
      if (epoch !== pass) return;
      render(data); status.textContent = providers.length ? "" : ui("尚未配置语音供应商");
    } catch (error) { if (epoch === pass) status.textContent = error.message; }
  }
  async function save(remove = false) {
    if (!remove && !form.reportValidity()) return;
    const input = { id: form.dataset.id || undefined, name: fields.name.value.trim(),
      endpoint: fields.endpoint.value.trim(), apiKey: fields.apiKey.value,
      models: fields.models.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean) };
    const pass = ++epoch; fieldset.disabled = true; status.textContent = ui("保存中…");
    try {
      const data = await api("asr/providers/" + (remove ? "delete" : "save"), remove ? { id:input.id } : input);
      cached = Promise.resolve(data);
      if (epoch !== pass) return;
      form.reset(); form.hidden = true; directory.hidden = false; render(data);
      status.textContent = remove ? ui("语音供应商已删除") : ui("语音供应商已保存");
    } catch (error) { if (epoch === pass) status.textContent = error.message; }
    finally { if (epoch === pass) fieldset.disabled = false; }
  }
  modelSelect.onchange = async () => {
    const [providerId, model] = JSON.parse(modelSelect.value), pass = ++epoch;
    modelSelect.disabled = true; status.textContent = ui("保存中…");
    try {
      const data = await api("asr/select", { providerId, model });
      cached = Promise.resolve(data);
      if (epoch !== pass) return;
      render(data); status.textContent = ui("语音模型已切换，将在下次开始转录时使用");
    } catch (error) {
      if (epoch !== pass) return;
      modelSelect.value = selectedValue; modelSelect.disabled = !providers.length; status.textContent = error.message;
    }
  };
  $("speechSettings").onclick = show;
  host.querySelector(".speechNew").onclick = () => edit();
  host.querySelector(".speechBack").onclick = show;
  host.querySelector(".speechRemove").onclick = () => {
    const provider = providers.find(p => p.id === form.dataset.id);
    if (provider) confirmDelete(ui("删除语音供应商「") + provider.name + "」？", () => save(true));
  };
  form.onsubmit = e => { e.preventDefault(); save(); };
  $("settingsDialog").addEventListener("close", () => { epoch++; fields.apiKey.value = ""; });
}
