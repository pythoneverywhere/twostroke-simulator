import { REG } from "../registry.ts";
import { isMobileDevice } from "../core.js";
import { saveUserSettingsFromInputs, updateCarbSettingLabels } from "./user-settings.js";
import { drawIgnitionMap } from "./ignition-map.js";
import { EXHAUST_PIPE_PROFILES, cloneExhaustPipeProfile, normalizeExhaustPipeProfile, saveExhaustPipeProfile, setExhaustPipeProfile, syncExhaustPipeFlangeDiameter } from "../physics/exhaust-pipe.js";
import { exitGeometryEditor, getGeometryProblem, resetSimulationForGeometry, updateGeometryInfo } from "../editor/geometry-editor.js";
import { IGNITION_MAP_RPM, clampIgnitionDeg, saveIgnitionMap } from "../physics/ignition.ts";
import { cloneRawGeometry, geoEditor } from "../editor/editor-state.js";
import { EngineModel } from "../../engine-model.js";
import { engine } from "../physics/engine-state.ts";
import { engineSelection, setEnginePart } from "../../engine-core/parts/engine-build.ts";
import { normalizeSelection } from "../../engine-core/parts/build-2t.ts";
import { SLOT_IDS } from "../../engine-core/parts/catalog-2t.ts";

/**
 * Конфиги: именованные снимки настроек (вкладка «Конфиги»).
 * При сохранении пользователь выбирает разделы — всё, только геометрию, только карбюратор и т.д.
 * Конфиг применяется на месте (без перезагрузки): ползунки получают значения, карта зажигания
 * перерисовывается, геометрия и резонатор пересобираются тем же путём, что и «Сохранить» в редакторе.
 * Поделиться — ссылка/код (JSON → deflate → base64url) или файл .json; импорт — из ссылки, кода или файла.
 */
const CONFIGS_STORAGE_KEY = "twostroke.configs.v1";
const CONFIG_FORMAT = "twostroke.config";
const CONFIG_VERSION = 1;
const CONFIG_CODE_PREFIX_DEFLATE = "TSC1.";
const CONFIG_CODE_PREFIX_PLAIN = "TSC0.";
const CONFIG_HASH_KEY = "cfg=";

// Разделы конфига. inputs — поля панели (data-persist), special — данные вне ползунков.
const CONFIG_SECTIONS = [
  { id: "geometry", label: "Геометрия двигателя", hint: "цилиндр, ход, шатун, окна, каналы, картер", special: true },
  { id: "pipe", label: "Резонатор", hint: "профиль выхлопной трубы", special: true },
  { id: "carb", label: "Карбюратор", hint: "винты, жиклёры, игла, срез, поплавок", inputs: ["idleScrew", "airScrew", "pilotJet", "mainJet", "mainAirJet", "needleClip", "needleD", "needleTaper", "cutaway", "floatHeight", "powerJet"] },
  { id: "ignition", label: "Зажигание", hint: "карта опережения, отсечка", inputs: ["revLimiterOn", "revLimiterRpm"], special: true },
  { id: "engine", label: "Детали двигателя", hint: "детали из каталога, зазоры", inputs: ["pistonClearance", "ringEndGap"], special: true },
  { id: "model", label: "Мотоцикл", hint: "масса гонщика", inputs: ["riderMass"] },
  { id: "environment", label: "Температура", hint: "воздух, высота, ускорение нагрева", inputs: ["ambientTemp", "altitude", "thermalAccel"] },
  { id: "controls", label: "Управление и звук", hint: "газ, сцепление, громкость", inputs: ["throttle", "clutchSpeed", "masterVolume"] },
  { id: "physics", label: "Физика", hint: "упрощённая физика", inputs: ["simplifiedPhysics"] }
];

const CONFIG_PRESETS = {
  all: CONFIG_SECTIONS.map(s => s.id),
  geometry: ["geometry", "pipe"],
  tune: ["carb", "ignition", "engine"],
  none: []
};

const configUi = { status: null, statusTimer: 0 };

// ───────────── хранилище ─────────────

function readConfigs() {
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIGS_STORAGE_KEY) || "null");
    return Array.isArray(raw) ? raw.filter(isValidConfig) : [];
  } catch {
    return [];
  }
}

function writeConfigs(list) {
  try {
    localStorage.setItem(CONFIGS_STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

function isValidConfig(c) {
  return Boolean(c) && typeof c === "object" && c.sections && typeof c.sections === "object"
    && Object.keys(c.sections).some(k => CONFIG_SECTIONS.some(s => s.id === k));
}

function makeConfigId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function uniqueConfigName(name, list, exceptId) {
  const base = (name || "").trim() || "Конфиг";
  const taken = new Set(list.filter(c => c.id !== exceptId).map(c => c.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) {
    const n = `${base} (${i})`;
    if (!taken.has(n)) return n;
  }
}

// ───────────── снимок текущих настроек ─────────────

function readInputValue(id) {
  const el = document.getElementById(id);
  if (!el) return undefined;
  if (el.type === "checkbox") return el.checked;
  const n = Number(el.value);
  return Number.isFinite(n) ? n : undefined;
}

function captureConfigSection(id) {
  const def = CONFIG_SECTIONS.find(s => s.id === id);
  if (!def) return null;
  const out = {};
  if (def.inputs) {
    for (const inputId of def.inputs) {
      const v = readInputValue(inputId);
      if (v !== undefined) out[inputId] = v;
    }
  }
  if (id === "geometry") {
    // Применённая геометрия (несохранённые правки открытого редактора не попадают).
    out.raw = cloneRawGeometry(geoEditor.appliedRaw);
  } else if (id === "pipe") {
    out.points = cloneExhaustPipeProfile(geoEditor.appliedPipe || EXHAUST_PIPE_PROFILES.expansion);
  } else if (id === "ignition") {
    out.map = REG.ignitionMap.slice();
  } else if (id === "engine") {
    out.parts = { ...engineSelection };
  }
  return out;
}

function captureConfig(name, sectionIds) {
  const sections = {};
  for (const id of sectionIds) {
    const s = captureConfigSection(id);
    if (s) sections[id] = s;
  }
  return {
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    id: makeConfigId(),
    name,
    createdAt: new Date().toISOString(),
    sections
  };
}

// ───────────── применение ─────────────

function applyConfigInputs(values) {
  for (const [id, v] of Object.entries(values)) {
    const el = document.getElementById(id);
    if (!el || !el.hasAttribute("data-persist")) continue;
    if (el.type === "checkbox") {
      if (typeof v !== "boolean") continue;
      el.checked = v;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (Number.isFinite(Number(v))) {
      el.value = String(v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

function applyConfigIgnitionMap(map) {
  if (!Array.isArray(map) || map.length !== IGNITION_MAP_RPM.length) return false;
  if (!map.every(v => Number.isFinite(Number(v)))) return false;
  REG.ignitionMap = map.map(v => clampIgnitionDeg(Number(v)));
  saveIgnitionMap();
  drawIgnitionMap();
  return true;
}

/** Конфиги до каталога деталей: галочка «чугунная гильза» = такой цилиндр и поршень со вставками. */
function getLegacyConfigParts(engineSection) {
  if (!engineSection || engineSection.ironLiner !== true) return null;
  return { ...engineSelection, cylinder: "cyl-iron", piston: "piston-strut" };
}

/** Детали из каталога: как замена на верстаке, но сразу все (только на заглушенном моторе). */
function applyConfigParts(parts) {
  const sel = normalizeSelection(parts);
  const changed = SLOT_IDS.filter((slot) => engineSelection[slot] !== sel[slot]);
  if (!changed.length) return "";
  if (engine.rpm > 40) return "детали не заменены — сначала заглушите двигатель";
  for (const slot of changed) setEnginePart(slot, sel[slot]);
  if (typeof REG.onEnginePartsReplaced === "function") REG.onEnginePartsReplaced(changed);
  return "";
}

/** Геометрия и резонатор — как «Сохранить» в редакторе; при сбое возвращается прежнее. */
function applyConfigGeometry(geomSection, pipeSection) {
  if (geoEditor.active) exitGeometryEditor(false);
  const prevRaw = cloneRawGeometry(geoEditor.appliedRaw);
  const prevPipe = cloneExhaustPipeProfile(geoEditor.appliedPipe);
  try {
    if (geomSection && geomSection.raw) {
      const raw = cloneRawGeometry(globalThis.GeometrySharedConfig.normalizeGeometry(geomSection.raw));
      EngineModel.rebuildEngineGeometry(raw);
      geoEditor.appliedRaw = cloneRawGeometry(raw);
      geoEditor.raw = cloneRawGeometry(raw);
      globalThis.GeometrySharedConfig.saveGeometry(raw);
    }
    if (pipeSection && Array.isArray(pipeSection.points)) {
      geoEditor.appliedPipe = cloneExhaustPipeProfile(setExhaustPipeProfile(pipeSection.points));
      saveExhaustPipeProfile(geoEditor.appliedPipe);
    } else {
      syncExhaustPipeFlangeDiameter();
    }
    geoEditor.lastError = getGeometryProblem() || "";
    resetSimulationForGeometry();
    updateGeometryInfo();
    return geoEditor.lastError ? `геометрия с замечанием: ${geoEditor.lastError}` : "";
  } catch (err) {
    console.error("Не удалось применить геометрию конфига", err);
    EngineModel.rebuildEngineGeometry(prevRaw);
    geoEditor.appliedRaw = prevRaw;
    geoEditor.raw = cloneRawGeometry(prevRaw);
    globalThis.GeometrySharedConfig.saveGeometry(prevRaw);
    geoEditor.appliedPipe = cloneExhaustPipeProfile(setExhaustPipeProfile(prevPipe));
    saveExhaustPipeProfile(geoEditor.appliedPipe);
    resetSimulationForGeometry();
    throw err;
  }
}

function applyConfig(cfg) {
  const s = cfg.sections || {};
  const notes = [];
  // Сначала ползунки (в т.ч. «Упрощённая модель»), затем геометрия — она перезапускает физику.
  for (const def of CONFIG_SECTIONS) {
    if (def.inputs && s[def.id]) applyConfigInputs(s[def.id]);
  }
  if (s.ignition && s.ignition.map && !applyConfigIgnitionMap(s.ignition.map)) notes.push("карта зажигания повреждена — пропущена");
  const parts = s.engine && (s.engine.parts || getLegacyConfigParts(s.engine));
  if (parts) {
    const note = applyConfigParts(parts);
    if (note) notes.push(note);
  }
  if (s.geometry || s.pipe) {
    try {
      const note = applyConfigGeometry(s.geometry, s.pipe);
      if (note) notes.push(note);
    } catch (err) {
      notes.push(`геометрия не применена (${err && err.message ? err.message : err})`);
    }
  }
  if (typeof updateCarbSettingLabels === "function") updateCarbSettingLabels();
  if (typeof saveUserSettingsFromInputs === "function") saveUserSettingsFromInputs();
  return notes;
}

// ───────────── код для обмена ─────────────

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeThroughStream(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/** Конфиг для передачи — без локального id. */
function getShareableConfig(cfg) {
  return { format: CONFIG_FORMAT, version: CONFIG_VERSION, name: cfg.name, createdAt: cfg.createdAt, sections: cfg.sections };
}

async function encodeConfigCode(cfg) {
  const bytes = new TextEncoder().encode(JSON.stringify(getShareableConfig(cfg)));
  if (typeof CompressionStream === "function") {
    try {
      return CONFIG_CODE_PREFIX_DEFLATE + bytesToBase64Url(await pipeThroughStream(bytes, new CompressionStream("deflate-raw")));
    } catch {
      // без сжатия
    }
  }
  return CONFIG_CODE_PREFIX_PLAIN + bytesToBase64Url(bytes);
}

/** Принимает ссылку, код или JSON. Возвращает конфиг или бросает ошибку с понятным текстом. */
async function decodeConfigText(text) {
  let t = String(text || "").trim();
  if (!t) throw new Error("пусто");
  const hashAt = t.indexOf(`#${CONFIG_HASH_KEY}`);
  if (hashAt >= 0) t = t.slice(hashAt + 1 + CONFIG_HASH_KEY.length);
  t = t.replace(/\s+/g, "");
  let json;
  if (t.startsWith("{")) {
    json = String(text).trim();
  } else if (t.startsWith(CONFIG_CODE_PREFIX_DEFLATE)) {
    if (typeof DecompressionStream !== "function") throw new Error("браузер не умеет распаковывать код");
    const bytes = await pipeThroughStream(base64UrlToBytes(t.slice(CONFIG_CODE_PREFIX_DEFLATE.length)), new DecompressionStream("deflate-raw"));
    json = new TextDecoder().decode(bytes);
  } else if (t.startsWith(CONFIG_CODE_PREFIX_PLAIN)) {
    json = new TextDecoder().decode(base64UrlToBytes(t.slice(CONFIG_CODE_PREFIX_PLAIN.length)));
  } else {
    throw new Error("это не код конфига");
  }
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("код повреждён");
  }
  return sanitizeImportedConfig(parsed);
}

function sanitizeImportedConfig(raw) {
  if (!raw || typeof raw !== "object" || raw.format !== CONFIG_FORMAT) throw new Error("это не конфиг двигателя");
  if (Number(raw.version) > CONFIG_VERSION) throw new Error("конфиг из более новой версии симулятора");
  const sections = {};
  for (const def of CONFIG_SECTIONS) {
    const src = raw.sections && raw.sections[def.id];
    if (!src || typeof src !== "object") continue;
    const out = {};
    for (const id of def.inputs || []) {
      const v = src[id];
      if (typeof v === "boolean" || Number.isFinite(v)) out[id] = v;
    }
    if (def.id === "geometry" && src.raw && typeof src.raw === "object") out.raw = globalThis.GeometrySharedConfig.normalizeGeometry(src.raw);
    if (def.id === "pipe") {
      const pts = normalizeExhaustPipeProfile(src.points);
      if (pts) out.points = pts;
    }
    if (def.id === "engine") {
      const parts = src.parts && typeof src.parts === "object" ? src.parts : getLegacyConfigParts(src);
      if (parts) out.parts = normalizeSelection(parts);
    }
    if (def.id === "ignition" && Array.isArray(src.map) && src.map.length === IGNITION_MAP_RPM.length
      && src.map.every(v => Number.isFinite(Number(v)))) {
      out.map = src.map.map(v => clampIgnitionDeg(Number(v)));
    }
    if (Object.keys(out).length) sections[def.id] = out;
  }
  if (!Object.keys(sections).length) throw new Error("в конфиге нет настроек");
  const name = String(raw.name || "").replace(/\s+/g, " ").trim().slice(0, 60) || "Полученный конфиг";
  const createdAt = typeof raw.createdAt === "string" && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : new Date().toISOString();
  return { format: CONFIG_FORMAT, version: CONFIG_VERSION, id: makeConfigId(), name, createdAt, sections };
}

function addImportedConfig(cfg) {
  const list = readConfigs();
  cfg.name = uniqueConfigName(cfg.name, list);
  list.unshift(cfg);
  if (!writeConfigs(list)) throw new Error("не удалось записать в браузер");
  renderConfigList(cfg.id);
  return cfg;
}

function isShareableLocation() {
  return location.protocol === "http:" || location.protocol === "https:";
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ───────────── интерфейс ─────────────

function setConfigStatus(text, kind) {
  const el = configUi.status;
  if (!el) return;
  el.textContent = text;
  el.dataset.kind = kind || "info";
  el.hidden = !text;
  clearTimeout(configUi.statusTimer);
  if (text && kind !== "error") configUi.statusTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

function formatConfigDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function getSelectedConfigSections() {
  return Array.from(document.querySelectorAll("#configSections input[type=checkbox]"))
    .filter(el => el.checked)
    .map(el => el.value);
}

function setSelectedConfigSections(ids) {
  for (const el of document.querySelectorAll("#configSections input[type=checkbox]")) el.checked = ids.includes(el.value);
  syncConfigPresetButtons();
}

function syncConfigPresetButtons() {
  const sel = getSelectedConfigSections().sort().join(",");
  for (const b of document.querySelectorAll("#configPresets button[data-preset]")) {
    b.classList.toggle("active", CONFIG_PRESETS[b.dataset.preset].slice().sort().join(",") === sel);
  }
  const saveBtn = document.getElementById("configSaveBtn");
  if (saveBtn) saveBtn.disabled = sel === "";
}

function renderConfigSectionPicker() {
  const box = document.getElementById("configSections");
  if (!box) return;
  box.innerHTML = "";
  for (const def of CONFIG_SECTIONS) {
    const label = document.createElement("label");
    label.className = "config-section";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = def.id;
    cb.checked = true;
    cb.addEventListener("change", syncConfigPresetButtons);
    const text = document.createElement("span");
    text.className = "config-section-text";
    const b = document.createElement("b");
    b.textContent = def.label;
    const small = document.createElement("small");
    small.textContent = def.hint;
    text.append(b, small);
    label.append(cb, text);
    box.appendChild(label);
  }
  syncConfigPresetButtons();
}

function makeButton(text, title, onClick, cls) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (title) b.title = title;
  if (cls) b.className = cls;
  b.addEventListener("click", onClick);
  return b;
}

function renderConfigList(highlightId) {
  const box = document.getElementById("configList");
  if (!box) return;
  const list = readConfigs();
  box.innerHTML = "";
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "config-empty";
    empty.textContent = "Пока нет сохранённых конфигов.";
    box.appendChild(empty);
    return;
  }
  for (const cfg of list) {
    const card = document.createElement("div");
    card.className = "config-card" + (cfg.id === highlightId ? " fresh" : "");
    const head = document.createElement("div");
    head.className = "config-card-head";
    const name = document.createElement("b");
    name.textContent = cfg.name;
    const date = document.createElement("small");
    date.textContent = formatConfigDate(cfg.createdAt);
    head.append(name, date);
    const chips = document.createElement("div");
    chips.className = "config-chips";
    const ids = Object.keys(cfg.sections);
    const labels = ids.length === CONFIG_SECTIONS.length
      ? ["Все настройки"]
      : CONFIG_SECTIONS.filter(s => ids.includes(s.id)).map(s => s.label);
    for (const l of labels) {
      const chip = document.createElement("span");
      chip.textContent = l;
      chips.appendChild(chip);
    }
    const actions = document.createElement("div");
    actions.className = "settings-buttons config-actions";
    actions.append(
      makeButton("Применить", "Загрузить настройки этого конфига", () => onApplyConfig(cfg.id), "primary"),
      makeButton("Поделиться", "Скопировать ссылку на конфиг", () => onShareConfig(cfg.id)),
      makeButton("Файл", "Скачать конфиг файлом .json", () => onDownloadConfig(cfg.id)),
      makeButton("Перезаписать", "Сохранить в этот конфиг текущие значения тех же разделов", () => onOverwriteConfig(cfg.id)),
      makeButton("✎", "Переименовать", () => onRenameConfig(cfg.id), "config-icon-btn"),
      makeButton("🗑", "Удалить", () => onDeleteConfig(cfg.id), "config-icon-btn danger")
    );
    card.append(head, chips, actions);
    box.appendChild(card);
  }
}

function findConfig(id) {
  return readConfigs().find(c => c.id === id) || null;
}

function onSaveConfig() {
  const ids = getSelectedConfigSections();
  if (!ids.length) {
    setConfigStatus("Отметьте хотя бы один раздел.", "error");
    return;
  }
  const nameInput = document.getElementById("configName");
  const list = readConfigs();
  const defaultName = ids.length === CONFIG_SECTIONS.length ? "Все настройки"
    : CONFIG_SECTIONS.filter(s => ids.includes(s.id)).map(s => s.label).join(" + ");
  const name = uniqueConfigName(nameInput && nameInput.value.trim() ? nameInput.value : defaultName, list);
  const cfg = captureConfig(name, ids);
  list.unshift(cfg);
  if (!writeConfigs(list)) {
    setConfigStatus("Не удалось записать в браузер (хранилище недоступно или переполнено).", "error");
    return;
  }
  if (nameInput) nameInput.value = "";
  renderConfigList(cfg.id);
  const editorNote = geoEditor.active && (ids.includes("geometry") || ids.includes("pipe"))
    ? " Геометрия взята последняя сохранённая — правки открытого редактора не вошли." : "";
  setConfigStatus(`Сохранён «${name}».${editorNote}`, "ok");
}

function onApplyConfig(id) {
  const cfg = findConfig(id);
  if (!cfg) return;
  const notes = applyConfig(cfg);
  const restart = cfg.sections.geometry || cfg.sections.pipe ? " Физика перезапущена под новую геометрию." : "";
  setConfigStatus(`Применён «${cfg.name}».${restart}${notes.length ? ` Внимание: ${notes.join("; ")}.` : ""}`, notes.length ? "error" : "ok");
}

async function onShareConfig(id) {
  const cfg = findConfig(id);
  if (!cfg) return;
  const code = await encodeConfigCode(cfg);
  const text = isShareableLocation() ? `${location.origin}${location.pathname}#${CONFIG_HASH_KEY}${code}` : code;
  const out = document.getElementById("configShareText");
  if (out) {
    out.value = text;
    out.closest(".config-share").hidden = false;
    out.select();
  }
  if (isMobileDevice && typeof navigator.share === "function" && isShareableLocation()) {
    try {
      await navigator.share({ title: `Конфиг «${cfg.name}»`, url: text });
      setConfigStatus("Ссылка отправлена.", "ok");
      return;
    } catch {
      // отменено — остаётся поле с ссылкой
    }
  }
  const what = isShareableLocation() ? "Ссылка" : "Код";
  setConfigStatus(await copyText(text)
    ? `${what} на «${cfg.name}» скопирован${what === "Ссылка" ? "а" : ""} в буфер обмена.`
    : `${what} ниже — скопируйте вручную.`, "ok");
}

function onDownloadConfig(id) {
  const cfg = findConfig(id);
  if (!cfg) return;
  const blob = new Blob([JSON.stringify(getShareableConfig(cfg), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${cfg.name.replace(/[\\/:*?"<>|]+/g, "_")}.twostroke.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function onOverwriteConfig(id) {
  const list = readConfigs();
  const i = list.findIndex(c => c.id === id);
  if (i < 0) return;
  if (!confirm(`Записать в «${list[i].name}» текущие значения (${Object.keys(list[i].sections).length} разд.)?`)) return;
  const fresh = captureConfig(list[i].name, Object.keys(list[i].sections));
  list[i] = { ...list[i], createdAt: fresh.createdAt, sections: fresh.sections };
  writeConfigs(list);
  renderConfigList(id);
  setConfigStatus(`«${list[i].name}» обновлён.`, "ok");
}

function onRenameConfig(id) {
  const list = readConfigs();
  const cfg = list.find(c => c.id === id);
  if (!cfg) return;
  const next = prompt("Новое название конфига", cfg.name);
  if (next === null) return;
  cfg.name = uniqueConfigName(next.replace(/\s+/g, " ").slice(0, 60), list, id);
  writeConfigs(list);
  renderConfigList(id);
}

function onDeleteConfig(id) {
  const list = readConfigs();
  const cfg = list.find(c => c.id === id);
  if (!cfg || !confirm(`Удалить конфиг «${cfg.name}»?`)) return;
  writeConfigs(list.filter(c => c.id !== id));
  renderConfigList();
  setConfigStatus(`«${cfg.name}» удалён.`, "ok");
}

async function onImportConfigText() {
  const ta = document.getElementById("configImportText");
  if (!ta) return;
  try {
    const cfg = addImportedConfig(await decodeConfigText(ta.value));
    ta.value = "";
    setConfigStatus(`Добавлен «${cfg.name}» — нажмите «Применить», чтобы загрузить.`, "ok");
  } catch (err) {
    setConfigStatus(`Не удалось импортировать: ${err.message || err}.`, "error");
  }
}

async function onImportConfigFile(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = "";
  if (!file) return;
  try {
    if (file.size > 512 * 1024) throw new Error("файл слишком большой");
    const cfg = addImportedConfig(await decodeConfigText(await file.text()));
    setConfigStatus(`Добавлен «${cfg.name}» из файла — нажмите «Применить».`, "ok");
  } catch (err) {
    setConfigStatus(`Не удалось прочитать файл: ${err.message || err}.`, "error");
  }
}

/** Конфиг, пришедший по ссылке (#cfg=…): добавить в список и показать вкладку. */
async function importConfigFromLocationHash() {
  const h = location.hash || "";
  if (!h.startsWith(`#${CONFIG_HASH_KEY}`)) return;
  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch {
    // адрес не меняется — не страшно
  }
  const settingsMenu = globalThis.TwostrokeModules?.settingsMenu;
  if (settingsMenu) {
    settingsMenu.selectSettingsTab("configs");
    settingsMenu.setSettingsMenuOpen(true);
  }
  try {
    const cfg = addImportedConfig(await decodeConfigText(h));
    setConfigStatus(`По ссылке получен конфиг «${cfg.name}» — нажмите «Применить», чтобы загрузить.`, "ok");
  } catch (err) {
    setConfigStatus(`Ссылка на конфиг не открылась: ${err.message || err}.`, "error");
  }
}

function initConfigsPane() {
  const pane = document.getElementById("configsGroup");
  if (!pane) return;
  configUi.status = document.getElementById("configStatus");
  renderConfigSectionPicker();
  renderConfigList();
  for (const b of document.querySelectorAll("#configPresets button[data-preset]")) {
    b.addEventListener("click", () => setSelectedConfigSections(CONFIG_PRESETS[b.dataset.preset]));
  }
  const bind = (id, ev, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener(ev, fn);
  };
  bind("configSaveBtn", "click", onSaveConfig);
  bind("configImportBtn", "click", onImportConfigText);
  bind("configImportFileBtn", "click", () => document.getElementById("configImportFile")?.click());
  bind("configImportFile", "change", onImportConfigFile);
  bind("configShareCopyBtn", "click", async () => {
    const out = document.getElementById("configShareText");
    if (!out) return;
    out.select();
    setConfigStatus(await copyText(out.value) ? "Скопировано." : "Выделите и скопируйте вручную.", "ok");
  });
  bind("configName", "keydown", (e) => {
    if (e.key === "Enter") onSaveConfig();
  });
  // Набор текста не должен крутить мотор (K — кик, F — краник, W — газ…).
  for (const el of pane.querySelectorAll("input[type=text], textarea")) {
    for (const ev of ["keydown", "keyup"]) {
      el.addEventListener(ev, (e) => {
        if (e.key !== "Escape") e.stopPropagation();
      });
    }
  }
  importConfigFromLocationHash();
  window.addEventListener("hashchange", importConfigFromLocationHash);
}

initConfigsPane();

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.configs = {
  readConfigs,
  captureConfig,
  applyConfig,
  encodeConfigCode,
  decodeConfigText
};

export { CONFIGS_STORAGE_KEY, CONFIG_CODE_PREFIX_DEFLATE, CONFIG_CODE_PREFIX_PLAIN, CONFIG_FORMAT, CONFIG_HASH_KEY, CONFIG_PRESETS, CONFIG_SECTIONS, CONFIG_VERSION, addImportedConfig, applyConfig, applyConfigGeometry, applyConfigIgnitionMap, applyConfigInputs, base64UrlToBytes, bytesToBase64Url, captureConfig, captureConfigSection, configUi, copyText, decodeConfigText, encodeConfigCode, findConfig, formatConfigDate, getSelectedConfigSections, getShareableConfig, importConfigFromLocationHash, initConfigsPane, isShareableLocation, isValidConfig, makeButton, makeConfigId, onApplyConfig, onDeleteConfig, onDownloadConfig, onImportConfigFile, onImportConfigText, onOverwriteConfig, onRenameConfig, onSaveConfig, onShareConfig, pipeThroughStream, readConfigs, readInputValue, renderConfigList, renderConfigSectionPicker, sanitizeImportedConfig, setConfigStatus, setSelectedConfigSections, syncConfigPresetButtons, uniqueConfigName, writeConfigs };
