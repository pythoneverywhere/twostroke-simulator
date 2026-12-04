/**
 * Настройки мотора в интерфейсе (ТЗ Э1.5): поля панели и редактор карты зажигания пишут в объект
 * EngineSettings (регулировки, условия, водитель, симуляция), объект уходит в ядро
 * (EngineCore.configure) и сохраняется в localStorage. Физика полей не читает.
 *
 * Хранение: «twostroke.engine-settings.v1» — EngineSettings (у каждого объекта своя версия v).
 * Если ключа нет — настройки собираются из старых сохранений (user-settings.v2 и ignition-map.v2,
 * engine-core/tune/legacy.ts); старые ключи не удаляются.
 * Потом настройки переедут в профиль (Э1.7).
 */
import { REG } from "../../app/registry.ts";
import { setCoreSettings } from "../../engine-core/env.ts";
import { cloneEngineSettings, migrateEngineSettings } from "../../engine-core/tune/engine-tune.ts";
import type { EngineConfigPatch, EngineSettings } from "../../engine-core/tune/engine-tune.ts";
import { LEGACY_FIELDS, LEGACY_FIELD_BY_ID, defaultEngineSettings, engineSettingsFromLegacyStorage, getField, setField } from "../../engine-core/tune/legacy.ts";
import type { LegacyField } from "../../engine-core/tune/legacy.ts";

export const ENGINE_SETTINGS_STORAGE_KEY = "twostroke.engine-settings.v1";
const LEGACY_USER_SETTINGS_KEY = "twostroke.user-settings.v2";
const LEGACY_IGNITION_MAP_KEY = "twostroke.ignition-map.v2";

let current: EngineSettings = defaultEngineSettings();
let listening = false;

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

/**
 * Поля, которые не переживают перезагрузку (как до Э1.5: у них нет data-persist) — после запуска
 * значение из разметки. Скорость времени: замедление — режим просмотра, а не настройка.
 */
const NOT_RESTORED = ["timeScale"];

function save(): void {
  try {
    localStorage.setItem(ENGINE_SETTINGS_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // хранилище недоступно — настройки живут до перезагрузки
  }
}

/** В ядро сцены (основной поток); до его создания — прямо в окружение ядра. */
function pushToCore(patch: EngineConfigPatch): void {
  const core = (REG as unknown as { engineCore?: { configure(p: EngineConfigPatch): void } }).engineCore;
  if (core) core.configure(patch);
  else setCoreSettings(patch);
}

function input(f: LegacyField): HTMLInputElement | null {
  return document.getElementById(f.id) as HTMLInputElement | null;
}

/** Значение поля интерфейса (null — поля нет или в нём не число). */
function readInput(f: LegacyField): number | boolean | null {
  const el = input(f);
  if (!el) return null;
  if (f.kind === "checkbox") return el.checked;
  if (el.value === "") return null;
  const v = Number(el.value);
  return Number.isFinite(v) ? v : null;
}

/** Объект → поля. Возвращает поля, значение которых поменялось. */
function writeInputs(s: EngineSettings): HTMLInputElement[] {
  const changed: HTMLInputElement[] = [];
  for (const f of LEGACY_FIELDS) {
    const el = input(f);
    if (!el) continue;
    const v = getField(s, f);
    if (f.kind === "checkbox") {
      if (el.checked !== Boolean(v)) changed.push(el);
      el.checked = Boolean(v);
    } else {
      if (el.value !== String(v)) changed.push(el);
      el.value = String(v);
    }
  }
  return changed;
}

/** Какие объекты отличаются (сравнение JSON). */
function diff(a: EngineSettings, b: EngineSettings): EngineConfigPatch {
  const out: EngineConfigPatch = {};
  for (const g of ["tune", "ambient", "rider", "sim"] as const) {
    if (JSON.stringify(a[g]) !== JSON.stringify(b[g])) (out as Record<string, unknown>)[g] = b[g];
  }
  return out;
}

function commit(next: EngineSettings): void {
  const patch = diff(current, next);
  current = next;
  if (Object.keys(patch).length) pushToCore(patch);
  save();
}

/** Поля → объект → ядро. Вызывать после любого изменения полей (в т.ч. программного). */
export function syncEngineSettingsFromFields(): void {
  const next = cloneEngineSettings(current);
  for (const f of LEGACY_FIELDS) {
    const v = readInput(f);
    if (v !== null) setField(next, f, v);
  }
  commit(next);
}

/** Применить настройки целиком (конфиг, сброс): объект → поля → ядро. */
export function applyEngineSettings(s: EngineSettings): void {
  const next = migrateEngineSettings(s);
  const changed = writeInputs(next);
  commit(next);
  // Ползунок мог привести значение к своим пределам и шагу — объект берёт то, что в поле.
  syncEngineSettingsFromFields();
  // Подписи, вкладки и 4Т (fs-mode.js) узнают об изменении, как при движении ползунка.
  for (const el of changed) el.dispatchEvent(new Event(el.type === "checkbox" ? "change" : "input", { bubbles: true }));
}

/** Новая карта зажигания (редактор на графике). persist: false — во время перетаскивания. */
export function setIgnitionMap(mapDeg: readonly number[], { persist = true }: { persist?: boolean } = {}): void {
  const next = cloneEngineSettings(current);
  next.tune.ignition.mapDeg = mapDeg.slice();
  const patch = diff(current, next);
  current = next;
  if (Object.keys(patch).length) pushToCore(patch);
  if (persist) save();
}

/** Текущие настройки интерфейса (копия). */
export function getEngineSettings(): EngineSettings {
  return cloneEngineSettings(current);
}

/** Поле панели, которое хранится в EngineSettings (а не в настройках интерфейса). */
export function isEngineSettingsField(id: string): boolean {
  return LEGACY_FIELD_BY_ID.has(id);
}

/**
 * Запуск: настройки из хранилища (или из старых сохранений) → поля → ядро. Поля потом пишут в
 * объект сами (слушатель на документе, в фазе захвата — раньше подписей и сохранения UI).
 */
export function restoreEngineSettings({ mobile = false }: { mobile?: boolean } = {}): void {
  let s: EngineSettings | null = null;
  const stored = readJson(ENGINE_SETTINGS_STORAGE_KEY);
  if (stored) {
    try {
      s = migrateEngineSettings(stored);
    } catch (err) {
      console.error("Сохранённые настройки мотора повреждены — берутся старые сохранения или по умолчанию", err);
    }
  }
  if (!s) s = engineSettingsFromLegacyStorage(readJson(LEGACY_USER_SETTINGS_KEY), readJson(LEGACY_IGNITION_MAP_KEY), { mobile });
  for (const id of NOT_RESTORED) {
    const f = LEGACY_FIELD_BY_ID.get(id);
    if (f) setField(s, f, f.value);
  }
  current = cloneEngineSettings(s);
  writeInputs(s);
  pushToCore({ tune: s.tune, ambient: s.ambient, rider: s.rider, sim: s.sim });
  syncEngineSettingsFromFields();
  if (!listening) {
    listening = true;
    const onField = (event: Event): void => {
      const t = event.target as HTMLElement | null;
      if (t && t.id && LEGACY_FIELD_BY_ID.has(t.id)) syncEngineSettingsFromFields();
    };
    document.addEventListener("input", onField, true);
    document.addEventListener("change", onField, true);
  }
}
