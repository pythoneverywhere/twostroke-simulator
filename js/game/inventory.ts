/**
 * Склад экземпляров и износ мотора (ТЗ Э1.6).
 *
 * Физика (wear.js) считает износ по узлам мотора: piston, ring, cylinder, … Здесь — какой узел в
 * какой детали живёт и как износ переходит между мотором и экземплярами:
 *   composeWearSnapshot — экземпляры, стоящие на моторе → снимок для ядра (EngineCore.init);
 *   absorbWearSnapshot  — снимок ядра → экземпляры (сохранение, перед снятием детали);
 *   swapPart            — снятая деталь уходит на склад со своим износом, поставленная приносит свой.
 *
 * Слой «Игра»: только данные, без DOM, без часов и случайности.
 */
import type { WearSnapshot, WearPartSnapshot } from "../engine-core/api.ts";
import type { SlotId } from "../engine-core/parts/part-types.ts";
import { PARTS_2T, SLOT_IDS, SLOT_KIND, getPart } from "../engine-core/parts/catalog-2t.ts";
import { type PartInstance, type WearNodeState, copyWearNode, formatHours, freshWearNode, toWearPartSnapshot } from "./parts-instances.ts";
import { type EngineBuildSave, type Profile, addNewInstance, findInstance, getEngine, whereInstalled } from "./profile.ts";

/** Узлы износа без детали (до Э2: прокладки ГБЦ и сцепления в каталоге нет) — живут в моторе. */
export const UNIT_WEAR_NODES: readonly string[] = ["gasket", "clutch"];

/**
 * Узлы двух мест (левое и правое) и как из двух экземпляров получается один узел физики.
 *   main  (коренные подшипники): числа — максимум: люфт вала задаёт худший подшипник;
 *   seals (сальники коленвала):  числа — среднее.
 * // ПОДГОНКА: утечка пары сальников = сумма утечек двух сальников; среднее износа даёт ту же
 * // утечку только при линейной зависимости утечки от износа (в wear.js она не линейна), а максимум
 * // для подшипников — грубая оценка «люфт по худшему». Временно, до парных узлов L/R в физике (Э6.8).
 * Правила по полям состояния (одинаковы для обоих узлов, кроме чисел):
 *   wear, damage, scuff — max (main) или среднее (seals);
 *   broken — ИЛИ: сломан один — узел сломан;
 *   lock   — ИЛИ: заклинил один — вал заклинен (wear.js сам держит lock только при broken);
 *   cause  — причина первой сломанной детали (слева направо), иначе первая непустая, иначе "".
 */
export const PAIRED_WEAR_RULE: Readonly<Record<string, "max" | "mean">> = { main: "max", seals: "mean" };

/** Все узлы износа, которые знает игра: из каталога (wearIds) и узлы мотора. */
export const WEAR_NODE_IDS: readonly string[] = [...new Set([...PARTS_2T.flatMap((p) => p.wearIds), ...UNIT_WEAR_NODES])];

/** Места, детали которых несут узел id (по виду места: у всех деталей вида одни wearIds). */
function ownerSlotsOf(id: string): SlotId[] {
  return SLOT_IDS.filter((slot) => PARTS_2T.some((p) => p.kind === SLOT_KIND[slot] && p.wearIds.includes(id)));
}
const OWNER_SLOTS: Readonly<Record<string, SlotId[]>> = Object.fromEntries(WEAR_NODE_IDS.map((id) => [id, ownerSlotsOf(id)]));

/** Места, где стоит деталь с узлом id (пусто — узел мотора). */
export function wearNodeOwnerSlots(id: string): readonly SlotId[] {
  return OWNER_SLOTS[id] || [];
}

function installedInstance(p: Profile, e: EngineBuildSave, slot: SlotId): PartInstance {
  const inst = findInstance(p, e.slots[slot]);
  if (!inst) throw new Error(`Профиль: на месте «${slot}» мотора «${e.id}» стоит «${e.slots[slot]}», а такого экземпляра нет`);
  return inst;
}

function nodeOf(inst: PartInstance, id: string): WearNodeState {
  return inst.wear[id] || freshWearNode();
}

/** Узел id из состояний нескольких экземпляров (правила — PAIRED_WEAR_RULE). */
export function combinePairedNode(id: string, states: WearNodeState[]): WearPartSnapshot {
  const rule = PAIRED_WEAR_RULE[id] || "max";
  const num = (f: (s: WearNodeState) => number): number => {
    if (rule === "max") return states.reduce((m, s) => Math.max(m, f(s)), 0);
    return states.reduce((a, s) => a + f(s), 0) / states.length;
  };
  const broken = states.some((s) => s.broken);
  const lock = states.some((s) => s.broken && s.lock);
  const firstBroken = states.find((s) => s.broken && s.cause);
  const firstCause = states.find((s) => s.cause);
  return {
    wear: num((s) => s.wear),
    damage: num((s) => s.damage),
    scuff: num((s) => s.scuff),
    broken,
    lock,
    cause: (firstBroken || firstCause || { cause: "" }).cause
  };
}

/** Узел id, как его сейчас видит физика мотора e. */
function engineNode(p: Profile, e: EngineBuildSave, id: string): WearPartSnapshot {
  const owners = wearNodeOwnerSlots(id);
  if (owners.length === 0) return toWearPartSnapshot(e.unitWear[id]);
  if (owners.length === 1) return toWearPartSnapshot(nodeOf(installedInstance(p, e, owners[0]), id));
  if (e.pairedWear[id]) return toWearPartSnapshot(e.pairedWear[id]);
  return combinePairedNode(id, owners.map((slot) => nodeOf(installedInstance(p, e, slot), id)));
}

/** Снимок износа для ядра (EngineCore.init) из экземпляров, стоящих на моторе. */
export function composeWearSnapshot(p: Profile, engineId?: string): WearSnapshot {
  const e = getEngine(p, engineId);
  const parts: Record<string, WearPartSnapshot> = {};
  for (const id of WEAR_NODE_IDS) parts[id] = engineNode(p, e, id);
  const piston = nodeOf(installedInstance(p, e, "piston"), "piston");
  const rod = nodeOf(installedInstance(p, e, "rod"), "rod");
  return {
    v: 1,
    hours: e.hours,
    parts,
    holed: piston.holed || 0,
    rodWear: rod.fatigue || 0,
    // В профиле нет настоящего времени: at — 0 (wear.js его только хранит).
    log: e.log.map((l) => ({ text: l.text, h: l.h, at: 0 }))
  };
}

/** Набор деталей мотора: место → id детали каталога (для EngineCore.init и сборщика). */
export function engineSelectionOf(p: Profile, engineId?: string): Record<SlotId, string> {
  const e = getEngine(p, engineId);
  const sel = {} as Record<SlotId, string>;
  for (const slot of SLOT_IDS) sel[slot] = installedInstance(p, e, slot).defId;
  return sel;
}

function sameNode(a: WearPartSnapshot, b: WearPartSnapshot): boolean {
  return a.wear === b.wear && a.damage === b.damage && a.scuff === b.scuff && a.broken === b.broken && a.lock === b.lock && a.cause === b.cause;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/**
 * Изменение парного узла (base → now) раскладывается по экземплярам: если у них одно состояние —
 * копия now бит в бит; иначе числа получают одну и ту же добавку (now − base), новая поломка —
 * у самого изношенного экземпляра (при равенстве — левого), починка — у всех.
 */
function distributePaired(states: WearNodeState[], base: WearPartSnapshot, now: WearPartSnapshot): void {
  if (states.every((s) => sameNode(toWearPartSnapshot(s), base))) {
    for (const s of states) Object.assign(s, toWearPartSnapshot(now));
    return;
  }
  for (const s of states) {
    s.wear = clamp01(s.wear + (now.wear - base.wear));
    s.damage = clamp01(s.damage + (now.damage - base.damage));
    s.scuff = clamp01(s.scuff + (now.scuff - base.scuff));
  }
  if (now.broken && !states.some((s) => s.broken)) {
    let worst = states[0];
    for (const s of states) if (s.wear > worst.wear) worst = s;
    worst.broken = true;
    worst.lock = now.lock;
    worst.cause = now.cause;
  }
  if (!now.broken) {
    for (const s of states) {
      s.broken = false;
      s.lock = false;
      s.cause = "";
    }
  }
}

/**
 * Снимок ядра → экземпляры мотора (и узлы мотора). Деталь с одним местом получает состояние узла
 * как есть; моточасы всех стоящих деталей растут на прирост наработки мотора.
 */
export function absorbWearSnapshot(p: Profile, snap: WearSnapshot, engineId?: string): void {
  const e = getEngine(p, engineId);
  const dh = Math.max(0, snap.hours - e.hours);
  if (dh > 0) for (const slot of SLOT_IDS) installedInstance(p, e, slot).hours += dh;
  e.hours = snap.hours;
  for (const id of WEAR_NODE_IDS) {
    const now = snap.parts[id];
    if (!now) continue;
    const owners = wearNodeOwnerSlots(id);
    if (owners.length === 0) {
      e.unitWear[id] = copyWearNode(now);
    } else if (owners.length === 1) {
      const inst = installedInstance(p, e, owners[0]);
      const s = copyWearNode(now);
      if (id === "piston") s.holed = snap.holed;
      if (id === "rod") s.fatigue = snap.rodWear;
      inst.wear[id] = s;
    } else {
      const states = owners.map((slot) => {
        const inst = installedInstance(p, e, slot);
        inst.wear[id] ||= freshWearNode();
        return inst.wear[id];
      });
      const base = engineNode(p, e, id);
      distributePaired(states, base, now);
      e.pairedWear[id] = copyWearNode(now);
    }
  }
  e.log = (snap.log || []).map((l) => ({ text: String(l.text), h: Number(l.h) || 0 }));
}

/** Ремонт узлов в мастерской (вкладка «Ремонт»): тот же экземпляр, узлы — как новые. */
export function repairWearNodes(p: Profile, ids: readonly string[], engineId?: string): void {
  const e = getEngine(p, engineId);
  for (const id of ids) {
    const owners = wearNodeOwnerSlots(id);
    if (owners.length === 0) {
      e.unitWear[id] = freshWearNode();
      continue;
    }
    for (const slot of owners) {
      const inst = installedInstance(p, e, slot);
      const s = freshWearNode();
      if (id === "piston") s.holed = 0;
      if (id === "rod") s.fatigue = 0;
      inst.wear[id] = s;
      inst.history.push(`ремонт: узел «${id}» как новый, ${formatHours(e.hours)} мотора`);
    }
    if (owners.length > 1) e.pairedWear[id] = freshWearNode();
  }
}

/** Что поставить на место: экземпляр со склада или новая деталь из каталога (временно, до магазина Э5). */
export type SwapChoice = { uid: string } | { newDefId: string };

export interface SwapResult {
  ok: boolean;
  error?: string;
  removed?: PartInstance;
  installed?: PartInstance;
  /** Узлы физики, которые изменились, — их новое состояние (для wear.js) и прогар/усталость. */
  nodes?: Record<string, WearPartSnapshot>;
  holed?: number;
  rodWear?: number;
}

/**
 * Замена детали на месте slot. Перед вызовом износ мотора должен быть в профиле
 * (absorbWearSnapshot): снятый экземпляр уходит на склад с ним. Правила верстака (снимать можно
 * только снятую с мотора деталь, на заглушенном моторе) проверяет вызывающий.
 */
export function swapPart(p: Profile, slot: SlotId, choice: SwapChoice, engineId?: string): SwapResult {
  const e = getEngine(p, engineId);
  const kind = SLOT_KIND[slot];
  if (!kind) return { ok: false, error: `нет места «${slot}»` };
  let next: PartInstance | null;
  if ("uid" in choice) {
    next = findInstance(p, choice.uid);
    if (!next) return { ok: false, error: `нет экземпляра «${choice.uid}»` };
    if (whereInstalled(p, next.uid)) return { ok: false, error: `«${next.uid}» уже стоит на моторе` };
  } else {
    const def = getPart(choice.newDefId);
    if (!def) return { ok: false, error: `нет детали «${choice.newDefId}» в каталоге` };
    next = null;
  }
  const nextDef = getPart(next ? next.defId : (choice as { newDefId: string }).newDefId);
  if (!nextDef || nextDef.kind !== kind) return { ok: false, error: `деталь не того вида для места «${slot}»` };
  const prev = installedInstance(p, e, slot);
  const at = `${formatHours(e.hours)} мотора`;
  if (!next) next = addNewInstance(p, nextDef.id, [`новая из каталога (временно, до магазина Э5), ${at}`]);
  prev.history.push(`снята с мотора «${e.name}», место ${slot}, ${at} → склад`);
  next.history.push(`поставлена на мотор «${e.name}», место ${slot}, ${at}`);
  e.slots[slot] = next.uid;
  const nodes: Record<string, WearPartSnapshot> = {};
  for (const id of nextDef.wearIds) {
    if (wearNodeOwnerSlots(id).length > 1) delete e.pairedWear[id];
    nodes[id] = engineNode(p, e, id);
  }
  const res: SwapResult = { ok: true, removed: prev, installed: next, nodes };
  if (nextDef.wearIds.includes("piston")) res.holed = nodeOf(next, "piston").holed || 0;
  if (nextDef.wearIds.includes("rod")) res.rodWear = nodeOf(next, "rod").fatigue || 0;
  return res;
}
