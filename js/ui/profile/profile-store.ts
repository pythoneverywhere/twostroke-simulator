/**
 * Профиль игрока в приложении (Э1.6–Э1.7): один объект в памяти, запись в localStorage
 * (twostroke.profile) при каждом изменении. Сам профиль, склад и миграции — слой «Игра»
 * (js/game/); здесь — связка с браузером и с физикой мотора в основном потоке:
 *  - при запуске 2Т (orchestrator.js) ядро получает набор деталей и износ из экземпляров профиля;
 *  - износ, который копит wear.js, раз в несколько секунд уходит в экземпляры стоящих деталей;
 *  - замена детали на верстаке: снятый экземпляр со своим износом — на склад, поставленный — со своим;
 *  - ремонт во вкладке «Ремонт» — у экземпляров тех же деталей.
 * Старые ключи (engine-wear.v1, engine-build.v1, engine-settings.v1, tutorial.v1, configs.v1) после
 * переноса не пишутся и не удаляются.
 */
import type { SlotId } from "../../engine-core/parts/part-types.ts";
import type { EngineTune, RiderSetup } from "../../engine-core/tune/engine-tune.ts";
import type { WearSnapshot } from "../../engine-core/api.ts";
import { SLOT_IDS, SLOT_KIND, getPart, getPartsForSlot } from "../../engine-core/parts/catalog-2t.ts";
import { engineSelection, setBuildSink, setEnginePart } from "../../engine-core/parts/engine-build.ts";
import { canRepairEngine, installWearNodes, makeWearSaveData, onWearRepaired, setWearSink } from "../../engine-core/two-stroke/wear.js";
import { type Profile, type TutorialState, findInstance, getEngine, nextConfigId, storedInstances } from "../../game/profile.ts";
import { type PartInstance, describeInstanceCondition } from "../../game/parts-instances.ts";
import { type SwapChoice, type SwapResult, absorbWearSnapshot, composeWearSnapshot, engineSelectionOf, repairWearNodes, swapPart } from "../../game/inventory.ts";
import { type KeyValueStorage, type LoadedProfile, loadProfile, saveProfile } from "../../game/save/store.ts";

const memory = new Map<string, string>();
const storage: KeyValueStorage = {
  getItem(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return memory.has(key) ? (memory.get(key) as string) : null;
    }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      memory.set(key, value); // хранилище недоступно — профиль живёт до перезагрузки
    }
  }
};

let loaded: LoadedProfile | null = null;
let live = false;
let selectionWarned = false;

/** Профиль (при первом обращении — из хранилища или перенос старых сохранений). */
export function getProfile(): Profile {
  if (!loaded) {
    loaded = loadProfile(storage);
    if (loaded.error) console.error(`Сохранённый профиль не прочитался (${loaded.error}) — отложен в twostroke.profile.broken-backup, профиль собран из старых сохранений`);
  }
  return loaded.profile;
}

/** Откуда профиль: saved | legacy | new (для проверок). */
export function getProfileSource(): LoadedProfile["source"] {
  getProfile();
  return (loaded as LoadedProfile).source;
}

export function saveProfileNow(): void {
  saveProfile(storage, getProfile());
}

/* ───────────── настройки игрока ───────────── */

export function getActiveTune(): EngineTune {
  return JSON.parse(JSON.stringify(getEngine(getProfile()).tune)) as EngineTune;
}

export function setActiveTune(tune: EngineTune): void {
  const e = getEngine(getProfile());
  const text = JSON.stringify(tune);
  if (JSON.stringify(e.tune) === text) return;
  e.tune = JSON.parse(text) as EngineTune;
  saveProfileNow();
}

export function getRider(): RiderSetup {
  return JSON.parse(JSON.stringify(getProfile().rider)) as RiderSetup;
}

export function setRider(rider: RiderSetup): void {
  const p = getProfile();
  const text = JSON.stringify(rider);
  if (JSON.stringify(p.rider) === text) return;
  p.rider = JSON.parse(text) as RiderSetup;
  saveProfileNow();
}

export function getTutorialState(): TutorialState | null {
  const t = getProfile().questState.tutorial;
  return t ? (JSON.parse(JSON.stringify(t)) as TutorialState) : null;
}

export function setTutorialState(t: TutorialState): void {
  getProfile().questState.tutorial = JSON.parse(JSON.stringify(t)) as TutorialState;
  saveProfileNow();
}

export function getSavedConfigs(): unknown[] {
  return JSON.parse(JSON.stringify(getProfile().configs)) as unknown[];
}

/** id нового конфига — счётчик профиля (в профиле нет времени и случайности). */
export function newConfigId(): string {
  const id = nextConfigId(getProfile());
  saveProfileNow();
  return id;
}

export function setSavedConfigs(list: unknown[]): void {
  getProfile().configs = JSON.parse(JSON.stringify(list)) as unknown[];
  saveProfileNow();
}

/* ───────────── мотор в основном потоке ───────────── */

function checkSelectionInSync(): void {
  const want = engineSelectionOf(getProfile());
  const bad = SLOT_IDS.filter((s) => engineSelection[s] !== want[s]);
  if (bad.length && !selectionWarned) {
    selectionWarned = true;
    console.error(`Детали мотора изменены мимо профиля (места: ${bad.join(", ")}) — после перезагрузки вернутся детали из профиля`);
  }
}

/**
 * Мотор сцены (2Т) — из профиля: набор деталей и износ для EngineCore.init. С этого момента износ
 * и сборка сохраняются в профиль (старые ключи больше не пишутся).
 */
export function attachLiveEngine(): { selection: Record<SlotId, string>; wear: WearSnapshot } {
  const p = getProfile();
  const out = { selection: engineSelectionOf(p), wear: composeWearSnapshot(p) };
  if (!live) {
    live = true;
    setWearSink((snap: WearSnapshot) => {
      absorbWearSnapshot(getProfile(), snap);
      saveProfileNow();
      checkSelectionInSync();
    });
    // Набор деталей хранит профиль (места → экземпляры); engine-build.ts его больше не пишет.
    setBuildSink(() => {});
    onWearRepaired((ids: string[]) => repairWearNodes(getProfile(), ids));
  }
  return out;
}

export interface SlotSwapOutcome extends SwapResult {
  message?: string;
}

/**
 * Замена детали на месте slot мотора сцены: износ мотора — в экземпляры, снятый — на склад,
 * поставленный приносит свой износ в физику. Только на заглушенном моторе (правило верстака
 * «только снятую деталь» проверяет engine-assembly.js).
 */
export function swapSlotPart(slot: SlotId, choice: SwapChoice): SlotSwapOutcome {
  const p = getProfile();
  if (live && !canRepairEngine()) return { ok: false, error: "сначала заглушите двигатель" };
  if (live) absorbWearSnapshot(p, makeWearSaveData() as WearSnapshot);
  const r = swapPart(p, slot, choice);
  if (!r.ok || !r.installed) return r;
  saveProfileNow();
  if (live) {
    const defId = r.installed.defId;
    setEnginePart(slot, defId);
    if (engineSelection[slot] !== defId) throw new Error(`Замена детали: физика не приняла «${defId}» на место «${slot}»`);
    const def = getPart(defId);
    installWearNodes(r.nodes || {}, { holed: r.holed, rodWear: r.rodWear }, `Поставлено: ${def ? def.name : defId} (${r.installed.uid})`);
  }
  return r;
}

/** Экземпляр, стоящий на месте slot мотора сцены. */
export function getSlotInstance(slot: SlotId): PartInstance | null {
  const p = getProfile();
  return findInstance(p, getEngine(p).slots[slot]);
}

export interface SlotChoiceOption {
  /** cur — стоящая деталь; uid:… — со склада; new:… — новая из каталога. */
  value: string;
  label: string;
  group: "cur" | "stock" | "new";
}

export function instanceLabel(inst: PartInstance): string {
  const def = getPart(inst.defId);
  return `${def ? def.name : inst.defId} · ${inst.uid} · ${describeInstanceCondition(inst)}`;
}

/** Что можно поставить на место slot: стоящая, склад (с состоянием), новая из каталога. */
export function listSlotChoices(slot: SlotId): SlotChoiceOption[] {
  const p = getProfile();
  const cur = getSlotInstance(slot);
  const out: SlotChoiceOption[] = [];
  if (cur) out.push({ value: "cur", label: instanceLabel(cur), group: "cur" });
  for (const inst of storedInstances(p)) {
    const def = getPart(inst.defId);
    if (def && def.kind === SLOT_KIND[slot]) out.push({ value: `uid:${inst.uid}`, label: instanceLabel(inst), group: "stock" });
  }
  // ВРЕМЕННО (до магазина, Э5): новая деталь из каталога — бесплатно. Убрать в Э5.
  for (const def of getPartsForSlot(slot)) out.push({ value: `new:${def.id}`, label: `${def.name} — новая`, group: "new" });
  return out;
}

/** Значение пункта списка → что ставить (null — оставить стоящую). */
export function parseSlotChoice(value: string): SwapChoice | null {
  if (value.startsWith("uid:")) return { uid: value.slice(4) };
  if (value.startsWith("new:")) return { newDefId: value.slice(4) };
  return null;
}
