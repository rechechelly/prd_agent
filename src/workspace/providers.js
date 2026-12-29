import { ui } from "../i18n.js";
import { $, confirmDelete, toast } from "../shared";
import { api, online } from "../service";

let catalog = { providers: [], fimProviders: [], selections: { agent: null, completion: null } };
const providersFor = scope => scope === "completion" ? catalog.fimProviders : catalog.providers;
const controls = { agent: "agentModel", completion: "completionModel" };
export function selectedModel(scope) {
  return catalog.selections[scope];
}
export function setModels(data) {
  catalog = { providers: data.providers, fimProviders: data.fimProviders ?? [], selections: data.selections };
  for (const [scope, control] of Object.entries(controls)) {
    const provider = providersFor(scope).find((p) =>
      p.models.some((m) => m.id === selectedModel(scope)),
    );
    const model = provider?.models.find((m) => m.id === selectedModel(scope));
    $(control).textContent = (model?.model || (scope === "completion" ? ui("配置 FIM") : ui("选择模型"))) + " ▾";
    $(control).title = provider
      ? provider.name + " · " + model.model
      : scope === "completion" ? ui("管理 FIM 接口") : ui("配置模型供应商");
  }
}
function openManager(scope) {
  if (!$("settingsDialog").open) $("workspaceSettings").click();
  $(scope === "completion" ? "fimModels" : "models").click();
}
function installPicker(onCompletionChange) {
  const picker = document.createElement("div");
  picker.popover = "auto";
  picker.className = "modelPicker";
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", ui("选择模型"));
  picker.innerHTML =
    `<input type="search" aria-label="${ui("搜索模型")}" placeholder="${ui("搜索模型或供应商")}"><div class="modelOptions"></div><button type="button" class="manageProviders">${ui("管理供应商")}</button>`;
  document.body.append(picker);
  const search = picker.querySelector("input"),
    options = picker.querySelector(".modelOptions");
  let scope, trigger;
  function place() {
    if (!picker.matches(":popover-open")) return;
    if (!trigger.getClientRects().length) return picker.hidePopover();
    const anchor = trigger.getBoundingClientRect();
    const below = innerHeight - anchor.bottom;
    const height = picker.offsetHeight;
    const above = scope === "agent"
      ? anchor.top >= height + 10 || anchor.top >= below
      : below < height + 10 && anchor.top > below;
    const left = scope === "agent" ? anchor.left : anchor.right - picker.offsetWidth;
    picker.style.left = Math.max(6, Math.min(left, innerWidth - picker.offsetWidth - 6)) + "px";
    picker.style.top = Math.max(6, Math.min(above ? anchor.top - height - 4 : anchor.bottom + 4, innerHeight - height - 6)) + "px";
  }
  function filter() {
    options.replaceChildren();
    const groups = new Map();
    for (const p of providersFor(scope)) {
      const hits = p.models.filter((m) =>
        (p.name + " " + p.base + " " + m.model)
          .toLowerCase()
          .includes(search.value.trim().toLowerCase()),
      );
      if (!hits.length) continue;
      if (!groups.has(p.base)) groups.set(p.base, []);
      groups.get(p.base).push({ provider: p, models: hits });
    }
    for (const [base, group] of groups) {
      const head = document.createElement("strong");
      head.textContent = group.map((x) => x.provider.name).join(" / ");
      head.title = base;
      const url = document.createElement("small");
      url.textContent = base;
      head.append(url);
      options.append(head);
      for (const { provider, models } of group)
        for (const m of models) {
          const row = document.createElement("button");
          row.type = "button";
          row.textContent =
            (group.length > 1 ? provider.name + " · " : "") + m.model;
          row.setAttribute(
            "aria-pressed",
            String(m.id === selectedModel(scope)),
          );
          row.onclick = async () => {
            const purpose = scope;
            picker.hidePopover();
            try {
              const result = await api("models/switch", {
                scope: purpose,
                id: m.id,
              });
              setModels(result);
              if (purpose === "completion") onCompletionChange();
            } catch (e) {
              toast(e.message);
            }
          };
          options.append(row);
        }
    }
    if (!groups.size)
      options.textContent = providersFor(scope).length
        ? ui("没有匹配的模型")
        : ui("尚未配置供应商");
  }
  search.oninput = () => {
    filter();
    place();
  };
  picker.querySelector(".manageProviders").onclick = () => {
    picker.hidePopover();
    openManager(scope);
  };
  picker.onkeydown = (e) => {
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    const items = [
      search,
      ...options.querySelectorAll("button"),
      picker.lastElementChild,
    ];
    e.preventDefault();
    items[
      (items.indexOf(document.activeElement) +
        (e.key === "ArrowDown" ? 1 : -1) +
        items.length) %
        items.length
    ].focus();
  };
  picker.addEventListener("beforetoggle", e => {
    trigger?.setAttribute("aria-expanded", String(e.newState === "open"));
  });
  for (const [purpose, id] of Object.entries(controls)) {
    const button = $(id);
    button.disabled = !online;
    button.popoverTargetElement = picker;
    button.setAttribute("aria-expanded", "false");
    button.onclick = event => {
      event.preventDefault();
      if (picker.matches(":popover-open")) {
        picker.hidePopover();
        if (trigger === button) return;
      }
      scope = purpose;
      if (scope === "completion" && !providersFor(scope).length) return openManager(scope);
      picker.querySelector(".manageProviders").textContent = scope === "completion" ? ui("管理 FIM 接口") : ui("管理供应商");
      trigger = button;
      search.value = "";
      filter();
      picker.showPopover({source:button});
      place();
      search.focus();
    };
  }
  const resize = new ResizeObserver(place);
  resize.observe($("agent"));
  resize.observe($("askForm"));
  resize.observe(picker);
  window.addEventListener("resize", place);
}

export function initModels(onCompletionChange) {
  installPicker(onCompletionChange);
  const directory = $("providerDirectory"),
    list = $("providerList");
  const form = $("modelForm"),
    fields = form.elements,
    status = $("modelStatus");
  const fieldset = $("providerFields"),
    back = $("backToProviders");
  let epoch = 0, kind = "chat";
  const providers = () => kind === "fim" ? catalog.fimProviders : catalog.providers;

  function renderList() {
    list.replaceChildren();
    for (const provider of providers()) {
      const item = document.createElement("li");
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.id = provider.id;
      const name = document.createElement("strong");
      const base = document.createElement("small");
      const count = document.createElement("span");
      name.textContent = provider.name;
      base.textContent = provider.base;
      count.textContent = provider.models.length + ui(" 个模型");
      row.append(name, base, count);
      row.onclick = () => editProvider(provider);
      item.append(row);
      list.append(item);
    }
    $("providerListStatus").textContent = providers().length
      ? ""
      : ui("尚未配置供应商");
  }
  function showList(focusId) {
    epoch++;
    form.reset();
    form.hidden = true;
    directory.hidden = false;
    renderList();
    if (focusId !== undefined) {
      const previous = Array.from(list.querySelectorAll("button")).find(
        (row) => row.dataset.id === focusId,
      );
      (previous || $("newProvider")).focus();
    }
  }
  function editProvider(provider) {
    epoch++;
    directory.hidden = true;
    form.hidden = false;
    fieldset.disabled = back.disabled = false;
    form.dataset.providerId = provider?.id || crypto.randomUUID();
    $("providerFormTitle").textContent = kind === "fim"
      ? (provider ? ui("编辑 FIM 接口") : ui("新增 FIM 接口"))
      : (provider ? ui("编辑供应商") : ui("新增供应商"));
    fields.name.value = provider?.name || "";
    fields.base.value = provider?.base || "";
    fields.base.placeholder = kind === "fim" ? "https://api.deepseek.com/beta" : "https://api.example.com/v1";
    fields.models.placeholder = kind === "fim" ? "deepseek-flash\ndeepseek-v4-pro" : "";
    fields.apiKey.value = "";
    fields.apiKey.required = !provider;
    fields.apiKey.placeholder = provider
      ? ui("留空沿用当前地址的密钥")
      : ui("输入 API Key");
    fields.models.value = provider?.models.map((m) => m.model).join("\n") || "";
    $("removeProvider").hidden = !provider;
    status.textContent = "";
    fields.name.focus();
  }
  $("newProvider").onclick = () => editProvider();
  back.onclick = () => showList(form.dataset.providerId);
  async function openProviders(type) {
    kind = type;
    const fim = type === "fim";
    $(fim ? "fimPage" : "modelPage").append($("providerEditor"));
    $("providerListTitle").textContent = fim ? ui("FIM 补全接口") : ui("已配置的供应商");
    list.setAttribute("aria-label", $("providerListTitle").textContent);
    $("newProvider").textContent = fim ? ui("新增 FIM 接口") : ui("新增供应商");
    showList();
    $("newProvider").disabled = !online;
    if (!online) {
      $("providerListStatus").textContent = ui("请登录服务版工作台配置供应商");
      return;
    }
    const pass = epoch;
    try {
      const latest = await api("models");
      if (pass === epoch) {
        setModels(latest);
        renderList();
      }
    } catch (error) {
      if (pass === epoch) $("providerListStatus").textContent = error.message;
    }
  }
  $("models").onclick = () => openProviders("chat");
  $("fimModels").onclick = () => openProviders("fim");
  $("settingsDialog").addEventListener("close", () => {
    epoch++;
    fields.apiKey.value = "";
  });
  async function submit(action) {
    const models = fields.models.value
      .split(/\r?\n/)
      .map((v) => v.trim())
      .filter(Boolean);
    const data = {
      kind,
      id: form.dataset.providerId,
      name: fields.name.value.trim(),
      base: fields.base.value.trim(),
      apiKey: fields.apiKey.value,
      models,
    };
    if (action === "save" && !form.reportValidity()) return;
    const pass = ++epoch;
    fieldset.disabled = true;
    back.disabled = action === "save" || action === "delete";
    status.textContent = ui("处理中…");
    try {
      const result = await api(
        "providers/" + action,
        action === "delete" ? { id: data.id, kind } : { ...data, model: models[0] },
      );
      if (action === "save" || action === "delete") {
        setModels(result);
        onCompletionChange();
        if (pass === epoch) {
          showList(result.savedProviderId || "");
          if (providers().length)
            $("providerListStatus").textContent =
              action === "delete" ? ui("已删除供应商") : ui("供应商已保存");
        } else if (!directory.hidden) {
          renderList();
        }
      } else if (pass === epoch) {
        if (action === "discover") {
          fields.models.value = [
            ...new Set([...models, ...result.models]),
          ].join("\n");
          status.textContent =
            ui("已获取 ") + result.models.length + ui(" 个模型，可调整后保存");
        } else status.textContent = result.message;
      }
    } catch (e) {
      if (pass === epoch) status.textContent = e.message;
    } finally {
      if (pass === epoch) fieldset.disabled = back.disabled = false;
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    submit("save");
  };
  $("discoverModels").onclick = () => submit("discover");
  $("testModel").onclick = () => submit("test");
  $("removeProvider").onclick = () => {
    const provider = providers().find(
      (p) => p.id === form.dataset.providerId,
    );
    if (provider)
      confirmDelete(ui("删除供应商「") + provider.name + ui("」及其模型配置？"), () =>
        submit("delete"),
      );
  };
}
