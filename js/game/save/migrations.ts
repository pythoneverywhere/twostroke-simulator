/**
 * Версии сохранений профиля и миграции (ТЗ 4.6, Э1.7).
 *
 *  profileFromLegacyStorage — версия 0: старые ключи localStorage (до профиля) → профиль версии 1.
 *    Старые ключи не удаляются (хранилище только читается).
 *  migrateProfile — сохранённый профиль любой известной версии → текущая (цепочка MIGRATIONS).
 *
 * Слой «Игра»: без DOM; хранилище — параметром (KeyValueReader), без часов и случайности.
 */
import { migrateEngineSettings, migrateEngineTune, migrateRiderSetup } from "../../engine-core/tune/engine-tune.ts";
import { engineSettingsFromLegacyStorage } from "../../engine-core/tune/legacy.ts";
import { selectionFromLegacyStorage } from "../../engine-core/parts/build-2t.ts";
import { SLOT_IDS, SLOT_KIND, getPart } from "../../engine-core/parts/catalog-2t.ts";
import { normalizeWearSnapshot } from "../../engine-core/wear-snapshot.ts";
import { type Profile, type TutorialState, SAVE_VERSION, addEngineFromSelection, emptyProfile } from "../profile.ts";
import { WEAR_NODE_IDS, absorbWearSnapshot } from "../inventory.ts";

/** Чтение хранилища (localStorage в браузере, Map в тестах). */
export interface KeyValueReader {
  getItem(key: string): string | null;
}

/** Старые ключи (до профиля), которые переносятся в профиль версии 1. */
export const LEGACY_KEYS = {
  build: "twostroke.engine-build.v1",
  wear: "twostroke.engine-wear.v1",
  engineSettings: "twostroke.engine-settings.v1",
  userSettings: "twostroke.user-settings.v2",
  ignitionMap: "twostroke.ignition-map.v2",
  tutorial: "twostroke.tutorial.v1",
  configs: "twostroke.configs.v1"
} as const;

function readJson(s: KeyValueReader, key: string): unknown {
  try {
    return JSON.parse(s.getItem(key) || "null");
  } catch {
    return null;
  }
}

/** Есть ли что переносить (хоть один старый ключ). */
export function hasLegacySave(s: KeyValueReader): boolean {
  return Object.values(LEGACY_KEYS).some((k) => s.getItem(k) != null);
}

/** Прогресс обучения — как его читает tutorial.js. */
export function normalizeTutorialState(raw: unknown): TutorialState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return { seen: Boolean(r.seen), finished: Boolean(r.finished), chapters: r.chapters && typeof r.chapters === "object" ? (JSON.parse(JSON.stringify(r.chapters)) as Record<string, unknown>) : {} };
}

/**
 * Старые сохранения → профиль версии 1. Тот же мотор, что собрали бы из них старые модули:
 *  набор деталей — engine-build.v1 (или галочка чугунной гильзы в user-settings.v2);
 *  износ — engine-wear.v1 (разбор — общий с wear.js) → экземпляры деталей и узлы мотора;
 *  EngineTune и водитель — engine-settings.v1, иначе user-settings.v2 + ignition-map.v2 (Э1.5);
 *  обучение — tutorial.v1; конфиги — configs.v1 (как есть, формат конфигов мигрирует при чтении).
 * Без сохранений — штатный новый мотор.
 */
export function profileFromLegacyStorage(s: KeyValueReader): Profile {
  let settings = null;
  const stored = readJson(s, LEGACY_KEYS.engineSettings);
  if (stored) {
    try {
      settings = migrateEngineSettings(stored);
    } catch {
      settings = null; // повреждено — как в restoreEngineSettings: старые ключи или по умолчанию
    }
  }
  // Телефон меняет только SimSettings (упрощённая модель) — в профиль они не идут.
  if (!settings) settings = engineSettingsFromLegacyStorage(readJson(s, LEGACY_KEYS.userSettings), readJson(s, LEGACY_KEYS.ignitionMap));

  const p = emptyProfile();
  p.rider = settings.rider;
  const selection = selectionFromLegacyStorage(readJson(s, LEGACY_KEYS.build), readJson(s, LEGACY_KEYS.userSettings));
  const hasWear = s.getItem(LEGACY_KEYS.wear) != null;
  addEngineFromSelection(p, selection, settings.tune, hasWear ? "перенесена из старого сохранения" : "новая, на моторе с начала");
  const wear = normalizeWearSnapshot(readJson(s, LEGACY_KEYS.wear), WEAR_NODE_IDS);
  if (wear) absorbWearSnapshot(p, { ...wear, log: wear.log || [] });
  p.questState.tutorial = normalizeTutorialState(readJson(s, LEGACY_KEYS.tutorial));
  const configs = readJson(s, LEGACY_KEYS.configs);
  p.configs = Array.isArray(configs) ? configs : [];
  return p;
}

/** Миграции сохранённого профиля: MIGRATIONS[v] переводит версию v в v + 1. Пока версия одна. */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

/** Проверка профиля текущей версии: ссылки мотора на экземпляры, виды деталей, поля. */
export function validateProfile(p: Profile): void {
  const fail = (m: string): never => {
    throw new Error(`Профиль повреждён: ${m}`);
  };
  if (p.saveVersion !== SAVE_VERSION) fail(`версия ${String(p.saveVersion)}`);
  if (!Number.isInteger(p.nextUid) || p.nextUid < 1) fail("счётчик экземпляров");
  if (!Number.isInteger(p.nextConfigNo) || p.nextConfigNo < 1) fail("счётчик конфигов");
  if (!Number.isFinite(p.money)) fail("деньги");
  if (!Array.isArray(p.inventory) || !Array.isArray(p.engines) || !p.engines.length) fail("склад или моторы");
  const uids = new Set<string>();
  for (const i of p.inventory) {
    if (!i || typeof i.uid !== "string" || uids.has(i.uid)) fail(`экземпляр ${String(i && i.uid)}`);
    uids.add(i.uid);
    if (!getPart(i.defId)) fail(`деталь «${i.defId}» не из каталога`);
    if (!i.wear || typeof i.wear !== "object" || !Array.isArray(i.damage) || !i.machining || !Array.isArray(i.machining.ops) || !Array.isArray(i.history)) fail(`поля экземпляра ${i.uid}`);
  }
  const used = new Set<string>();
  for (const e of p.engines) {
    for (const slot of SLOT_IDS) {
      const uid = e.slots && e.slots[slot];
      if (!uid || !uids.has(uid)) fail(`мотор ${e.id}: на месте ${slot} нет экземпляра`);
      if (used.has(uid)) fail(`экземпляр ${uid} стоит в двух местах`);
      used.add(uid);
      const inst = p.inventory.find((i) => i.uid === uid);
      if (getPart(inst!.defId)!.kind !== SLOT_KIND[slot]) fail(`мотор ${e.id}: на месте ${slot} деталь не того вида`);
    }
    migrateEngineTune(e.tune);
  }
  if (!p.engines.some((e) => e.id === p.activeEngine)) fail("активный мотор");
  migrateRiderSetup(p.rider);
}

/** Сохранённый профиль (JSON) → профиль текущей версии. Ошибка — если повреждён или новее программы. */
export function migrateProfile(raw: unknown): Profile {
  if (!raw || typeof raw !== "object") throw new Error("Профиль повреждён: не объект");
  let r = raw as Record<string, unknown>;
  let v = Number(r.saveVersion);
  if (!Number.isInteger(v) || v < 1) throw new Error(`Профиль повреждён: версия ${String(r.saveVersion)}`);
  if (v > SAVE_VERSION) throw new Error(`Профиль версии ${v} новее программы (${SAVE_VERSION})`);
  while (v < SAVE_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`Нет миграции профиля с версии ${v}`);
    r = step(r);
    v += 1;
  }
  const p = r as unknown as Profile;
  validateProfile(p);
  return p;
}
