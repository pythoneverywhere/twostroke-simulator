/**
 * Формат конфигов вкладки «Конфиги» (именованные снимки настроек) и код для обмена — без DOM.
 *
 * Версия 1 (до Э1.5): разделы хранили значения полей панели по их id ({ mainJet: 178, … }) и
 * карту зажигания (ignition.map). Версия 2: разделы хранят куски EngineSettings —
 * { tune: { carb: {…} } }, { ambient: {…}, sim: {…} }, … — плюс данные вне настроек мотора
 * (детали, геометрия, резонатор, громкость). Конфиги v1 (из списка, ссылки, кода, файла)
 * переводятся в v2 при чтении: migrateConfig.
 *
 * Код для обмена: JSON → deflate-raw → base64url с префиксом TSC1. (или TSC0. без сжатия).
 */
import { LEGACY_FIELD_BY_ID, legacyFieldValue, legacyIgnitionMap } from "./legacy.ts";
import { migrateEngineSettings } from "./engine-tune.ts";
import type { EngineSettings } from "./engine-tune.ts";

export const CONFIG_FORMAT = "twostroke.config";
export const CONFIG_VERSION = 2;
export const CONFIG_CODE_PREFIX_DEFLATE = "TSC1.";
export const CONFIG_CODE_PREFIX_PLAIN = "TSC0.";
export const CONFIG_HASH_KEY = "cfg=";

type Json = Record<string, unknown>;

/** Раздел конфига v2: куски настроек (частично) и данные вне EngineSettings. */
export interface ConfigSection {
  tune?: Json;
  ambient?: Json;
  rider?: Json;
  sim?: Json;
  /** Настройки интерфейса (не физика): громкость. */
  ui?: { masterVolume?: number };
  /** Детали из каталога (раздел engine); ironLiner — конфиги до каталога деталей. */
  parts?: Json;
  ironLiner?: boolean;
  /** Геометрия (раздел geometry) и профиль резонатора (раздел pipe). */
  raw?: Json;
  points?: unknown[];
}

export interface ConfigV2 {
  format: typeof CONFIG_FORMAT;
  version: 2;
  id?: string;
  name: string;
  createdAt: string;
  sections: Record<string, ConfigSection>;
}

function isObj(x: unknown): x is Json {
  return Boolean(x) && typeof x === "object" && !Array.isArray(x);
}

/** Положить значение по пути group.path… в раздел (создавая вложенные объекты). */
function put(section: ConfigSection, group: string, path: readonly string[], v: unknown): void {
  let o = ((section as Json)[group] ||= {}) as Json;
  for (let i = 0; i < path.length - 1; i += 1) o = (o[path[i]] ||= {}) as Json;
  o[path[path.length - 1]] = v;
}

/** Раздел v1 → v2. Значения — как их применял ползунок (configs.js v1: applyConfigInputs). */
function sectionV1toV2(id: string, src: Json): ConfigSection {
  const out: ConfigSection = {};
  for (const [key, v] of Object.entries(src)) {
    const f = LEGACY_FIELD_BY_ID.get(key);
    if (f) {
      const val = legacyFieldValue(f, v);
      if (val !== null) put(out, f.group, f.path, val);
    } else if (key === "masterVolume" && Number.isFinite(Number(v)) && typeof v !== "boolean") {
      out.ui = { masterVolume: Number(v) };
    }
  }
  if (id === "ignition" && src.map !== undefined) {
    const map = legacyIgnitionMap(src.map);
    if (map) put(out, "tune", ["ignition", "mapDeg"], map);
  }
  if (id === "engine") {
    if (isObj(src.parts)) out.parts = src.parts;
    if (src.ironLiner === true) out.ironLiner = true;
  }
  if (id === "geometry" && isObj(src.raw)) out.raw = src.raw;
  if (id === "pipe" && Array.isArray(src.points)) out.points = src.points;
  return out;
}

/**
 * Конфиг любой известной версии → v2. Не конфиг или версия новее — исключение с понятным текстом.
 * Разделы не проверяются на смысл (геометрию, детали проверяет приложение), только переводятся.
 */
export function migrateConfig(raw: unknown): ConfigV2 {
  if (!isObj(raw) || raw.format !== CONFIG_FORMAT) throw new Error("это не конфиг двигателя");
  const version = Number(raw.version) || 1;
  if (version > CONFIG_VERSION) throw new Error("конфиг из более новой версии симулятора");
  const sections: Record<string, ConfigSection> = {};
  const src = isObj(raw.sections) ? raw.sections : {};
  for (const [id, s] of Object.entries(src)) {
    if (!isObj(s)) continue;
    sections[id] = version === 1 ? sectionV1toV2(id, s) : (JSON.parse(JSON.stringify(s)) as ConfigSection);
  }
  const out: ConfigV2 = {
    format: CONFIG_FORMAT,
    version: 2,
    name: typeof raw.name === "string" ? raw.name : "",
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    sections
  };
  if (typeof raw.id === "string") out.id = raw.id;
  return out;
}

function deepMerge(base: Json, patch: Json): void {
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && isObj(base[k])) deepMerge(base[k] as Json, v);
    else if (k in base) base[k] = Array.isArray(v) ? v.slice() : v;
  }
}

/**
 * Настройки с применёнными разделами конфига: куски tune / ambient / rider / sim ложатся поверх
 * base. Ключи, которых нет в формате, пропускаются; результат проверяется (migrateEngineSettings)
 * — ошибка типа в конфиге даёт исключение, а не испорченный мотор.
 */
export function applyConfigToSettings(base: EngineSettings, sections: Record<string, ConfigSection>): EngineSettings {
  const s = JSON.parse(JSON.stringify(base)) as Json;
  for (const sec of Object.values(sections)) {
    for (const g of ["tune", "ambient", "rider", "sim"] as const) {
      const part = sec[g];
      if (isObj(part)) deepMerge(s[g] as Json, part);
    }
  }
  return migrateEngineSettings(s);
}

/* ───────────── Код для обмена ───────────── */

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeThroughStream(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const res = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>));
  return new Uint8Array(await res.arrayBuffer());
}

/** Объект → код TSC1. (сжатый) или TSC0. (если сжатие недоступно). */
export async function encodeConfigCode(cfg: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(cfg));
  if (typeof CompressionStream === "function") {
    try {
      return CONFIG_CODE_PREFIX_DEFLATE + bytesToBase64Url(await pipeThroughStream(bytes, new CompressionStream("deflate-raw")));
    } catch {
      // без сжатия
    }
  }
  return CONFIG_CODE_PREFIX_PLAIN + bytesToBase64Url(bytes);
}

/** Ссылка (…#cfg=код), код или JSON → разобранный объект (ещё не проверенный: migrateConfig). */
export async function decodeConfigText(text: string): Promise<unknown> {
  let t = String(text || "").trim();
  if (!t) throw new Error("пусто");
  const hashAt = t.indexOf(`#${CONFIG_HASH_KEY}`);
  if (hashAt >= 0) t = t.slice(hashAt + 1 + CONFIG_HASH_KEY.length);
  t = t.replace(/\s+/g, "");
  let json: string;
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
  try {
    return JSON.parse(json);
  } catch {
    throw new Error("код повреждён");
  }
}
