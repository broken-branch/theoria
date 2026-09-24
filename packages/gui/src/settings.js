/* global document, fetch, URLSearchParams, setTimeout, clearTimeout */
const roles = ["intake", "scope", "lead", "researcher", "writer", "critic"];
const vendors = [
  ["claude", "Claude"], ["codex", "ChatGPT (codex)"], ["gemini", "Gemini"],
  ["openai-compatible", "OpenAI / OpenRouter / local model"],
];
const presets = [
  ["", "Custom URL"], ["http://127.0.0.1:11434/v1", "Ollama"],
  ["http://127.0.0.1:8080/v1", "llama.cpp"], ["https://openrouter.ai/api/v1", "OpenRouter"],
  ["https://api.openai.com/v1", "OpenAI"],
];
const byId = (id) => document.getElementById(id);
const element = (tag, attrs = {}, text = "") => {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => { node[key] = value; });
  node.textContent = text;
  return node;
};

function picker(container, name, initial, changed) {
  const root = element("div", { className: "settings-picker" });
  root.append(element("h3", {}, name));
  const vendor = element("select", { ariaLabel: `${name} AI vendor` });
  vendors.forEach(([value, label]) => vendor.append(element("option", { value }, label)));
  vendor.value = initial.provider ?? "claude";
  const model = element("select", { ariaLabel: `${name} model` });
  const effort = element("select", { ariaLabel: `${name} effort` });
  effort.append(element("option", { value: "" }, "Automatic (run default)"));
  ["low", "medium", "high", "xhigh", "max"].forEach((value) => effort.append(element("option", { value }, value)));
  effort.value = initial.effort ?? "";
  const status = element("p", { className: "hint", role: "status" });
  const compatible = element("div", { className: "compatible-fields" });
  const preset = element("select", { ariaLabel: `${name} endpoint preset` });
  presets.forEach(([value, label]) => preset.append(element("option", { value }, label)));
  const baseUrl = element("input", { type: "url", placeholder: "https://example.com/v1", value: initial.baseUrl ?? "", ariaLabel: `${name} base URL` });
  const keyEnv = element("input", { type: "text", placeholder: "MY_API_KEY", value: initial.apiKeyEnv ?? "", autocomplete: "off", spellcheck: false, ariaLabel: `${name} key environment variable` });
  const urlLabel = element("label", {}, "Base URL"); urlLabel.append(baseUrl);
  const keyLabel = element("label", {}, "Key environment variable name (remote endpoints)"); keyLabel.append(keyEnv);
  compatible.append(preset, urlLabel, keyLabel);
  const vendorLabel = element("label", {}, "AI vendor"); vendorLabel.append(vendor);
  const modelLabel = element("label", {}, "Model"); modelLabel.append(model);
  const effortLabel = element("label", {}, "Effort"); effortLabel.append(effort);
  root.append(vendorLabel, compatible, modelLabel, effortLabel, status);
  container.append(root);
  let timer;
  const sync = () => { compatible.hidden = vendor.value !== "openai-compatible"; changed(); };
  vendor.addEventListener("change", () => { item.model.value = ""; item.initialModel = ""; sync(); });
  preset.addEventListener("change", () => { if (preset.value) baseUrl.value = preset.value; changed(); });
  for (const input of [baseUrl, keyEnv]) input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(changed, 350); });
  compatible.hidden = vendor.value !== "openai-compatible";
  const item = { vendor, model, modelLabel, effort, baseUrl, keyEnv, status, initialModel: initial.model ?? "", models: [] };
  return item;
}

export function initSettings(show, error) {
  const all = new Map();
  let checks = [];
  let settings = {};
  let previous = "new-screen";
  let generation = 0;
  const defaultHolder = byId("default-picker");
  const rolesHolder = byId("role-pickers");

  async function updateModels(item, current) {
    const vendor = item.vendor.value;
    const check = checks.find((candidate) => candidate.name === vendor);
    let models = check?.models ?? [];
    const preferred = check?.defaultModel ?? "";
    if (preferred) models = [...new Set([preferred, ...models])];
    let message = check?.fix ?? check?.detail ?? "";
    if (vendor === "openai-compatible") {
      models = [];
      message = "Enter the endpoint URL to list models";
      if (item.baseUrl.value) {
        try {
          const query = new URLSearchParams({ baseUrl: item.baseUrl.value });
          if (item.keyEnv.value) query.set("apiKeyEnv", item.keyEnv.value);
          const response = await fetch(`/api/providers?${query}`);
          const body = await response.json();
          if (!response.ok) throw new Error(body.error);
          const compatible = body.providers.find((candidate) => candidate.name === vendor);
          models = compatible.models;
          message = compatible.fix ?? compatible.detail ?? "";
        } catch (cause) { message = cause.message; }
      }
    }
    if (current !== generation) return;
    const wanted = item.model.value || item.initialModel;
    if (vendor === "openai-compatible" && models.length === 0) {
      if (item.model.tagName !== "INPUT") {
        item.model = element("input", { type: "text", ariaLabel: `${item.modelLabel.parentElement.querySelector("h3")?.textContent ?? "Every role"} model` });
        item.modelLabel.replaceChildren("Model", item.model);
      }
      item.model.value = wanted;
    } else {
      if (item.model.tagName !== "SELECT") {
        item.model = element("select", { ariaLabel: item.model.ariaLabel });
        item.modelLabel.replaceChildren("Model", item.model);
      }
      item.models = [...new Set([...models, ...(wanted && !models.includes(wanted) ? [wanted] : [])])];
      item.model.replaceChildren(element("option", { value: "" }, "Choose a model"));
      item.models.forEach((id) => item.model.append(element("option", { value: id }, id)));
      item.model.value = wanted || preferred || models[0] || "";
    }
    item.status.textContent = message;
    item.initialModel = "";
  }

  async function changed() {
    const current = ++generation;
    await Promise.all([...all].filter(([role]) => role === "default" || byId(`override-${role}`)?.checked)
      .map(([, item]) => updateModels(item, current)));
    if (current !== generation) return;
    const researcher = all.get(byId("override-researcher")?.checked ? "researcher" : "default");
    byId("search-settings").hidden = researcher?.vendor.value !== "openai-compatible";
  }

  async function load() {
    const [settingsResponse, providersResponse] = await Promise.all([fetch("/api/settings"), fetch("/api/providers")]);
    settings = await settingsResponse.json();
    const providers = await providersResponse.json();
    if (!settingsResponse.ok || !providersResponse.ok) throw new Error(settings.error ?? providers.error ?? "Could not load settings");
    checks = providers.providers;
    defaultHolder.replaceChildren(); rolesHolder.replaceChildren(); all.clear();
    const existing = settings.roles ?? {};
    const uniform = roles.every((role) => existing[role] && JSON.stringify(existing[role]) === JSON.stringify(existing.intake));
    const defaults = uniform ? existing.intake : roles.find((role) => !existing[role]) ? {} : existing.intake ?? {};
    all.set("default", picker(defaultHolder, "Every role", defaults, changed));
    for (const role of roles) {
      const row = element("div", { className: "role-override" });
      const toggle = element("input", { type: "checkbox", id: `override-${role}` });
      toggle.checked = !uniform && Boolean(existing[role]);
      const label = element("label", {}, `Use different settings for ${role}`); label.prepend(toggle);
      const panel = element("div"); panel.hidden = !toggle.checked;
      row.append(label, panel); rolesHolder.append(row);
      all.set(role, picker(panel, role, existing[role] ?? {}, changed));
      toggle.addEventListener("change", () => { panel.hidden = !toggle.checked; changed(); });
    }
    for (const item of all.values()) {
      for (const option of item.vendor.options) {
        const check = checks.find((candidate) => candidate.name === option.value);
        option.disabled = option.value !== "openai-compatible" && !check?.ok;
        if (check && !check.ok) option.textContent += ` — ${check.fix}`;
      }
    }
    const search = settings.search ?? {};
    byId("search-provider").value = search.provider ?? "searxng";
    byId("search-url").value = search.baseUrl ?? "";
    byId("search-key").value = search.apiKeyEnv ?? "";
    updateSearchRows();
    await changed();
  }

  function updateSearchRows() {
    byId("search-url-row").hidden = byId("search-provider").value !== "searxng";
    byId("search-key-row").hidden = byId("search-provider").value !== "brave";
    byId("search-status").textContent = "";
  }
  byId("search-provider").addEventListener("change", updateSearchRows);
  byId("search-check").addEventListener("click", async () => {
    try {
      const query = new URLSearchParams({ searchProvider: byId("search-provider").value });
      query.set("searchBaseUrl", byId("search-url").value);
      query.set("searchApiKeyEnv", byId("search-key").value);
      const response = await fetch(`/api/providers?${query}`);
      const body = await response.json();
      byId("search-status").textContent = response.ok ? body.search?.detail ?? body.search?.fix ?? "" : body.error;
    } catch (cause) { byId("search-status").textContent = cause.message; }
  });
  byId("settings-open").addEventListener("click", async () => {
    previous = document.querySelector("main > section:not([hidden])")?.id ?? "new-screen";
    show("settings-screen");
    try { await load(); } catch (cause) { error.textContent = cause.message; }
  });
  byId("settings-back").addEventListener("click", () => show(previous));
  byId("settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const selected = (item) => {
      if (!item.model.value || (item.model.tagName === "SELECT" && !item.models.includes(item.model.value))) throw new Error(`Choose an available model for ${item.vendor.value}`);
      const value = { provider: item.vendor.value, model: item.model.value };
      if (item.effort.value) value.effort = item.effort.value;
      if (item.vendor.value === "openai-compatible") {
        value.baseUrl = item.baseUrl.value;
        if (item.keyEnv.value) value.apiKeyEnv = item.keyEnv.value;
      }
      return value;
    };
    try {
      const fallback = selected(all.get("default"));
      const output = { roles: {} };
      for (const role of roles) output.roles[role] = byId(`override-${role}`).checked ? selected(all.get(role)) : fallback;
      if (output.roles.researcher.provider === "openai-compatible") {
        output.search = byId("search-provider").value === "brave"
          ? { provider: "brave", apiKeyEnv: byId("search-key").value }
          : { provider: "searxng", baseUrl: byId("search-url").value };
      } else if (settings.search) output.search = settings.search;
      const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(output) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `Save failed (${response.status})`);
      settings = result;
      byId("settings-status").textContent = "Saved. The next run will use these settings.";
    } catch (cause) { byId("settings-status").textContent = cause.message; }
  });
}
