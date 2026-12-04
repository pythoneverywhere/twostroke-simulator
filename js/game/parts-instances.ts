/**
 * Экземпляр детали (ТЗ 4.2, Э1.6): конкретная деталь на складе или на моторе со своим износом.
 *
 * Слой «Игра»: только данные JSON, без DOM и без часов. uid выдаёт счётчик профиля
 * (profile.nextUid), а не случайность или время: профиль потом пересчитывает сервер (Э9), и один и
 * тот же ход игры должен давать один и тот же профиль. По той же причине в history нет дат —
 * только моточасы мотора (модельное время).
 */
import type { WearPartSnapshot } from "../engine-core/api.ts";
import { getPart } from "../engine-core/parts/catalog-2t.ts";

/**
 * Состояние узла износа — как в wear.js: износ, острые повреждения (0…1), задир, сломан, заклинил
 * мотор, причина поломки. Отступление от ТЗ 4.2 (там число): одним числом состояние узла не
 * передать, а износ при снятии/установке должен сохраняться бит в бит (журнал решений, 2026-12-04).
 *  holed   — прогар днища, 0…1 (только узел piston; в wear.js — engineThermal.holed);
 *  fatigue — усталость шатуна, 0…1 (только узел rod; в wear.js — engineThermal.rodWear).
 */
export interface WearNodeState extends WearPartSnapshot {
  holed?: number;
  fatigue?: number;
}

/**
 * Дискретное повреждение с местом и размером: скол, трещина, сломанный зуб, задир (Э6).
 * Пока не создаётся — формат задан, чтобы сохранения не пришлось переделывать.
 */
export interface Damage {
  kind: "chip" | "crack" | "brokenTooth" | "scuff" | string;
  /** Место на детали (id элемента компоновки или словами). */
  where: string;
  /** Размер, мм. */
  sizeMm: number;
}

/** Необратимая доработка: расточка, окна, сжатие ГБЦ (Э7). Параметры — числа в единицах из имени. */
export interface MachiningOp {
  kind: string;
  params: Record<string, number>;
}

export interface Machining {
  ops: MachiningOp[];
}

export interface PartInstance {
  /** Уникальный номер экземпляра в профиле: "p1", "p2", … (счётчик профиля). */
  uid: string;
  /** Деталь каталога (catalog-2t.ts). */
  defId: string;
  /** Узлы износа этой детали (PartDef.wearIds) — их состояние. */
  wear: Record<string, WearNodeState>;
  damage: Damage[];
  machining: Machining;
  /** Моточасы (с ускорением износа, как engineWear.hours). */
  hours: number;
  /** «Снята с мотора …», «новая из каталога» — для продажи б/у (Э5). Без дат: моточасы мотора. */
  history: string[];
}

export function freshWearNode(): WearNodeState {
  return { wear: 0, damage: 0, scuff: 0, broken: false, lock: false, cause: "" };
}

/** Копия состояния узла (только известные поля, числа как есть). */
export function copyWearNode(s: WearNodeState): WearNodeState {
  const out: WearNodeState = { wear: s.wear, damage: s.damage, scuff: s.scuff, broken: s.broken, lock: s.lock, cause: s.cause };
  if (s.holed !== undefined) out.holed = s.holed;
  if (s.fatigue !== undefined) out.fatigue = s.fatigue;
  return out;
}

/** Узел для ядра — ровно формат wear.js (без holed/fatigue). */
export function toWearPartSnapshot(s: WearNodeState | undefined): WearPartSnapshot {
  const n = s || freshWearNode();
  return { wear: n.wear, damage: n.damage, scuff: n.scuff, broken: n.broken, lock: n.lock, cause: n.cause };
}

/** Новые узлы износа для детали каталога defId. */
export function freshWearFor(defId: string): Record<string, WearNodeState> {
  const def = getPart(defId);
  if (!def) throw new Error(`Экземпляр детали: «${defId}» нет в каталоге`);
  const w: Record<string, WearNodeState> = {};
  for (const id of def.wearIds) {
    w[id] = freshWearNode();
    if (id === "piston") w[id].holed = 0;
    if (id === "rod") w[id].fatigue = 0;
  }
  return w;
}

/** Новый экземпляр; uid — из счётчика (вызывающий сдвигает счётчик профиля). */
export function makeInstance(uid: string, defId: string, history: string[] = []): PartInstance {
  return { uid, defId, wear: freshWearFor(defId), damage: [], machining: { ops: [] }, hours: 0, history: history.slice() };
}

/** Насколько плоха деталь, 0…1 — худший узел (как полоска во вкладке «Ремонт», без тепловой модели). */
export function instanceBadness(inst: PartInstance): number {
  let b = 0;
  for (const s of Object.values(inst.wear)) {
    if (s.broken) return 1;
    b = Math.max(b, s.wear, s.damage, s.scuff, s.holed || 0, s.fatigue || 0);
  }
  return Math.min(1, b);
}

/** Состояние словами: «новая», «износ 34 %, задир 5 %», «сломана». */
export function describeInstanceCondition(inst: PartInstance): string {
  const nodes = Object.values(inst.wear);
  if (nodes.some((s) => s.broken)) return "сломана";
  const pct = (v: number): number => Math.round(v * 100);
  const worst = (f: (s: WearNodeState) => number): number => nodes.reduce((m, s) => Math.max(m, f(s)), 0);
  const parts: string[] = [];
  const wear = worst((s) => Math.max(s.wear, s.fatigue || 0));
  const dmg = worst((s) => Math.max(s.damage, s.holed || 0));
  const scuff = worst((s) => s.scuff);
  if (pct(wear) > 0) parts.push(`износ ${pct(wear)} %`);
  if (pct(dmg) > 0) parts.push(`повреждения ${pct(dmg)} %`);
  if (pct(scuff) > 0) parts.push(`задир ${pct(scuff)} %`);
  if (!parts.length) return inst.hours > 0 || inst.history.length > 1 ? "как новая" : "новая";
  return parts.join(", ");
}

/** Моточасы словами для истории: «12.40 ч». */
export function formatHours(h: number): string {
  return `${(Number.isFinite(h) ? h : 0).toFixed(2)} ч`;
}
