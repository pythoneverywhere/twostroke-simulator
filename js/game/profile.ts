/**
 * Профиль игрока (ТЗ 4.6, Э1.7): деньги, детали, моторы, водитель, технологии, задания, статистика.
 *
 * Слой «Игра»: только JSON, без DOM, без часов и случайности — один и тот же ход игры даёт один и
 * тот же профиль (его потом пересчитывает сервер, Э9). Хранение и миграции — game/save/.
 *
 * Чего в профиле нет: условий (Ambient — у трассы), настроек симуляции (SimSettings) и вида —
 * это настройки устройства, а не игрока (хранит интерфейс, ui/profile/profile-store.ts).
 */
import type { RiderSetup, EngineTune } from "../engine-core/tune/engine-tune.ts";
import { defaultEngineTune, defaultRiderSetup } from "../engine-core/tune/legacy.ts";
import type { SlotId } from "../engine-core/parts/part-types.ts";
import { SLOT_IDS, STOCK_SELECTION_2T } from "../engine-core/parts/catalog-2t.ts";
import { type PartInstance, type WearNodeState, formatHours, makeInstance } from "./parts-instances.ts";

export const SAVE_VERSION = 1;

/** Запись журнала поломок мотора (как в wear.js, но без настоящего времени: h — моточасы). */
export interface EngineLogEntry {
  text: string;
  h: number;
}

/** Мотор игрока: собранный или полусобранный (места → экземпляры деталей) и его настройки. */
export interface EngineBuildSave {
  id: string;
  platform: "yz125";
  name: string;
  /** Место → uid экземпляра из profile.inventory. */
  slots: Record<SlotId, string>;
  tune: EngineTune;
  /**
   * Узлы износа без детали (до Э2: прокладка ГБЦ gasket, сцепление clutch) — остаются с мотором.
   */
  unitWear: Record<string, WearNodeState>;
  /**
   * Узлы двух мест (main — подшипники L/R, seals — сальники L/R): какое состояние узла сейчас у
   * мотора. Экземпляры хранят каждый своё; это — то, что видит физика, пока детали стоят
   * (чтобы сохранение и загрузка давали износ бит в бит). Пересчитывается при замене детали.
   */
  pairedWear: Record<string, WearNodeState>;
  /** Наработка мотора, ч (с ускорением износа; engineWear.hours). */
  hours: number;
  log: EngineLogEntry[];
}

export interface TutorialState {
  seen: boolean;
  finished: boolean;
  chapters: Record<string, unknown>;
}

export interface QuestState {
  tutorial: TutorialState | null;
}

export interface Profile {
  saveVersion: typeof SAVE_VERSION;
  /** Следующий номер экземпляра детали (uid = "p" + номер). */
  nextUid: number;
  /** Следующий номер сохранённого конфига (id = "c" + номер) — вместо времени и случайности. */
  nextConfigNo: number;
  money: number;
  /** Все экземпляры игрока: и на складе, и на моторах (на каком — видно по engines[].slots). */
  inventory: PartInstance[];
  engines: EngineBuildSave[];
  activeEngine: string;
  rider: RiderSetup;
  techs: string[];
  questState: QuestState;
  stats: Record<string, number>;
  /** Сохранённые конфиги вкладки «Конфиги» (формат v2, engine-core/tune/config-format.ts). */
  configs: unknown[];
}

/** Выдать следующий uid (счётчик профиля). */
export function nextUid(p: Profile): string {
  const uid = `p${p.nextUid}`;
  p.nextUid += 1;
  return uid;
}

/** id нового сохранённого конфига (счётчик профиля). */
export function nextConfigId(p: Profile): string {
  const id = `c${p.nextConfigNo}`;
  p.nextConfigNo += 1;
  return id;
}

/** Новый экземпляр детали в профиле (на склад). */
export function addNewInstance(p: Profile, defId: string, history: string[]): PartInstance {
  const inst = makeInstance(nextUid(p), defId, history);
  p.inventory.push(inst);
  return inst;
}

export function findInstance(p: Profile, uid: string): PartInstance | null {
  return p.inventory.find((i) => i.uid === uid) || null;
}

export function getEngine(p: Profile, id: string = p.activeEngine): EngineBuildSave {
  const e = p.engines.find((x) => x.id === id);
  if (!e) throw new Error(`Профиль: нет мотора «${id}»`);
  return e;
}

/** Где стоит экземпляр: мотор и место, или null — на складе. */
export function whereInstalled(p: Profile, uid: string): { engine: EngineBuildSave; slot: SlotId } | null {
  for (const e of p.engines) {
    for (const slot of SLOT_IDS) if (e.slots[slot] === uid) return { engine: e, slot };
  }
  return null;
}

/** Экземпляры на складе (не стоят ни на одном моторе). */
export function storedInstances(p: Profile): PartInstance[] {
  const used = new Set<string>();
  for (const e of p.engines) for (const slot of SLOT_IDS) used.add(e.slots[slot]);
  return p.inventory.filter((i) => !used.has(i.uid));
}

/** Пустой профиль без моторов. */
export function emptyProfile(): Profile {
  return {
    saveVersion: SAVE_VERSION,
    nextUid: 1,
    nextConfigNo: 1,
    money: 0,
    inventory: [],
    engines: [],
    activeEngine: "",
    rider: defaultRiderSetup(),
    techs: [],
    questState: { tutorial: null },
    stats: {},
    configs: []
  };
}

/**
 * Мотор из набора деталей каталога: по экземпляру на место (в порядке SLOT_IDS — uid
 * детерминированы), все узлы новые. selection — место → id детали каталога.
 */
export function addEngineFromSelection(p: Profile, selection: Record<SlotId, string>, tune: EngineTune, note = "новая, на моторе с начала", name = "YZ125"): EngineBuildSave {
  const id = `e${p.engines.length + 1}`;
  const slots = {} as Record<SlotId, string>;
  for (const slot of SLOT_IDS) {
    slots[slot] = addNewInstance(p, selection[slot], [`${note}: мотор «${name}», место ${slot}, ${formatHours(0)}`]).uid;
  }
  const e: EngineBuildSave = { id, platform: "yz125", name, slots, tune, unitWear: {}, pairedWear: {}, hours: 0, log: [] };
  p.engines.push(e);
  if (!p.activeEngine) p.activeEngine = id;
  return e;
}

/** Профиль нового игрока: штатный новый YZ125, как сейчас без сохранений. */
export function createStockProfile(): Profile {
  const p = emptyProfile();
  addEngineFromSelection(p, { ...STOCK_SELECTION_2T }, defaultEngineTune());
  return p;
}
