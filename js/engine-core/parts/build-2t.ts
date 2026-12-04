import type { BuildIssue, EngineBuild, Selection, SlotId } from "./part-types.ts";
import { MATERIALS, SLOT_IDS, SLOT_KIND, STOCK_SELECTION_2T, getPart, getPartOfKind } from "./catalog-2t.ts";

/**
 * Сборщик 2Т: набор деталей → параметры физики (EngineBuild) + замечания по совместимости.
 *
 * Чистая функция без состояния и DOM: её же будет вызывать сервер, чтобы пересчитать заезд
 * с теми деталями, которые у игрока действительно есть.
 */

/** Холодный зазор, при котором на прогретом моторе остаётся ≈0.026 мм (как у штатной пары). */
const HOT_CLEARANCE_MM = 0.026;
/** Прогретый мотор: стенка цилиндра и юбка поршня выше температуры сборки на столько, К. */
const WARM_BARREL_DK = 130;
const WARM_SKIRT_DK = 165;

interface BuildResult {
  build: EngineBuild;
  issues: BuildIssue[];
  /** Нет ли ошибок, мешающих собрать мотор. */
  ok: boolean;
}

/** Подставить штатные детали туда, где выбор неизвестен (старое сохранение, новая деталь). */
function normalizeSelection(raw: Partial<Record<string, unknown>> | null | undefined): Selection {
  const sel = { ...STOCK_SELECTION_2T };
  if (!raw || typeof raw !== "object") return sel;
  for (const slot of SLOT_IDS) {
    const id = raw[slot];
    if (typeof id !== "string") continue;
    const p = getPart(id);
    if (p && p.kind === SLOT_KIND[slot]) sel[slot] = id;
  }
  return sel;
}

/**
 * Набор деталей из старого сохранения (localStorage twostroke.engine-build.v1). Если сохранения
 * нет, а в старых настройках (user-settings.v2) стоит галочка «чугунная гильза» — до каталога
 * деталей гильза была галочкой: такой мотор — это цилиндр с чугунной гильзой и поршень со
 * стальными вставками (как тогда считала физика).
 */
function selectionFromLegacyStorage(buildRaw: unknown, userSettingsRaw: unknown): Selection {
  const sel = normalizeSelection(buildRaw && typeof buildRaw === "object" ? (buildRaw as { selection?: Record<string, unknown> }).selection : null);
  const us = userSettingsRaw as { ironLiner?: unknown } | null;
  if (!buildRaw && us && typeof us === "object" && us.ironLiner === true) {
    sel.cylinder = "cyl-iron";
    sel.piston = "piston-strut";
  }
  return sel;
}

/** Рекомендуемый холодный зазор юбки для пары цилиндр + поршень, мм. */
function getRecommendedClearanceMm(sel: Selection): number {
  const cyl = getPartOfKind(sel.cylinder, "cylinder").phys;
  const pis = getPartOfKind(sel.piston, "piston").phys;
  const aB = MATERIALS.bore[cyl.liner];
  const aS = MATERIALS.piston[pis.alloy].skirt;
  return HOT_CLEARANCE_MM + pis.boreMm * (aS * WARM_SKIRT_DK - aB * WARM_BARREL_DK);
}

function computeEngineBuild2T(selection: Selection): BuildResult {
  const sel = normalizeSelection(selection);
  const crank = getPartOfKind(sel.crank, "crank");
  const rod = getPartOfKind(sel.rod, "rod");
  const reed = getPartOfKind(sel.reed, "reed");
  const cyl = getPartOfKind(sel.cylinder, "cylinder");
  const piston = getPartOfKind(sel.piston, "piston");
  const head = getPartOfKind(sel.head, "head");
  const plug = getPartOfKind(sel.plug, "plug");
  const issues: BuildIssue[] = [];
  const err = (slots: SlotId[], text: string) => issues.push({ level: "error", slots, text });
  const warn = (slots: SlotId[], text: string) => issues.push({ level: "warn", slots, text });

  // Размеры: что физически не встанет.
  if (piston.phys.boreMm !== cyl.phys.boreMm) err(["piston", "cylinder"], `Поршень Ø${piston.phys.boreMm} не входит в цилиндр Ø${cyl.phys.boreMm}`);
  if (crank.phys.strokeMm !== cyl.phys.strokeMm) err(["crank", "cylinder"], `Ход коленвала ${crank.phys.strokeMm} мм, а цилиндр сделан под ${cyl.phys.strokeMm} мм — поршень ударит в головку или не дойдёт до окон`);
  for (const slot of ["bearingL", "bearingR"] as const) {
    const b = getPartOfKind(sel[slot], "mainBearing");
    if (b.phys.innerMm !== crank.phys.journalMm) err([slot, "crank"], `Подшипник ${b.phys.innerMm} мм не садится на шейку коленвала Ø${crank.phys.journalMm}`);
  }
  for (const slot of ["sealL", "sealR"] as const) {
    const s = getPartOfKind(sel[slot], "crankSeal");
    if (s.phys.shaftMm !== crank.phys.journalMm) err([slot, "crank"], `Сальник под вал Ø${s.phys.shaftMm} не держит шейку Ø${crank.phys.journalMm}`);
  }
  for (const slot of ["caseHalf", "caseLeft"] as const) {
    const c = getPart(sel[slot]);
    if (c && "intake" in c.phys && c.phys.intake !== "reed") err([slot, "reed"], "У этого картера нет окна под лепестковый клапан");
  }

  // Сочетания, которые соберутся, но потребуют внимания.
  const clr = getRecommendedClearanceMm(sel);
  if (cyl.phys.liner === "iron" && piston.phys.alloy !== "4032-strut") {
    warn(["piston", "cylinder"], `Поршень без стальных вставок в чугунной гильзе расширяется сильнее зеркала: холодный зазор нужен ≈${clr.toFixed(3)} мм`);
  } else if (Math.abs(clr - 0.045) > 0.008) {
    warn(["piston", "cylinder"], `Для этой пары цилиндр + поршень холодный зазор ≈${clr.toFixed(3)} мм (штатно 0.045)`);
  }

  let massKg = 0;
  for (const slot of SLOT_IDS) massKg += getPart(sel[slot])?.massKg ?? 0;

  const build: EngineBuild = {
    crankInertiaKgM2: crank.phys.inertiaKgM2,
    webRadiusM: crank.phys.webRadiusM,
    webThickPerBore: crank.phys.webThickPerBore,
    webGapM: crank.phys.webGapM,
    webFillFrac: crank.phys.webFillFrac,
    rodSafeRpm: rod.phys.safeRpm,
    reed: { ...reed.phys },
    liner: cyl.phys.liner,
    barrelHeatCapJK: cyl.phys.heatCapJK,
    barrelCoolAreaM2: cyl.phys.coolAreaM2,
    headHeatCapJK: head.phys.heatCapJK,
    headCoolAreaM2: head.phys.coolAreaM2,
    pistonAlloy: piston.phys.alloy,
    crownMeltK: piston.phys.crownMeltK,
    recommendedClearanceMm: clr,
    plugHeatRange: plug.phys.heatRange,
    plugTipOffsetK: plug.phys.tipOffsetK,
    massKg
  };
  return { build, issues, ok: !issues.some((i) => i.level === "error") };
}

export { selectionFromLegacyStorage, computeEngineBuild2T, getRecommendedClearanceMm, normalizeSelection };
export type { BuildResult };
