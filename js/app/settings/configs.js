import { isMobileDevice } from "../core.js";
import { saveUserSettingsFromInputs, updateCarbSettingLabels } from "./user-settings.js";
import { applyEngineSettings, getEngineSettings } from "../../ui/settings/engine-settings.ts";
import { CONFIG_CODE_PREFIX_DEFLATE, CONFIG_CODE_PREFIX_PLAIN, CONFIG_FORMAT, CONFIG_HASH_KEY, CONFIG_VERSION, applyConfigToSettings, decodeConfigText as decodeConfigCode, encodeConfigCode, migrateConfig } from "../../engine-core/tune/config-format.ts";
import { defaultEngineSettings } from "../../engine-core/tune/legacy.ts";
import { drawIgnitionMap } from "./ignition-map.js";
import { EXHAUST_PIPE_PROFILES, cloneExhaustPipeProfile, normalizeExhaustPipeProfile, saveExhaustPipeProfile, setExhaustPipeProfile, syncExhaustPipeFlangeDiameter } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { exitGeometryEditor, getGeometryProblem, resetSimulationForGeometry, updateGeometryInfo } from "../editor/geometry-editor.js";
import { cloneRawGeometry, geoEditor } from "../editor/editor-state.js";
import { EngineModel } from "../../engine-core/geometry/engine-model.js";
import { engine } from "../../engine-core/two-stroke/engine-state.ts";
import { engineSelection } from "../../engine-core/parts/engine-build.ts";
import { normalizeSelection } from "../../engine-core/parts/build-2t.ts";
import { SLOT_IDS } from "../../engine-core/parts/catalog-2t.ts";
import { getSavedConfigs, newConfigId, setSavedConfigs, swapSlotPart } from "../../ui/profile/profile-store.ts";
import { onEnginePartsReplaced } from "../assembly/engine-assembly.js";
import { requestScreen } from "../../ui/screens/screen-state.ts";

/**
 * Конфиги: именованные снимки настроек (экран «Гараж», js/ui/screens/garage.ts; до Э1.9 — вкладка стенда).
 * При сохранении пользователь выбирает разделы — всё, только геометрию, только карбюратор и т.д.
 * Конфиг применяется на месте (без перезагрузки): настройки мотора (EngineSettings) уходят в ядро
 * и в поля, карта зажигания перерисовывается, геометрия и резонатор пересобираются тем же путём,
 * что и «Сохранить» в редакторе.
 * Формат (версия 2) и код для обмена — engine-core/tune/config-format.ts; конфиги версии 1 (поля
 * панели по id) переводятся в v2 при чтении — из списка, ссылки, кода и файла.
 * Поделиться — ссылка/код (JSON → deflate → base64url) или файл .json; импорт — из ссылки, кода или файла.
 */
const CONFIGS_STORAGE_KEY = "twostroke.configs.v1";

// Разделы конфига: какие куски EngineSettings в них входят (capture); special — данные вне настроек мотора.
const CONFIG_SECTIONS = [
  { id: "geometry", label: "Геометрия двигателя", hint: "цилиндр, ход, шатун, окна, каналы, картер", special: true },
  { id: "pipe", label: "Резонатор", hint: "профиль выхлопной трубы", special: true },
  { id: "carb", label: "Карбюратор", hint: "винты, жиклёры, игла, срез, поплавок", capture: (s) => ({ tune: { carb: s.tune.carb } }) },
  { id: "ignition", label: "Зажигание", hint: "карта опережения, отсечка", capture: (s) => ({ tune: { ignition: s.tune.ignition } }) },
  { id: "engine", label: "Детали двигателя", hint: "детали из каталога, зазоры", special: true, capture: (s) => ({ tune: { assembly: s.tune.assembly } }) },
  { id: "model", label: "Мотоцикл", hint: "масса гонщика", capture: (s) => ({ rider: { massKg: s.rider.massKg } }) },
  { id: "environment", label: "Температура", hint: "воздух, высота, ускорение нагрева", capture: (s) => ({ ambient: { tempC: s.ambient.tempC, altitudeM: s.ambient.altitudeM }, sim: { thermalAccel: s.sim.thermalAccel } }) },
  { id: "controls", label: "Управление и звук", hint: "газ, сцепление, громкость", capture: (s) => ({ rider: { throttleRate: s.rider.throttleRate, clutchRate: s.rider.clutchRate } }) },
  { id: "physics", label: "Физика", hint: "упрощённая физика", capture: (s) => ({ sim: { simplifiedPhysics: s.sim.simplifiedPhysics } }) }
];

const CONFIG_PRESETS = {
  all: CONFIG_SECTIONS.map(s => s.id),
  geometry: ["geometry", "pipe"],
  tune: ["carb", "ignition", "engine"],
  none: []
};

const configUi = { status: null, statusTimer: 0 };

// ───────────── хранилище ─────────────

/** Список конфигов; версии 1 переводятся в v2 (в хранилище — при следующей записи списка). */
function readConfigs() {
  try {
    // Список — в профиле игрока (Э1.7); старый ключ CONFIGS_STORAGE_KEY перенесён туда и не пишется.
    const raw = getSavedConfigs();
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const c of raw) {
      try {
        const cfg = migrateConfig(c);
        if (isValidConfig(cfg)) out.push(cfg);
      } catch {
        // не конфиг — пропускаем
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeConfigs(list) {
  try {
    setSavedConfigs(list);
    return true;
  } catch {
    return false;
  }
}

function isValidConfig(c) {
  return Boolean(c) && typeof c === "object" && c.sections && typeof c.sections === "object"
    && Object.keys(c.sections).some(k => CONFIG_SECTIONS.some(s => s.id === k));
}

/** id конфига — счётчик профиля игрока (Э1.7: в профиле нет настоящего времени и случайности). */
function makeConfigId() {
  return newConfigId();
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

function captureConfigSection(id) {
  const def = CONFIG_SECTIONS.find(s => s.id === id);
  if (!def) return null;
  const out = def.capture ? JSON.parse(JSON.stringify(def.capture(getEngineSettings()))) : {};
  if (id === "geometry") {
    // Применённая геометрия (несохранённые правки открытого редактора не попадают).
    out.raw = cloneRawGeometry(geoEditor.appliedRaw);
  } else if (id === "pipe") {
    out.points = cloneExhaustPipeProfile(geoEditor.appliedPipe || EXHAUST_PIPE_PROFILES.expansion);
  } else if (id === "engine") {
    out.parts = { ...engineSelection };
  } else if (id === "controls") {
    const vol = Number(document.getElementById("masterVolume")?.value);
    if (Number.isFinite(vol)) out.ui = { masterVolume: vol };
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
    // Дата создания не пишется (профиль без настоящего времени); у старых конфигов она осталась.
    createdAt: "",
    sections
  };
}

// ───────────── применение ─────────────

/** Громкость из конфига — в поле (настройка интерфейса, не мотора). */
function applyConfigUi(ui) {
  const v = Number(ui && ui.masterVolume);
  const el = document.getElementById("masterVolume");
  if (!el || !Number.isFinite(v)) return;
  el.value = String(v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Конфиги до каталога деталей: галочка «чугунная гильза» = такой цилиндр и поршень со вставками. */
function getLegacyConfigParts(engineSection) {
  if (!engineSection || engineSection.ironLiner !== true) return null;
  return { ...engineSelection, cylinder: "cyl-iron", piston: "piston-strut" };
}

/**
 * Детали из каталога: как замена на верстаке, но сразу все (только на заглушенном моторе).
 * Каждая — новая (как до экземпляров); снятые уходят на склад профиля со своим износом.
 */
function applyConfigParts(parts) {
  const sel = normalizeSelection(parts);
  const changed = SLOT_IDS.filter((slot) => engineSelection[slot] !== sel[slot]);
  if (!changed.length) return "";
  if (engine.rpm > 40) return "детали не заменены — сначала заглушите двигатель";
  for (const slot of changed) {
    const r = swapSlotPart(slot, { newDefId: sel[slot] });
    if (!r.ok) return `деталь на месте ${slot} не заменена: ${r.error}`;
  }
  onEnginePartsReplaced(changed);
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
  // Сначала настройки мотора (в т.ч. «Упрощённая физика»), затем геометрия — она перезапускает физику.
  try {
    applyEngineSettings(applyConfigToSettings(getEngineSettings(), s));
  } catch (err) {
    notes.push(`настройки мотора не применены (${err && err.message ? err.message : err})`);
  }
  if (s.controls && s.controls.ui) applyConfigUi(s.controls.ui);
  drawIgnitionMap();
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
  saveUserSettingsFromInputs();
  updateCarbSettingLabels();
  return notes;
}

// ───────────── код для обмена ─────────────

/** Конфиг для передачи — без локального id. */
function getShareableConfig(cfg) {
  return { format: CONFIG_FORMAT, version: CONFIG_VERSION, name: cfg.name, createdAt: cfg.createdAt, sections: cfg.sections };
}

/** Принимает ссылку, код или JSON. Возвращает конфиг (v2) или бросает ошибку с понятным текстом. */
async function decodeConfigText(text) {
  return sanitizeImportedConfig(await decodeConfigCode(text));
}

function sanitizeImportedConfig(raw) {
  const cfg = migrateConfig(raw);
  const sections = {};
  for (const def of CONFIG_SECTIONS) {
    const src = cfg.sections[def.id];
    if (!src || typeof src !== "object") continue;
    const out = {};
    for (const g of ["tune", "ambient", "rider", "sim"]) {
      if (src[g] && typeof src[g] === "object") out[g] = src[g];
    }
    if (def.id === "controls" && src.ui && Number.isFinite(Number(src.ui.masterVolume))) out.ui = { masterVolume: Number(src.ui.masterVolume) };
    if (def.id === "geometry" && src.raw && typeof src.raw === "object") out.raw = globalThis.GeometrySharedConfig.normalizeGeometry(src.raw);
    if (def.id === "pipe") {
      const pts = normalizeExhaustPipeProfile(src.points);
      if (pts) out.points = pts;
    }
    if (def.id === "engine") {
      const parts = src.parts && typeof src.parts === "object" ? src.parts : getLegacyConfigParts(src);
      if (parts) out.parts = normalizeSelection(parts);
    }
    if (Object.keys(out).length) sections[def.id] = out;
  }
  if (!Object.keys(sections).length) throw new Error("в конфиге нет настроек");
  // Куски настроек мотора должны ложиться на EngineSettings (типы, длина карты): иначе — ошибка.
  try {
    applyConfigToSettings(defaultEngineSettings(), sections);
  } catch (err) {
    throw new Error(`конфиг повреждён: ${err && err.message ? err.message : err}`);
  }
  const name = String(cfg.name || "").replace(/\s+/g, " ").trim().slice(0, 60) || "Полученный конфиг";
  const createdAt = typeof cfg.createdAt === "string" && !Number.isNaN(Date.parse(cfg.createdAt)) ? cfg.createdAt : "";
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
  if (!iso) return "";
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

/** Конфиг, пришедший по ссылке (#cfg=…): добавить в список и открыть гараж. */
async function importConfigFromLocationHash() {
  const h = location.hash || "";
  if (!h.startsWith(`#${CONFIG_HASH_KEY}`)) return;
  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch {
    // адрес не меняется — не страшно
  }
  // Конфиги — в гараже (Э1.9): переход записью в адрес, маршрутизатор ловит hashchange.
  requestScreen("garage");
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

export { CONFIGS_STORAGE_KEY, CONFIG_CODE_PREFIX_DEFLATE, CONFIG_CODE_PREFIX_PLAIN, CONFIG_FORMAT, CONFIG_HASH_KEY, CONFIG_PRESETS, CONFIG_SECTIONS, CONFIG_VERSION, addImportedConfig, applyConfig, applyConfigGeometry, applyConfigUi, captureConfig, captureConfigSection, configUi, copyText, decodeConfigText, encodeConfigCode, findConfig, formatConfigDate, getSelectedConfigSections, getShareableConfig, importConfigFromLocationHash, initConfigsPane, isShareableLocation, isValidConfig, makeButton, makeConfigId, onApplyConfig, onDeleteConfig, onDownloadConfig, onImportConfigFile, onImportConfigText, onOverwriteConfig, onRenameConfig, onSaveConfig, onShareConfig, readConfigs, renderConfigList, renderConfigSectionPicker, sanitizeImportedConfig, setConfigStatus, setSelectedConfigSections, syncConfigPresetButtons, uniqueConfigName, writeConfigs };
