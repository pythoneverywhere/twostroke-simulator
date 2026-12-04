import type { BuildIssue, EngineBuild, Selection, SlotId } from "./part-types.ts";
import { STOCK_SELECTION_2T, getPart } from "./catalog-2t.ts";
import { computeEngineBuild2T, normalizeSelection } from "./build-2t.ts";
import { coreStorage } from "../env.ts";

/**
 * Какие детали стоят на моторе сейчас и что из этого следует для физики.
 *
 * engineBuild — один объект на всё время работы (физика держит на него ссылку); при замене
 * детали он обновляется на месте, и подписчики (gas-model, thermal) пересчитывают то, что
 * считается один раз (объём картера, зазоры).
 */

const BUILD_STORAGE_KEY = "twostroke.engine-build.v1";
const LEGACY_USER_SETTINGS_KEY = "twostroke.user-settings.v2";

const engineSelection: Selection = { ...STOCK_SELECTION_2T };
const engineBuild: EngineBuild = computeEngineBuild2T(engineSelection).build;
let engineBuildIssues: BuildIssue[] = [];
const listeners: Array<() => void> = [];

function recompute(): void {
  const r = computeEngineBuild2T(engineSelection);
  Object.assign(engineBuild, r.build);
  engineBuildIssues = r.issues;
  for (const fn of listeners) fn();
}

function loadEngineBuild(): void {
  let raw: unknown = null;
  try {
    raw = JSON.parse(coreStorage.getItem(BUILD_STORAGE_KEY) || "null");
  } catch {
    raw = null;
  }
  const sel = normalizeSelection(raw && typeof raw === "object" ? (raw as { selection?: Record<string, unknown> }).selection : null);
  if (!raw && readLegacyIronLiner()) {
    // До каталога деталей гильза была галочкой в настройках: такой мотор — это цилиндр с
    // чугунной гильзой и поршень со стальными вставками (как тогда считала физика).
    sel.cylinder = "cyl-iron";
    sel.piston = "piston-strut";
  }
  Object.assign(engineSelection, sel);
  recompute();
}

function readLegacyIronLiner(): boolean {
  try {
    const us = JSON.parse(coreStorage.getItem(LEGACY_USER_SETTINGS_KEY) || "null") as { ironLiner?: unknown } | null;
    return Boolean(us && us.ironLiner === true);
  } catch {
    return false;
  }
}

function saveEngineBuild(): void {
  try {
    coreStorage.setItem(BUILD_STORAGE_KEY, JSON.stringify({ selection: engineSelection }));
  } catch {
    /* без хранилища */
  }
}

/** Поставить на место slot деталь partId (деталь должна быть того же вида). */
function setEnginePart(slot: SlotId, partId: string): boolean {
  const next = normalizeSelection({ ...engineSelection, [slot]: partId });
  if (next[slot] !== partId || engineSelection[slot] === partId) return false;
  engineSelection[slot] = partId;
  recompute();
  saveEngineBuild();
  return true;
}

/** Вернуть все места к штатным деталям. */
function resetEngineBuild(): void {
  Object.assign(engineSelection, STOCK_SELECTION_2T);
  recompute();
  saveEngineBuild();
}

function getSlotPart(slot: SlotId) {
  return getPart(engineSelection[slot]);
}

function getEngineBuildIssues(slot?: SlotId): BuildIssue[] {
  return slot ? engineBuildIssues.filter((i) => i.slots.includes(slot)) : engineBuildIssues.slice();
}

/** Сколько мест занято не штатными деталями. */
function countNonStockParts(): number {
  let n = 0;
  for (const [slot, id] of Object.entries(engineSelection)) if (STOCK_SELECTION_2T[slot as SlotId] !== id) n += 1;
  return n;
}

function onEngineBuildChange(fn: () => void): void {
  listeners.push(fn);
}

loadEngineBuild();

export { BUILD_STORAGE_KEY, countNonStockParts, engineBuild, engineSelection, getEngineBuildIssues, getSlotPart, loadEngineBuild, onEngineBuildChange, resetEngineBuild, saveEngineBuild, setEnginePart };
