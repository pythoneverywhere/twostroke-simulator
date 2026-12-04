import type { BuildIssue, EngineBuild, Selection, SlotId } from "./part-types.ts";
import { STOCK_SELECTION_2T, getPart } from "./catalog-2t.ts";
import { computeEngineBuild2T, normalizeSelection, selectionFromLegacyStorage } from "./build-2t.ts";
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
  const read = (key: string): unknown => {
    try {
      return JSON.parse(coreStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  };
  Object.assign(engineSelection, selectionFromLegacyStorage(read(BUILD_STORAGE_KEY), read(LEGACY_USER_SETTINGS_KEY)));
  recompute();
}

/**
 * Куда сохраняется набор деталей. По умолчанию — хранилище ядра (BUILD_STORAGE_KEY); приложение
 * (Э1.7) подменяет приёмник: сборку хранит профиль игрока (места → экземпляры деталей).
 */
let buildSink: ((selection: Selection) => void) | null = null;

function setBuildSink(fn: ((selection: Selection) => void) | null): void {
  buildSink = fn;
}

function saveEngineBuild(): void {
  if (buildSink) {
    buildSink({ ...engineSelection });
    return;
  }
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

export { BUILD_STORAGE_KEY, setBuildSink, countNonStockParts, engineBuild, engineSelection, getEngineBuildIssues, getSlotPart, loadEngineBuild, onEngineBuildChange, resetEngineBuild, saveEngineBuild, setEnginePart };
