/**
 * Поля панели 2Т, которые до Э1.5 читала физика (env.ts: id → value/checked), и их место в
 * EngineSettings. Отсюда же — значения по умолчанию (= разметка index.html; совпадение проверяет
 * tools/harness/tune-check.mjs) и миграции старых сохранений:
 *  - localStorage «twostroke.user-settings.v2» (значения полей, ревизии _rev 2…5);
 *  - localStorage «twostroke.ignition-map.v2» (карта зажигания);
 *  - конфиги вкладки «Конфиги» версии 1 (разделы с id полей) — config-format.ts.
 * Старое значение проходило через ползунок (input type=range): браузер приводил его к пределам и
 * шагу. Миграция делает то же (sanitizeRange), чтобы мотор получил ровно то, что получал раньше.
 */
import { DEFAULT_IGNITION_MAP, IGNITION_MAP_RPM, clampIgnitionDeg } from "./engine-tune.ts";
import type { Ambient, EngineSettings, EngineTune, RiderSetup, SimSettings } from "./engine-tune.ts";

type Group = "tune" | "ambient" | "rider" | "sim";

/** Поле панели: где лежит в EngineSettings и как его ограничивал ползунок. */
export interface LegacyField {
  id: string;
  group: Group;
  /** Путь внутри объекта группы. */
  path: readonly string[];
  kind: "range" | "checkbox";
  /** Атрибуты ползунка: min, max, step и value (значение по умолчанию) из index.html. */
  min?: number;
  max?: number;
  step?: number;
  value: number | boolean;
}

const r = (id: string, group: Group, path: string[], min: number, max: number, step: number, value: number): LegacyField => ({ id, group, path, kind: "range", min, max, step, value });
const c = (id: string, group: Group, path: string[], value: boolean): LegacyField => ({ id, group, path, kind: "checkbox", value });

export const LEGACY_FIELDS: readonly LegacyField[] = [
  // EngineTune — карбюратор
  r("idleScrew", "tune", ["carb", "idleScrewTurns"], 0, 5, 0.1, 0.8),
  r("airScrew", "tune", ["carb", "airScrewTurns"], 0, 5, 0.125, 1.375),
  r("pilotJet", "tune", ["carb", "pilotJet"], 30, 100, 1, 65),
  r("mainJet", "tune", ["carb", "mainJet"], 120, 240, 2, 178),
  r("mainAirJet", "tune", ["carb", "mainAirJet"], 100, 300, 5, 200),
  r("powerJet", "tune", ["carb", "powerJet"], 0, 130, 5, 95),
  r("needleClip", "tune", ["carb", "needleClip"], 1, 5, 1, 2),
  r("needleD", "tune", ["carb", "needleDMm"], 2.65, 2.85, 0.005, 2.725),
  r("needleTaper", "tune", ["carb", "needleTaperDeg"], 0.4, 1.6, 0.05, 1.35),
  r("cutaway", "tune", ["carb", "cutaway"], 3, 9, 0.5, 7),
  r("floatHeight", "tune", ["carb", "floatHeightMm"], 3, 9, 0.25, 5.5),
  // EngineTune — зажигание (карта — отдельным ключом), зазоры, оборудование
  c("revLimiterOn", "tune", ["ignition", "revLimiterOn"], true),
  r("revLimiterRpm", "tune", ["ignition", "revLimiterRpm"], 8000, 16000, 100, 12000),
  r("pistonClearance", "tune", ["assembly", "pistonClearanceMm"], 0.01, 0.15, 0.005, 0.045),
  r("ringEndGap", "tune", ["assembly", "ringEndGapMm"], 0.04, 0.8, 0.01, 0.2),
  c("electricStarter", "tune", ["electricStarter"], false),
  // Ambient
  r("ambientTemp", "ambient", ["tempC"], -30, 45, 1, 20),
  r("altitude", "ambient", ["altitudeM"], 0, 4000, 100, 0),
  // RiderSetup («throttle» — скорость ручки газа, а не газ: ползунок без step → шаг 1)
  r("riderMass", "rider", ["massKg"], 0, 140, 1, 75),
  r("throttle", "rider", ["throttleRate"], 0, 100, 1, 45),
  r("clutchSpeed", "rider", ["clutchRate"], 0, 100, 1, 50),
  // SimSettings
  r("timeScale", "sim", ["timeScale"], 0, 100, 1, 100),
  r("thermalAccel", "sim", ["thermalAccel"], 1, 10, 1, 1),
  r("wearAccel", "sim", ["wearAccel"], 0, 30, 1, 0),
  c("simplifiedPhysics", "sim", ["simplifiedPhysics"], false)
];

/** На телефоне по умолчанию — упрощённая модель (как user-settings.js, MOBILE_DEFAULT_CHECKED). */
const MOBILE_DEFAULTS: Record<string, boolean> = { simplifiedPhysics: true };

export const LEGACY_FIELD_BY_ID: ReadonlyMap<string, LegacyField> = new Map(LEGACY_FIELDS.map((f) => [f.id, f]));

/* ───────────── Значения по умолчанию ───────────── */

export function defaultEngineSettings({ mobile = false }: { mobile?: boolean } = {}): EngineSettings {
  const s = {
    tune: { v: 1, carb: {}, ignition: { mapDeg: DEFAULT_IGNITION_MAP.slice() }, assembly: {} },
    ambient: { v: 1 },
    rider: { v: 1 },
    sim: { v: 1 }
  } as unknown as EngineSettings;
  for (const f of LEGACY_FIELDS) setField(s, f, mobile && f.id in MOBILE_DEFAULTS ? MOBILE_DEFAULTS[f.id] : f.value);
  return s;
}

export function defaultEngineTune(): EngineTune {
  return defaultEngineSettings().tune;
}
export function defaultAmbient(): Ambient {
  return defaultEngineSettings().ambient;
}
export function defaultRiderSetup(): RiderSetup {
  return defaultEngineSettings().rider;
}
export function defaultSimSettings(opts: { mobile?: boolean } = {}): SimSettings {
  return defaultEngineSettings(opts).sim;
}

/* ───────────── Поле ↔ объект ───────────── */

export function getField(s: EngineSettings, f: LegacyField): number | boolean {
  let o = s[f.group] as unknown as Record<string, unknown>;
  for (let i = 0; i < f.path.length - 1; i += 1) o = o[f.path[i]] as Record<string, unknown>;
  return o[f.path[f.path.length - 1]] as number | boolean;
}

export function setField(s: EngineSettings, f: LegacyField, v: number | boolean): void {
  let o = s[f.group] as unknown as Record<string, unknown>;
  for (let i = 0; i < f.path.length - 1; i += 1) o = o[f.path[i]] as Record<string, unknown>;
  o[f.path[f.path.length - 1]] = v;
}

function decimals(x: number): number {
  const s = String(x);
  const e = s.indexOf("e-");
  if (e >= 0) return Number(s.slice(e + 2));
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
}

/**
 * Значение, которое получил бы ползунок (HTML, «value sanitization» у input type=range): в
 * пределах [min, max], на шаге от min (ровно посередине — вверх). null — не число (ползунок
 * оставил бы прежнее значение).
 */
export function sanitizeRange(f: LegacyField, raw: unknown): number | null {
  if (raw === null || raw === "" || typeof raw === "boolean") return null;
  const v = Number(raw);
  if (!Number.isFinite(v)) return null;
  const min = f.min as number;
  const max = f.max as number;
  const step = f.step as number;
  let x = Math.max(min, Math.min(max, v));
  const k = (x - min) / step;
  if (Math.abs(k - Math.round(k)) > 1e-9) {
    const d = Math.max(decimals(step), decimals(min));
    x = Number((min + Math.floor(k + 0.5) * step).toFixed(d));
    if (x > max) x = Number((x - step).toFixed(d));
  }
  return x;
}

/** Значение поля из старого сохранения (как его восстанавливал user-settings.js) или null. */
export function legacyFieldValue(f: LegacyField, raw: unknown): number | boolean | null {
  if (f.kind === "checkbox") return typeof raw === "boolean" ? raw : null;
  return sanitizeRange(f, raw);
}

/** Карта зажигания из старого ключа ignition-map.v2 (как loadIgnitionMap) или null. */
export function legacyIgnitionMap(raw: unknown): number[] | null {
  if (Array.isArray(raw) && raw.length === IGNITION_MAP_RPM.length && raw.every((v) => Number.isFinite(Number(v)))) {
    return raw.map((v) => clampIgnitionDeg(Number(v)));
  }
  return null;
}

/* ───────────── Старые сохранения localStorage ───────────── */

/** Поля карбюратора, сброшенные ревизией 5 (кроме винта ХХ): номера старой модели к PWK38S отношения не имели. */
const CARB_IDS_REV5 = ["airScrew", "pilotJet", "mainJet", "mainAirJet", "needleClip", "needleD", "needleTaper", "cutaway", "floatHeight", "powerJet"];

/**
 * Ревизии «twostroke.user-settings.v2» (перенесено из user-settings.js без изменения смысла):
 *  rev < 3 — ускорение нагрева сброшено (по умолчанию стало ×1);
 *  rev < 4 — на телефоне сброшен выбор упрощённой модели (новые умолчания для телефона);
 *  rev < 5 — сброшены поля карбюратора, кроме винта ХХ (переход на физическую модель).
 */
export function migrateLegacyUserSettings(saved: unknown, { mobile = false }: { mobile?: boolean } = {}): Record<string, unknown> {
  const s: Record<string, unknown> = saved && typeof saved === "object" && !Array.isArray(saved) ? { ...(saved as Record<string, unknown>) } : {};
  const rev = Number(s._rev) || 2;
  if (rev < 3) {
    delete s.thermalAccel;
    delete s.clutchReleaseSpeed;
  }
  if (rev < 4 && mobile) delete s.simplifiedPhysics;
  if (rev < 5) for (const id of CARB_IDS_REV5) delete s[id];
  s._rev = 5;
  return s;
}

/**
 * EngineSettings из старых ключей localStorage: «twostroke.user-settings.v2» (объект значений
 * полей) и «twostroke.ignition-map.v2» (массив). Нет значения — по умолчанию.
 */
export function engineSettingsFromLegacyStorage(userSettings: unknown, ignitionMap: unknown, { mobile = false }: { mobile?: boolean } = {}): EngineSettings {
  const s = defaultEngineSettings({ mobile });
  const saved = migrateLegacyUserSettings(userSettings, { mobile });
  for (const f of LEGACY_FIELDS) {
    if (!(f.id in saved)) continue;
    const v = legacyFieldValue(f, saved[f.id]);
    if (v !== null) setField(s, f, v);
  }
  const map = legacyIgnitionMap(ignitionMap);
  if (map) s.tune.ignition.mapDeg = map;
  return s;
}

/**
 * EngineSettings из значений полей панели { id: value } (строки — value, булевы — checked), как
 * их принимал EngineCore.init до Э1.5. Поля, которых нет, — по умолчанию.
 */
export function engineSettingsFromPanelValues(values: Record<string, unknown>, base: EngineSettings = defaultEngineSettings()): EngineSettings {
  const s = JSON.parse(JSON.stringify(base)) as EngineSettings;
  for (const f of LEGACY_FIELDS) {
    if (!(f.id in values)) continue;
    const raw = values[f.id];
    const v = f.kind === "checkbox" ? (typeof raw === "boolean" ? raw : null) : raw === null || raw === "" ? null : Number(raw);
    if (v !== null && (typeof v === "boolean" || Number.isFinite(v))) setField(s, f, v);
  }
  return s;
}
