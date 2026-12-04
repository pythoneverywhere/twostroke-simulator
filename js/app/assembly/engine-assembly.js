import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx, getWorldFromClient, isMobileDevice } from "../core.js";
import { drawReedValve } from "../render/section-render.js";
import { getEngineBodyGeom, getReedCageGeometry } from "../geometry/section-geometry.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { CASTING, drawBoltHead, drawNutSide, getCastingFrame, getCrankcaseBolts, getCrankcaseLugs, getLeftCavityX, roundRectPath } from "../render/engine-body-render.js";
import { drawCrankBenchPart, drawRodBenchPart, drawWristPin, getCrankAngleOffsetRad, getCrankPinPos, getCrankWebRadius, getWristPinPos, rodDims } from "../render/crank-render.js";
import { clipToCastingPart, drawEngineBodyLayer, drawPistonPart, drawSparkPlugHole, drawSparkPlugPart, getCrankcaseOuterR, getPistonPartGeom } from "../render/engine-parts-render.js";
import { buildExhaustPipeRoute, drawExhaustPipeBenchPart, getExhaustPipeBenchBBox, getExhaustPxPerMm } from "../render/exhaust-pipe-render.js";
import { drawBenchPlugSpark, freeRod, getFreeRodWrist, getGuidedRodChi } from "./assembly-physics.js";
import { engine, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01, getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";
import { ASM_BY_ID, ASM_PARTS, engineAssembly, isAssemblyEnabled, isPartInstalled, isPartPhysicallyPresent } from "../../engine-core/assembly/assembly-state.js";
import { drawCaseAxisSeats, drawCaseGasket, drawCrankSeal, drawMainBearing, getCaseAxisRadiiPx, getCaseGasketRadii } from "../render/case-parts-render.js";
import { countNonStockParts, engineBuild, getEngineBuildIssues, getSlotPart, onEngineBuildChange } from "../../engine-core/parts/engine-build.ts";
import { getSlotInstance, instanceLabel, listSlotChoices, parseSlotChoice, swapSlotPart } from "../../ui/profile/profile-store.ts";
import { exhaustPipe, getExhaustPipeDiameterAt } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { gasModel } from "../../engine-core/two-stroke/gas-model.js";
import { getCylinderTiltRad } from "../render/transmission-render.js";
import { getExhaustPipeBounds } from "../physics/flow-field.js";
import { getMobileControlsHeight } from "../../ui/input/mobile-controls.ts";
import { screenAllows } from "../../ui/screens/screen-state.ts";



/**
 * Разборка и сборка двигателя 2Т (порядок и приёмы — как на YZ125).
 *
 * Детали: резонатор, свеча, головка (ГБЦ), цилиндр, поршень с кольцом и пальцем, лепестковый
 * клапан, картер целиком — правая половина (с подшипником и сальником), прокладка разъёма,
 * коленвал и шатун (запрессован в коленвал — распрессовывается на верстаке), левый коренной
 * подшипник и сальник, левая половина. Разбирать можно только заглушенный мотор, по одной
 * операции за раз.
 *
 * Склад (Э1.6): снятую деталь можно заменить экземпляром со склада профиля игрока или новой
 * деталью из каталога (временно, до магазина Э5) — физика сразу получает её параметры
 * (engine-build.ts) и её износ; снятый экземпляр уходит на склад со своим износом
 * (ui/profile/profile-store.ts, game/inventory.ts).
 *
 * Каждая операция идёт по шагам, как в мастерской:
 *   1) крепёж — гайки по очереди крест-накрест откручиваются и поднимаются по шпилькам,
 *      болты картера выворачиваются, пружины трубы снимаются, стопор поршня выскакивает,
 *      палец выбивается;
 *   2) деталь снимается по своей траектории — свеча выкручивается по резьбе, головка и цилиндр
 *      поднимаются по шпилькам (цилиндр — выше поршня), лепестки вынимаются из окна, половина
 *      картера и коленвал выходят «на нас»;
 *   3) деталь летит на верстак. Сборка — то же в обратном порядке.
 * Снятую деталь можно перетащить с верстака на двигатель (или просто нажать на неё).
 *
 * Мотор остаётся живым: разобранный двигатель можно крутить кикстартером/стартером. Что это
 * меняет в физике — assembly-physics.js (струя смеси из отверстия свечи, искра на снятой свече,
 * болтающийся шатун, который бьёт по картеру).
 *
 * Отрисовка деталей — engine-parts-render.js, crank-render.js, exhaust-pipe-render.js;
 * снимаемая деталь, пока она у мотора, рисуется в drawEngine (main.js) на своём месте в стопке
 * (getAsmEngineLocalPose), в полёте и на верстаке — поверх всего (drawAssemblyOverlay).
 */

const ASSEMBLY_STORAGE_KEY = "twostroke.engine-assembly.v1";


const ASM_DISASSEMBLY_ORDER = ["pipe", "plug", "head", "cylinder", "piston", "reed", "caseHalf", "bearingR", "sealR", "caseGasket", "crank", "rod", "bearingL", "sealL", "caseLeft"];
const ASM_ASSEMBLY_ORDER = ["caseLeft", "sealL", "bearingL", "rod", "crank", "caseGasket", "sealR", "bearingR", "caseHalf", "reed", "piston", "cylinder", "head", "plug", "pipe"];
const ASM_QUEUE_SPEED = 1.7; // «Разобрать/собрать всё» — быстрее, чем по одной
// Выходят «на нас» (из плоскости разреза) — рисуются поверх газа и остальных деталей.
const ASM_TOWARD_VIEWER = new Set(["caseHalf", "crank", "bearingL", "bearingR", "sealL", "sealR", "caseGasket"]);
// Детали картера по оси вала и на разъёме: рисуются в своей половине (в двигателе и на верстаке).
const CASE_CHILDREN = { caseHalf: ["sealR", "bearingR"], caseLeft: ["caseGasket", "sealL", "bearingL"] };


// ───────────────────────────── состояние ─────────────────────────────

function loadEngineAssembly() {
  try {
    const raw = JSON.parse(localStorage.getItem(ASSEMBLY_STORAGE_KEY) || "null");
    if (raw && raw.installed && typeof raw.installed === "object") {
      for (const p of ASM_PARTS) if (typeof raw.installed[p.id] === "boolean") engineAssembly.installed[p.id] = raw.installed[p.id];
    }
    if (raw && Number.isFinite(raw.crankAngle)) engineAssembly.crankAngle = raw.crankAngle;
    if (raw && Number.isFinite(raw.rodChi)) engineAssembly.rodChi = raw.rodChi;
    if (raw && Number.isFinite(raw.freeChi)) freeRod.chi = raw.freeChi;
    sanitizeAssemblyState();
  } catch {
    /* хранилище недоступно — мотор собран */
  }
}

/** Невозможные сочетания (старые сохранения): поршень без коленвала и т.п. — снимаем лишнее. */
function sanitizeAssemblyState() {
  const I = engineAssembly.installed;
  if (!I.caseLeft || !I.bearingL) I.crank = false;
  if (I.caseHalf && !I.bearingR) I.caseHalf = false;
  if (!I.crank || !I.rod) I.piston = false;
  if (!I.piston || !I.caseHalf) I.cylinder = false;
  if (!I.cylinder) {
    I.head = false;
    I.pipe = false;
  }
  if (I.caseHalf && !I.crank) I.caseHalf = false;
}

function saveEngineAssembly() {
  try {
    localStorage.setItem(ASSEMBLY_STORAGE_KEY, JSON.stringify({
      installed: engineAssembly.installed,
      crankAngle: engineAssembly.crankAngle,
      rodChi: engineAssembly.rodChi,
      freeChi: freeRod.chi
    }));
  } catch {
    /* без хранилища */
  }
}


function isPartAnimating(id) {
  return Boolean(engineAssembly.op && engineAssembly.op.id === id);
}


/** Деталь стоит на своём месте в двигателе (установлена, не в операции, «родитель» тоже на месте). */
function isAssemblyPartInPlace(id) {
  if (!isPartInstalled(id) || isPartAnimating(id)) return false;
  const parent = ASM_BY_ID[id] && ASM_BY_ID[id].parent;
  return parent ? isAssemblyPartInPlace(parent) : true;
}

/** Всё стоит на месте и ничего не движется: двигатель рисуется одним проходом. */
function isEngineAssemblyIntact() {
  if (engineAssembly.op) return false;
  for (const p of ASM_PARTS) if (!isPartInstalled(p.id)) return false;
  return true;
}

/** Газовый тракт замкнут (как у собранного мотора). */
function isEngineGasPathClosed() {
  for (const id of ["plug", "head", "cylinder", "piston", "caseHalf", "caseLeft", "crank"]) if (!isAssemblyPartInPlace(id)) return false;
  return true;
}

/** Крепёж детали рисует литьё (engine-body-render.js) — только пока деталь на месте. */
function isAsmFastenerOn(id) {
  return !engineAssembly.drawingBench && isAssemblyPartInPlace(id);
}

function areCaseBoltsVisible() {
  return isAsmFastenerOn("caseHalf");
}

function getRemovedPartNames() {
  return ASM_PARTS.filter((p) => !isPartInstalled(p.id)).map((p) => p.short);
}

// ───────────────────────────── шатун ─────────────────────────────

/**
 * Чем направлен шатун (assembly-physics.js → updateFreeRod):
 * guided — поршень в цилиндре; held — придерживают руками (снимают/ставят поршень или цилиндр);
 * free — болтается на шейке (с поршнем или без).
 */
function getRodConstraint() {
  if (!isAssemblyPartInPlace("crank") || !isPartInstalled("rod")) return { mode: "none" };
  const op = engineAssembly.op;
  if (op && (op.id === "piston" || op.id === "cylinder")) {
    if (op.id === "cylinder" && op.dir === "install") {
      // Поршень выпрямляют по оси, пока цилиндр несут к мотору, затем надевают цилиндр.
      const tau = clamp01(getOpTime(op) / Math.max(0.05, 1 - op.def.uX));
      const target = getGuidedRodChi(getVisCrankAngle());
      const e = easeInOut(tau);
      const d = Math.atan2(Math.sin(target - op.chi0), Math.cos(target - op.chi0));
      return { mode: "held", chi: op.chi0 + d * e, withPiston: true };
    }
    return { mode: "held", chi: op.chi0, withPiston: op.id === "cylinder" };
  }
  const pistonOn = isPartInstalled("piston");
  if (pistonOn && isPartInstalled("cylinder")) return { mode: "guided" };
  return { mode: "free", withPiston: pistonOn };
}

function getVisCrankAngle() {
  return (typeof engine !== "undefined" ? engine.crankAngle : 0) + getCrankAngleOffsetRad();
}

// ───────────────────────────── правила ─────────────────────────────

function isEngineTurning() {
  const rpm = typeof engine !== "undefined" ? engine.rpm : 0;
  return rpm > 40;
}

function getRemoveBlocker(id) {
  const I = (k) => isPartInstalled(k);
  switch (id) {
    case "cylinder":
      if (I("pipe")) return "Сначала снимите резонатор — он держится пружинами на фланце цилиндра";
      return I("head") ? "Сначала снимите ГБЦ" : null;
    case "piston": return I("cylinder") ? "Поршень внутри цилиндра — сначала снимите цилиндр" : null;
    case "caseHalf": return I("cylinder") ? "Сначала снимите цилиндр — он стоит на обеих половинах" : null;
    case "crank":
      if (I("piston")) return "Сначала снимите поршень с шатуна";
      return I("caseHalf") ? "Сначала разделите картер (снимите правую половину)" : null;
    case "rod": return I("crank") ? "Шатун запрессован в коленвал: сначала выньте коленвал" : null;
    case "bearingR":
    case "sealR":
      return I("caseHalf") ? "Он в правой половине — сначала снимите её с двигателя" : null;
    case "caseGasket": return I("caseHalf") ? "Прокладка зажата между половинами — сначала снимите правую" : null;
    case "bearingL":
    case "sealL":
      return I("crank") ? "На нём стоит шейка коленвала — сначала выньте коленвал" : null;
    case "caseLeft":
      if (I("crank")) return "В ней стоит коленвал — сначала выньте его";
      return I("reed") ? "Лепестковый клапан стоит на обеих половинах — сначала снимите его" : null;
    default: return null;
  }
}

function getInstallBlocker(id) {
  const I = (k) => isPartInstalled(k);
  switch (id) {
    case "head": return I("cylinder") ? null : "Сначала поставьте цилиндр";
    case "plug": return I("head") ? null : "Свеча вкручивается в головку — сначала поставьте ГБЦ";
    case "pipe": return I("cylinder") ? null : "Трубу крепят к фланцу цилиндра — сначала поставьте цилиндр";
    case "cylinder":
      if (!I("caseHalf")) return "Сначала соберите картер";
      return I("piston") ? null : "Сначала поставьте поршень — потом его не надеть";
    case "piston":
      if (!I("crank")) return "Сначала поставьте коленвал";
      return I("rod") ? null : "Нет шатуна: сначала запрессуйте его в коленвал";
    case "caseHalf":
      if (!I("crank")) return "Сначала поставьте коленвал";
      return I("bearingR") ? null : "В правую половину не запрессован подшипник — шейке вала не на что опереться";
    case "crank":
      if (!I("caseLeft")) return "Сначала поставьте левую половину картера";
      if (!I("bearingL")) return "В левой половине нет коренного подшипника — сначала запрессуйте его";
      return I("caseHalf") ? "Картер собран — сначала снимите правую половину" : null;
    case "rod": return I("crank") ? "Шатун запрессовывают в коленвал на верстаке — сначала выньте коленвал" : null;
    case "bearingR":
    case "sealR":
      return I("caseHalf") ? "Правая половина на двигателе — его запрессовывают в снятую половину" : null;
    case "caseGasket":
      if (!I("caseLeft")) return "Прокладку кладут на левую половину — сначала поставьте её";
      return I("caseHalf") ? "Картер уже собран" : null;
    case "bearingL":
    case "sealL":
      return I("crank") ? "Коленвал стоит — сначала выньте его" : null;
    case "caseLeft": return null;
    default: return null;
  }
}

/** Соберётся, но с последствиями — предупреждение после установки. */
function getInstallWarning(id) {
  const I = (k) => isPartInstalled(k);
  if (id === "caseHalf") {
    const miss = [];
    if (!I("caseGasket")) miss.push("прокладки разъёма");
    if (!I("sealR")) miss.push("правого сальника");
    if (!I("sealL")) miss.push("левого сальника");
    if (miss.length) return `Картер собран без ${miss.join(", ")} — в картер будет подсасывать воздух, смесь обеднеет`;
  }
  const issue = getEngineBuildIssues(id).find((i) => i.level === "warn");
  return issue ? issue.text : null;
}

function getCommonBlocker() {
  if (!isAssemblyEnabled()) return "Разборка есть только у 2Т";
  if (typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive()) return "Закройте редактор геометрии";
  if (isEngineTurning()) return "Сначала заглушите двигатель — вал ещё крутится";
  if (engineAssembly.op) return "…";
  return null;
}

function startAssemblyOp(id, dir, opts = {}) {
  const def = ASM_BY_ID[id];
  const op = {
    id, dir, def,
    t0: performance.now(),
    dur: def.dur / (opts.fast ? ASM_QUEUE_SPEED : 1),
    chi0: freeRod.chi,
    fromPose: opts.fromPose || null
  };
  op.path = getPartPath(id);
  op.fasteners = getPartFasteners(id);
  engineAssembly.op = op;
  freeRod.warned = false;
  return op;
}

function removeAssemblyPart(id, quiet = false, opts = {}) {
  const why = getCommonBlocker() || (isPartInstalled(id) ? getRemoveBlocker(id) : "Уже снято");
  if (why) {
    if (!quiet && why !== "…") showAssemblyMessage(why, true);
    return false;
  }
  if (id === "crank") {
    engineAssembly.crankAngle = getVisCrankAngle();
    engineAssembly.rodChi = freeRod.chi;
  }
  // Путь цилиндра зависит от того, где стоит поршень — считаем до снятия флага.
  startAssemblyOp(id, "remove", opts);
  engineAssembly.installed[id] = false;
  if (!quiet) showAssemblyMessage(`${ASM_BY_ID[id].name}: ${ASM_BY_ID[id].how} (${ASM_BY_ID[id].tool})`, false);
  onAssemblyChanged();
  return true;
}

function installAssemblyPart(id, quiet = false, opts = {}) {
  const why = getCommonBlocker() || (!isPartInstalled(id) ? getInstallBlocker(id) || getBuildErrorFor(id) : "Уже стоит");
  if (why) {
    if (!quiet && why !== "…") showAssemblyMessage(why, true);
    return false;
  }
  if (id === "crank") restoreCrankAngleFromBench();
  engineAssembly.installed[id] = true;
  startAssemblyOp(id, "install", opts);
  const warning = getInstallWarning(id);
  if (warning) showAssemblyMessage(warning, true);
  else if (!quiet) showAssemblyMessage(`${getPartTitle(id)}: ставлю на место (${ASM_BY_ID[id].tool})`, false);
  onAssemblyChanged();
  return true;
}

/** Детали каталога, которые не встанут друг к другу: ошибка сборщика по этому месту. */
function getBuildErrorFor(id) {
  const issue = getEngineBuildIssues(id).find((i) => i.level === "error");
  return issue ? issue.text : null;
}

/** Коротко для верстака: «Вал лёгкий». */
function getPartShort(id) {
  const part = getSlotPart(id);
  return part && !part.stock ? part.short : ASM_BY_ID[id].short;
}

/** «Коленвал облегчённый» — название детали, которая стоит на этом месте. */
function getPartTitle(id) {
  const part = getSlotPart(id);
  return part ? part.name : ASM_BY_ID[id].name;
}

function onAssemblyChanged() {
  saveEngineAssembly();
  updateAssemblyUi();
}

/** Коленвал снова в картере: щёки стоят так, как их вынули. */
function restoreCrankAngleFromBench() {
  if (typeof engine === "undefined") return;
  engine.crankAngle = ((engineAssembly.crankAngle - getCrankAngleOffsetRad()) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  if (gasModel.initialized) {
    const turns = Math.floor(gasModel.totalAngle / (2 * Math.PI));
    gasModel.theta = engine.crankAngle;
    gasModel.totalAngle = turns * 2 * Math.PI + engine.crankAngle;
  }
  {
    freeRod.chi = engineAssembly.rodChi;
    freeRod.w = 0;
    freeRod.prevTotal = null;
  }
}

// ───────────────────────────── уход с верстака посреди операции ─────────────────────────────
//
// Разборка — только на верстаке (Э1.9), но мотор один на все экраны. Ушли с верстака, пока деталь
// снимается или ставится («Разобрать всё» и т.п.): операция и очередь замораживаются, мотор — в
// состоянии «до операции» (снимаемая деталь стоит, ставимая ещё не стоит), так и сохраняется.
// Вернулись — операция доигрывается с того же места анимации, потом очередь (анимации разборки —
// всегда, CLAUDE.md). Если за это время что-то мешает (вал крутится, деталь уже не встаёт), операция
// и очередь отменяются с сообщением. Перетаскивание с верстака отменяется: деталь остаётся на коврике.
// Заморозка — только в памяти: после перезагрузки мотор в сохранённом состоянии «до операции».

/** Замороженная операция и очередь: { op: { id, dir, u, fast, fromPose } | null, queue } или null. */
let frozenAssembly = null;

function freezeAssemblyOps() {
  engineAssembly.drag = null;
  const op = engineAssembly.op;
  if (!op && !engineAssembly.queue.length) return;
  frozenAssembly = {
    op: op ? { id: op.id, dir: op.dir, u: getOpTime(op), fast: op.dur !== op.def.dur, fromPose: op.fromPose } : null,
    queue: engineAssembly.queue.slice()
  };
  engineAssembly.queue = [];
  if (op) {
    engineAssembly.op = null;
    // Флаг «стоит» ставится в начале операции — возвращаем как было до неё.
    engineAssembly.installed[op.id] = op.dir === "remove";
    onAssemblyChanged();
  }
}

function resumeAssemblyOps() {
  const f = frozenAssembly;
  frozenAssembly = null;
  if (!f) return;
  if (f.op) {
    const { id, dir } = f.op;
    const why = getCommonBlocker() || (dir === "remove"
      ? (isPartInstalled(id) ? getRemoveBlocker(id) : "уже снято")
      : (!isPartInstalled(id) ? getInstallBlocker(id) || getBuildErrorFor(id) : "уже стоит"));
    if (why) {
      showAssemblyMessage(`${ASM_BY_ID[id].name}: операция отменена — ${why}`, true);
      return;
    }
    const opts = { fast: f.op.fast, fromPose: f.op.fromPose };
    const ok = dir === "remove" ? removeAssemblyPart(id, true, opts) : installAssemblyPart(id, true, opts);
    if (!ok) return;
    // Анимация — с того места, где остановились.
    const op = engineAssembly.op;
    op.t0 = performance.now() - f.op.u * op.dur * 1000;
  }
  engineAssembly.queue = f.queue;
}

/** Для smoke (TwostrokeDebug.assembly): что стоит, что идёт, что заморожено, рисовался ли верстак. */
const assemblyDebugCounters = { benchFrames: 0 };
function getAssemblyDebugState() {
  const op = engineAssembly.op;
  const f = frozenAssembly;
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(ASSEMBLY_STORAGE_KEY) || "null");
  } catch {
    saved = null;
  }
  return {
    installed: Object.fromEntries(ASM_PARTS.map((p) => [p.id, isPartInstalled(p.id)])),
    present: Object.fromEntries(ASM_PARTS.map((p) => [p.id, isPartPhysicallyPresent(p.id)])),
    saved: saved && saved.installed ? { ...saved.installed } : null,
    op: op ? { id: op.id, dir: op.dir, u: getOpTime(op) } : null,
    queue: engineAssembly.queue.map((q) => q.id),
    frozen: f ? { op: f.op ? { id: f.op.id, dir: f.op.dir, u: f.op.u } : null, queue: f.queue.map((q) => q.id) } : null,
    benchFrames: assemblyDebugCounters.benchFrames
  };
}

function startAssemblySequence(dir) {
  const order = dir === "remove" ? ASM_DISASSEMBLY_ORDER : ASM_ASSEMBLY_ORDER;
  engineAssembly.queue = order.filter((id) => (dir === "remove" ? isPartInstalled(id) : !isPartInstalled(id))).map((id) => ({ id, dir }));
  if (!engineAssembly.queue.length) showAssemblyMessage(dir === "remove" ? "Двигатель уже разобран" : "Двигатель уже собран", false);
  else if (isEngineTurning()) {
    engineAssembly.queue = [];
    showAssemblyMessage("Сначала заглушите двигатель — вал ещё крутится", true);
  }
}

function stepAssembly() {
  const op = engineAssembly.op;
  if (op && getOpTime(op) >= 1) {
    engineAssembly.op = null;
    if (op.dir === "install") {
      const warning = getInstallWarning(op.id);
      showAssemblyMessage(warning || `${getPartTitle(op.id)}: установлено`, Boolean(warning));
    }
    onAssemblyChanged();
  }
  if (engineAssembly.queue.length && !engineAssembly.op) {
    const step = engineAssembly.queue.shift();
    const ok = step.dir === "remove" ? removeAssemblyPart(step.id, false, { fast: true }) : installAssemblyPart(step.id, false, { fast: true });
    if (!ok) engineAssembly.queue = [];
  }
}

function showAssemblyMessage(text, bad) {
  engineAssembly.message = { text, bad, until: performance.now() + (bad ? 3600 : 2600) };
  const el = engineAssembly.ui && engineAssembly.ui.msg;
  if (el) {
    el.textContent = text;
    el.classList.toggle("bad", Boolean(bad));
    el.classList.add("show");
  }
}

// ───────────────────────────── время операции ─────────────────────────────

function easeInOut(t) {
  return t * t * (3 - 2 * t);
}

/** Доля прошедшего времени операции 0…1. */
function getOpTime(op) {
  return clamp01((performance.now() - op.t0) / 1000 / op.dur);
}

/** Положение по «сценарию снятия» u: 0 — деталь на месте, 1 — на верстаке. Сборка идёт назад. */
function getOpU(op) {
  const t = getOpTime(op);
  return op.dir === "remove" ? t : 1 - t;
}

function getOpStage(op) {
  const u = getOpU(op);
  const d = op.def;
  if (u < d.uF) return 0;
  if (u < d.uX) return 1;
  return 2;
}

// ───────────────────────────── геометрия деталей ─────────────────────────────

/** Ссылочное положение поршня (деталь рисуется здесь, на место её ставит поза). */
function getPistonRefY() {
  return engineGeom.pistonMinY;
}

/** Габарит детали в её собственных координатах (как она рисуется). */
function getPartLocalBBox(id) {
  const g = getEngineBodyGeom();
  const f = getCastingFrame(g);
  const mm = getSectionMmPerPx();
  const sec = g.sec;
  const plugTop = f.headTopY - 1.6 - 8.5 / mm - 27 / mm;
  switch (id) {
    case "plug": {
      const hw = (0.5 * CASTING.plugHexMm) / mm + 2;
      return { x0: g.sparkX - hw, x1: g.sparkX + hw, y0: plugTop, y1: g.apexY + 4 };
    }
    case "head": {
      const withPlug = isPartInstalled("plug") && !isPartAnimating("plug");
      return { x0: f.headL - 44, x1: f.headR + 44, y0: Math.min(f.headTopY - 30, withPlug ? plugTop : Infinity), y1: g.jointY + 2 };
    }
    case "cylinder": {
      let minX = g.boreX;
      if (g.tube) for (const side of [g.tube.left, g.tube.right]) for (let i = 0; i < side.length; i += 2) if (side[i + 1] < g.cylinderSkirtBottomY) minX = Math.min(minX, side[i]);
      return { x0: minX - f.w - 44, x1: sec.exhaust.outerX + 10, y0: g.jointY - 1, y1: g.cylinderSkirtBottomY + 2 };
    }
    case "caseHalf":
    case "caseLeft": {
      const R = getCrankcaseOuterR();
      const cx = engineGeom.crankcaseCx;
      const cy = engineGeom.crankcaseCy;
      const rg = getReedCageGeometry();
      return { x0: Math.min(cx - R - 24, rg.baseX - 18), x1: cx + R + 24, y0: Math.min(g.cylinderSkirtBottomY, cy - R) - 4, y1: cy + R + 26 };
    }
    case "bearingL":
    case "bearingR":
    case "sealL":
    case "sealR": {
      const r = getCaseAxisRadiiPx();
      const R = (id.startsWith("bearing") ? r.bearingOut : r.sealOut) + 2;
      return { x0: engineGeom.crankcaseCx - R, x1: engineGeom.crankcaseCx + R, y0: engineGeom.crankcaseCy - R, y1: engineGeom.crankcaseCy + R };
    }
    case "caseGasket": {
      const R = getCaseGasketRadii().r1 + 2;
      return { x0: engineGeom.crankcaseCx - R, x1: engineGeom.crankcaseCx + R, y0: engineGeom.crankcaseCy - R, y1: engineGeom.crankcaseCy + R };
    }
    case "piston": {
      const y = getPistonRefY();
      const P = getPistonPartGeom(y);
      return { x0: P.left - 2, x1: P.right + 2, y0: y - P.dome - 2, y1: P.bottom + 2 };
    }
    case "crank": {
      const cx = engineGeom.crankcaseCx;
      const cy = engineGeom.crankcaseCy;
      const R = getCrankWebRadius() + 2;
      const box = { x0: cx - R, x1: cx + R, y0: cy - R, y1: cy + R };
      if (isPartInstalled("rod") && !isPartAnimating("rod")) {
        const pin = getCrankPinPos(engineAssembly.crankAngle);
        const L = engineGeom.rodLength + rodDims().smallR + 2;
        const ex = pin.x + Math.cos(engineAssembly.rodChi) * L;
        const ey = pin.y + Math.sin(engineAssembly.rodChi) * L;
        box.x0 = Math.min(box.x0, ex - 4);
        box.x1 = Math.max(box.x1, ex + 4);
        box.y0 = Math.min(box.y0, ey - 4);
        box.y1 = Math.max(box.y1, ey + 4);
      }
      return box;
    }
    case "rod": {
      const d = rodDims();
      const pin = getCrankPinPos(engineAssembly.crankAngle);
      return { x0: pin.x - d.bigR - 2, x1: pin.x + d.bigR + 2, y0: pin.y - engineGeom.rodLength - d.smallR - 2, y1: pin.y + d.bigR + 2 };
    }
    case "pipe": return getExhaustPipeBenchBBox();
    case "reed": {
      const rg = getReedCageGeometry();
      return { x0: rg.baseX - 6, x1: rg.noseX + rg.maxLiftPx + 6, y0: rg.top - 10, y1: rg.bottom + 10 };
    }
    default:
      return { x0: 0, x1: 1, y0: 0, y1: 1 };
  }
}

/** Рисует деталь в её собственных координатах (в текущем преобразовании ctx). */
function drawAssemblyPartLocal(id) {
  const g = getEngineBodyGeom();
  switch (id) {
    case "head":
      drawEngineBodyLayer("head", g, false);
      if (isPartInstalled("plug") && !isPartAnimating("plug")) {
        drawSparkPlugPart(g);
        if (engineAssembly.drawingBench) drawBenchPlugSpark(g);
      } else drawSparkPlugHole(g);
      break;
    case "plug":
      drawSparkPlugPart(g);
      drawBenchPlugSpark(g);
      break;
    case "cylinder": drawEngineBodyLayer("cylinder", g, false); break;
    case "caseHalf":
      drawEngineBodyLayer("caseHalf", g, false);
      drawCaseChildrenLocal("caseHalf", g);
      break;
    case "caseLeft":
      // Левая половина изнутри: литьё, тень полости, на разъёме — прокладка, по оси — гнёзда.
      drawEngineBodyLayer("caseHalf", g, false);
      drawCaseInsideShade(g);
      drawCaseChildrenLocal("caseLeft", g);
      break;
    case "bearingL":
    case "bearingR":
      drawMainBearing(engineGeom.crankcaseCx, engineGeom.crankcaseCy);
      break;
    case "sealL":
    case "sealR":
      drawCrankSeal(engineGeom.crankcaseCx, engineGeom.crankcaseCy);
      break;
    case "caseGasket": drawCaseGasket(g, getCaseGasketBolts(g)); break;
    case "piston": drawPistonPart(getPistonRefY()); break;
    case "crank": drawCrankBenchPart(engineAssembly.crankAngle, isPartInstalled("rod") && !isPartAnimating("rod"), engineAssembly.rodChi); break;
    case "rod": {
      const pin = getCrankPinPos(engineAssembly.crankAngle);
      drawRodBenchPart(pin.x, pin.y);
      break;
    }
    case "reed": drawReedValve(); break;
    case "pipe": drawExhaustPipeBenchPart(); break;
    default: break;
  }
}

/** Подшипник, сальник, прокладка — в своей половине картера (если стоят и не в операции). */
function drawCaseChildrenLocal(caseId, g) {
  const has = (id) => isPartInstalled(id) && !isPartAnimating(id);
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  if (caseId === "caseLeft" && has("caseGasket")) drawCaseGasket(g, getCaseGasketBolts(g));
  const side = caseId === "caseLeft" ? "L" : "R";
  drawCaseAxisSeats(cx, cy, { bearing: has(`bearing${side}`), seal: has(`seal${side}`) });
}

/** Тень внутри раскрытой половины картера. */
function drawCaseInsideShade(g) {
  ctx.save();
  clipToCastingPart("caseHalf", g);
  ctx.beginPath();
  ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, getCrankcaseOuterR() + 1, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(6, 10, 18, 0.32)";
  ctx.fill();
  ctx.restore();
}

function getCaseGasketBolts(g) {
  const R = getCrankcaseOuterR();
  return getCrankcaseBolts(g, R, getCrankcaseLugs(R));
}

/** Куда деталь уходит от мотора (в своих координатах). */
function getPartPath(id) {
  const mm = getSectionMmPerPx();
  switch (id) {
    case "pipe": return { dx: 56, dy: 14 };
    case "plug": return { dx: 0, dy: -(CASTING.plugReachMm / mm + 8), spin: 15 };
    case "head": return { dx: 0, dy: -78 };
    case "cylinder": {
      // Поднять над поршнем (и шпильками) — сколько именно, зависит от того, где стоит поршень.
      const g = getEngineBodyGeom();
      const P = getPistonPartGeom(getPistonY());
      const pistonTop = getPistonY() - P.dome;
      return { dx: 0, dy: -Math.max(60, g.cylinderSkirtBottomY - pistonTop + 18) };
    }
    case "piston": return { dx: 0, dy: -76 };
    case "reed": return { dx: -78, dy: 0 };
    case "caseHalf": return { dx: 14, dy: 10, ds: 0.12, fade: 0.55 };
    case "caseLeft": return { dx: -18, dy: 22, ds: -0.06 };
    case "bearingL":
    case "bearingR":
      return { dx: 18, dy: -34, ds: 0.14 };
    case "sealL":
    case "sealR":
      return { dx: -18, dy: -34, ds: 0.14 };
    case "caseGasket": return { dx: 24, dy: -26, ds: 0.06 };
    case "crank": return { dx: 0, dy: -8, ds: 0.1 };
    case "rod": return { dx: 0, dy: -70 };
    default: return { dx: 0, dy: 0 };
  }
}

/** Крепёж детали (в координатах разреза) — для анимации откручивания. */
function getPartFasteners(id) {
  const g = getEngineBodyGeom();
  const f = getCastingFrame(g);
  const list = [];
  switch (id) {
    case "head":
      for (const x of [g.boreX - f.w * 0.5, g.rightWallX + f.w * 0.5]) list.push({ kind: "nut", x, y: f.headTopY - 8, w: 11, h: 7.5, ang: 0, lift: 22 });
      return { list, count: 5 };
    case "cylinder": {
      const baseL = getLeftCavityX(g, f.baseY - 4) - f.w - 9;
      const baseR = g.rightWallX + f.w + 9;
      for (const x of [baseL + 6, baseR - 6]) list.push({ kind: "nut", x, y: f.baseY - 15, w: 10, h: 7, ang: 0, lift: 18 });
      return { list, count: 4 };
    }
    case "reed": {
      const rg = getReedCageGeometry();
      const fx = rg.baseX - 4;
      for (const y of [rg.top - f.w * 0.5 - 4, rg.bottom + f.w * 0.5 + 4]) list.push({ kind: "nut", x: fx - 1, y, w: 7, h: 5, ang: -Math.PI / 2, lift: 14, ox: 0, oy: -6 });
      return { list, count: 4 };
    }
    case "caseHalf": {
      const R = getCrankcaseOuterR();
      for (const b of getCrankcaseBolts(g, R, getCrankcaseLugs(R))) list.push({ kind: "bolt", x: b.x, y: b.y, r: 4.4 });
      return { list, count: list.length };
    }
    case "pipe": {
      for (const s of getPipeSprings()) list.push({ kind: "spring", ...s });
      return { list, count: 2 };
    }
    case "piston": {
      list.push({ kind: "clip" });
      list.push({ kind: "pin" });
      return { list, count: 2 };
    }
    default:
      return { list, count: 0 };
  }
}

/** Пружины крепления трубы к фланцу цилиндра: крючок на фланце → крючок на трубе. */
function getPipeSprings() {
  const b = getExhaustPipeBounds();
  return [
    { x0: b.exitX - 8, y0: b.top - 8, x1: b.exitX + 30, y1: b.top - 4, out: -1 },
    { x0: b.exitX - 8, y0: b.bottom + 8, x1: b.exitX + 30, y1: b.bottom + 4, out: 1 }
  ];
}

// ───────────────────────────── позы ─────────────────────────────
// Поза: точка детали (ax, ay) → мир (wx, wy), поворот ang, масштаб sc.

function applyPose(p) {
  ctx.translate(p.wx, p.wy);
  ctx.rotate(p.ang);
  ctx.scale(p.sc, p.sc);
  ctx.translate(-p.ax, -p.ay);
}

function rotVec(x, y, a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** Разрез → мир: поворот наклона цилиндра вокруг оси коленвала. */
function poseToWorld(p) {
  const tilt = getCylinderTiltRad();
  if (!tilt) return p;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const v = rotVec(p.wx - cx, p.wy - cy, tilt);
  return { ...p, wx: cx + v.x, wy: cy + v.y, ang: p.ang + tilt };
}

function poseToLocal(p) {
  const tilt = getCylinderTiltRad();
  if (!tilt) return p;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const v = rotVec(p.wx - cx, p.wy - cy, -tilt);
  return { ...p, wx: cx + v.x, wy: cy + v.y, ang: p.ang - tilt };
}

/** Деталь на своём месте (координаты разреза). Поршень — на пальце шатуна, как тот стоит. */
function getHomeLocalPose(id, anchor) {
  if (id === "piston") {
    const yRef = getPistonRefY();
    const wr = getWristPinPos(yRef);
    let wx;
    let wy;
    let th = 0;
    const mode = freeRod.mode;
    if (mode === "free" || mode === "held") {
      const w = getFreeRodWrist(getVisCrankAngle());
      wx = w.x;
      wy = w.y;
      th = w.theta;
    } else {
      const w = getWristPinPos(getPistonY());
      wx = w.x;
      wy = w.y;
    }
    const v = rotVec(anchor.x - wr.x, anchor.y - wr.y, th);
    return { ax: anchor.x, ay: anchor.y, wx: wx + v.x, wy: wy + v.y, ang: th, sc: 1 };
  }
  return { ax: anchor.x, ay: anchor.y, wx: anchor.x, wy: anchor.y, ang: 0, sc: 1 };
}

/** Дочерняя деталь в позе родителя (свеча в головке, шатун на шейке коленвала). */
function composeChildPose(parentPose, id, anchor) {
  let q = { x: anchor.x, y: anchor.y };
  let phi = 0;
  if (id === "rod") {
    // Шатун рисуется вертикально; на коленвале он висит под углом rodChi вокруг шейки.
    const pin = getCrankPinPos(engineAssembly.crankAngle);
    phi = engineAssembly.rodChi + Math.PI / 2;
    const v = rotVec(anchor.x - pin.x, anchor.y - pin.y, phi);
    q = { x: pin.x + v.x, y: pin.y + v.y };
  }
  const v = rotVec((q.x - parentPose.ax) * parentPose.sc, (q.y - parentPose.ay) * parentPose.sc, parentPose.ang);
  return { ax: anchor.x, ay: anchor.y, wx: parentPose.wx + v.x, wy: parentPose.wy + v.y, ang: parentPose.ang + phi, sc: parentPose.sc };
}

function getBboxAnchor(bb) {
  return { x: 0.5 * (bb.x0 + bb.x1), y: 0.5 * (bb.y0 + bb.y1) };
}

/** Поза «дома» в мире. */
function getHomeWorldPose(id, anchor) {
  const parent = ASM_BY_ID[id].parent;
  if (parent && !isAssemblyPartInPlace(parent)) return composeChildPose(getPartPoseState(parent).pose, id, anchor);
  return poseToWorld(getHomeLocalPose(id, anchor));
}

/** Сдвиг по пути снятия (e = 0…1) в собственных координатах детали. */
function offsetPose(p, path, e) {
  const v = rotVec((path.dx || 0) * e * p.sc, (path.dy || 0) * e * p.sc, p.ang);
  return { ...p, wx: p.wx + v.x, wy: p.wy + v.y, sc: p.sc * (1 + (path.ds || 0) * e) };
}

function lerpPose(a, b, e, lift) {
  return {
    ax: b.ax,
    ay: b.ay,
    wx: a.wx + (b.wx - a.wx) * e,
    wy: a.wy + (b.wy - a.wy) * e - lift * Math.sin(Math.PI * e),
    ang: a.ang + Math.atan2(Math.sin(b.ang - a.ang), Math.cos(b.ang - a.ang)) * e,
    sc: a.sc + (b.sc - a.sc) * e
  };
}

/**
 * Где деталь сейчас: { pose (мир), phase: home|fast|extract|fly|bench|drag, alpha }.
 * Пока деталь у мотора (fast/extract), она рисуется в drawEngine в своём слое.
 */
function getPartPoseState(id) {
  const bbox = getPartLocalBBox(id);
  const anchor = getBboxAnchor(bbox);
  const bench = getBenchPose(id, bbox);
  const op = engineAssembly.op;
  const drag = engineAssembly.drag;
  if (drag && drag.id === id && drag.moving) return { pose: getDragPose(id, bbox, bench), phase: "drag", alpha: 1 };
  if (drag && drag.id === id && drag.back) {
    const t = clamp01((performance.now() - drag.back.t0) / 260);
    if (t < 1) return { pose: lerpPose(drag.back.from, bench, easeInOut(t), 0), phase: "fly", alpha: 1 };
    engineAssembly.drag = null;
  }
  if (!op || op.id !== id) {
    if (isPartInstalled(id)) return { pose: getHomeWorldPose(id, anchor), phase: "home", alpha: 1 };
    return { pose: bench, phase: "bench", alpha: 1 };
  }
  const d = op.def;
  const u = getOpU(op);
  const home = getHomeWorldPose(id, anchor);
  const path = op.path;
  if (u <= d.uF) return { pose: home, phase: "fast", alpha: 1 };
  if (u <= d.uX) {
    const e = easeInOut((u - d.uF) / Math.max(1e-6, d.uX - d.uF));
    return { pose: offsetPose(home, path, e), phase: "extract", alpha: 1 - (path.fade || 0) * e };
  }
  const out = offsetPose(home, path, 1);
  const far = op.dir === "install" && op.fromPose ? op.fromPose : bench;
  const e = easeInOut((u - d.uX) / Math.max(1e-6, 1 - d.uX));
  const lift = (op.dir === "install" && op.fromPose ? 20 : 80) / Math.max(0.3, getViewScale());
  const alpha = 1 - (path.fade || 0) * (1 - e);
  return { pose: lerpPose(out, far, e, lift), phase: "fly", alpha };
}

/** Место детали — в двигателе (а не в снятой «родительской» детали на верстаке). */
function isHomeInEngine(id) {
  const parent = ASM_BY_ID[id] && ASM_BY_ID[id].parent;
  return !parent || isAssemblyPartInPlace(parent);
}

/** Деталь у мотора: поза в координатах разреза (для drawEngine / drawExhaustPipe) или null. */
function getAsmEngineLocalPose(id) {
  const op = engineAssembly.op;
  if (!op || op.id !== id || !isHomeInEngine(id)) return null;
  const st = getPartPoseState(id);
  if (st.phase !== "fast" && !(st.phase === "extract" && !ASM_TOWARD_VIEWER.has(id))) return null;
  return poseToLocal(st.pose);
}

// ───────────────────────────── верстак (экран) ─────────────────────────────

function getViewScale() {
  const rect = canvas.getBoundingClientRect();
  return rect.width / Math.max(1, canvas.width);
}

function screenToWorld(x, y) {
  return getWorldFromClient(x, y);
}

function worldToScreen(x, y) {
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + (x / Math.max(1, canvas.width)) * rect.width, y: rect.top + (y / Math.max(1, canvas.height)) * rect.height };
}

/** Верстак в экранных координатах: прямоугольник и ячейки по деталям. */
function getBenchLayout() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const mobile = typeof isMobileDevice !== "undefined" && isMobileDevice;
  const bottomReserve = mobile ? getMobileControlsHeight() + 8 : 16;
  const n = ASM_PARTS.length;
  const rightReserve = mobile ? 8 : 300;
  const avail = W - 16 - rightReserve - 16;
  // Деталей много (картер разбирается целиком): если в ряд не помещаются — два-три ряда.
  const minSlot = mobile ? 42 : 56;
  let rows = 1;
  let cols = n;
  let slot = Math.floor(avail / n);
  while (slot < minSlot && rows < 3) {
    rows += 1;
    cols = Math.ceil(n / rows);
    slot = Math.floor(avail / cols);
  }
  slot = Math.max(40, Math.min(108, slot));
  const pad = 8;
  const titleH = mobile ? 0 : 22;
  const labelH = slot >= 62 ? 16 : 0;
  const w = cols * slot + 2 * pad;
  const h = rows * (slot + labelH) + titleH + 2 * pad;
  const x = mobile ? Math.max(8, 0.5 * (W - w)) : 16;
  const y = H - bottomReserve - h;
  const slots = ASM_PARTS.map((p, i) => ({
    id: p.id,
    x: x + pad + (i % cols) * slot,
    y: y + pad + titleH + Math.floor(i / cols) * (slot + labelH),
    w: slot,
    h: slot + labelH
  }));
  return { x, y, w, h, slot, labelH, titleH, slots };
}

function isBenchVisible() {
  if (!isAssemblyEnabled()) return false;
  if (engineAssembly.mode || engineAssembly.op) return true;
  for (const p of ASM_PARTS) if (!isPartInstalled(p.id)) return true;
  return false;
}

function getBenchPose(id, bbox) {
  const L = getBenchLayout();
  const slot = L.slots.find((s) => s.id === id);
  const k = getViewScale();
  const bw = Math.max(1, bbox.x1 - bbox.x0);
  const bh = Math.max(1, bbox.y1 - bbox.y0);
  const box = slot.w - 16;
  const scScreen = Math.min(box / bw, box / bh, 0.6 * k);
  const center = screenToWorld(slot.x + 0.5 * slot.w, slot.y + 0.5 * slot.w);
  return { ax: 0.5 * (bbox.x0 + bbox.x1), ay: 0.5 * (bbox.y0 + bbox.y1), wx: center.x, wy: center.y, ang: 0, sc: scScreen / k };
}

/** Перетаскиваемая деталь: под курсором; ближе к мотору — в натуральную величину и с наклоном мотора. */
function getDragPose(id, bbox, bench) {
  const drag = engineAssembly.drag;
  const anchor = getBboxAnchor(bbox);
  const home = poseToWorld(getHomeLocalPose(id, anchor));
  const hs = worldToScreen(home.wx, home.wy);
  const dist = Math.hypot(drag.x - hs.x, drag.y - hs.y);
  const near = easeInOut(clamp01(1 - (dist - 60) / 360));
  const w = screenToWorld(drag.x, drag.y);
  return { ax: anchor.x, ay: anchor.y, wx: w.x, wy: w.y, ang: home.ang * near, sc: bench.sc + (1 - bench.sc) * near };
}

function isDragNearHome(id) {
  const drag = engineAssembly.drag;
  if (!drag) return false;
  const anchor = getBboxAnchor(getPartLocalBBox(id));
  const home = poseToWorld(getHomeLocalPose(id, anchor));
  const hs = worldToScreen(home.wx, home.wy);
  return Math.hypot(drag.x - hs.x, drag.y - hs.y) < 120;
}

function drawPartAtPose(id, pose, alpha = 1) {
  ctx.save();
  applyPose(pose);
  if (alpha < 1) ctx.globalAlpha *= Math.max(0, alpha);
  engineAssembly.drawingBench = true;
  try {
    drawAssemblyPartLocal(id);
  } finally {
    engineAssembly.drawingBench = false;
    ctx.restore();
  }
}

/** Мягкая тень под деталью на верстаке. */
function drawBenchShadow(slot, k) {
  const c = screenToWorld(slot.x + 0.5 * slot.w, slot.y + slot.w - 10);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(1, 0.22);
  const r = (0.38 * slot.w) / k;
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  grad.addColorStop(0, "rgba(0, 0, 0, 0.45)");
  grad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(-r, -r, 2 * r, 2 * r);
  ctx.restore();
}

function drawBenchFrame(L) {
  const a = screenToWorld(L.x, L.y);
  const b = screenToWorld(L.x + L.w, L.y + L.h);
  const k = getViewScale();
  ctx.save();
  // Столешница: тёмная сталь с кромкой, на ней резиновый коврик.
  ctx.beginPath();
  roundRectPath(a.x, a.y, b.x - a.x, b.y - a.y, 12 / k);
  const top = ctx.createLinearGradient(0, a.y, 0, b.y);
  top.addColorStop(0, "rgba(46, 52, 62, 0.96)");
  top.addColorStop(1, "rgba(22, 26, 33, 0.96)");
  ctx.fillStyle = top;
  ctx.fill();
  ctx.strokeStyle = "rgba(170, 182, 200, 0.35)";
  ctx.lineWidth = 1.2 / k;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(a.x + 10 / k, a.y + 1.5 / k);
  ctx.lineTo(b.x - 10 / k, a.y + 1.5 / k);
  ctx.strokeStyle = "rgba(230, 238, 250, 0.18)";
  ctx.stroke();
  const m0 = screenToWorld(L.x + 6, L.y + 6 + L.titleH);
  const m1 = screenToWorld(L.x + L.w - 6, L.y + L.h - 6);
  ctx.beginPath();
  roundRectPath(m0.x, m0.y, m1.x - m0.x, m1.y - m0.y, 8 / k);
  ctx.fillStyle = "rgba(14, 26, 24, 0.9)";
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = "rgba(120, 190, 170, 0.07)";
  ctx.lineWidth = 1 / k;
  ctx.beginPath();
  for (let x = m0.x; x < m1.x; x += 12 / k) {
    ctx.moveTo(x, m0.y);
    ctx.lineTo(x, m1.y);
  }
  for (let y = m0.y; y < m1.y; y += 12 / k) {
    ctx.moveTo(m0.x, y);
    ctx.lineTo(m1.x, y);
  }
  ctx.stroke();
  ctx.restore();
  ctx.font = `600 ${Math.round(11.5 / k)}px Inter, Arial, sans-serif`;
  ctx.textBaseline = "middle";
  if (L.titleH) {
    ctx.textAlign = "left";
    const t = screenToWorld(L.x + 12, L.y + 4 + 0.5 * L.titleH);
    ctx.fillStyle = "rgba(226, 234, 246, 0.92)";
    ctx.fillText("ВЕРСТАК", t.x, t.y);
    ctx.font = `${Math.round(11 / k)}px Inter, Arial, sans-serif`;
    ctx.fillStyle = "rgba(170, 186, 210, 0.75)";
    ctx.fillText("перетащите деталь на двигатель или нажмите на неё", t.x + 64 / k, t.y);
  }
  ctx.font = `${Math.round(11 / k)}px Inter, Arial, sans-serif`;
  for (const s of L.slots) {
    const off = !isPartInstalled(s.id) || isPartAnimating(s.id);
    const hov = engineAssembly.hover && engineAssembly.hover.where === "bench" && engineAssembly.hover.id === s.id;
    const p0 = screenToWorld(s.x + 3, s.y + 3);
    const p1 = screenToWorld(s.x + s.w - 3, s.y + s.w - 3);
    if (hov) {
      ctx.beginPath();
      roundRectPath(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y, 8 / k);
      ctx.fillStyle = engineAssembly.hover.ok ? "rgba(90, 170, 255, 0.16)" : "rgba(255, 110, 90, 0.12)";
      ctx.fill();
      ctx.strokeStyle = engineAssembly.hover.ok ? "rgba(150, 200, 255, 0.85)" : "rgba(255, 140, 120, 0.7)";
      ctx.lineWidth = 1.2 / k;
      ctx.stroke();
    } else if (!off) {
      // Пустое место на коврике: контур, куда положить деталь.
      ctx.beginPath();
      roundRectPath(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y, 8 / k);
      ctx.setLineDash([3 / k, 4 / k]);
      ctx.strokeStyle = "rgba(120, 170, 160, 0.25)";
      ctx.lineWidth = 1 / k;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (off && !isPartAnimating(s.id)) drawBenchShadow(s, k);
    if (L.labelH) {
      const lp = screenToWorld(s.x + 0.5 * s.w, s.y + s.w + 0.5 * L.labelH);
      ctx.textAlign = "center";
      ctx.fillStyle = off ? "rgba(226, 236, 250, 0.95)" : "rgba(140, 160, 176, 0.38)";
      ctx.fillText(getPartShort(s.id), lp.x, lp.y);
    }
  }
  ctx.restore();
}

/** Подсветка детали под курсором в разрезе: сама деталь светлеет, вокруг — пунктир. */
function drawEngineHoverHighlight() {
  const h = engineAssembly.hover;
  if (!h || h.where !== "engine") return;
  const bb = getPartLocalBBox(h.id);
  const pose = getPartPoseState(h.id).pose;
  const k = getViewScale();
  ctx.save();
  applyPose(pose);
  if (h.ok && h.id !== "caseHalf" && h.id !== "caseLeft") {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.16 + 0.06 * Math.sin(performance.now() / 160);
    engineAssembly.drawingBench = true;
    try {
      drawAssemblyPartLocal(h.id);
    } finally {
      engineAssembly.drawingBench = false;
    }
    ctx.restore();
  }
  ctx.beginPath();
  roundRectPath(bb.x0 - 4, bb.y0 - 4, bb.x1 - bb.x0 + 8, bb.y1 - bb.y0 + 8, 8);
  ctx.setLineDash([6 / k, 4 / k]);
  ctx.strokeStyle = h.ok ? "rgba(130, 190, 255, 0.9)" : "rgba(255, 120, 100, 0.85)";
  ctx.lineWidth = 1.6 / k / pose.sc;
  ctx.stroke();
  ctx.restore();
}

/** Пока деталь тащат: призрак на её месте в двигателе. */
function drawDragGhost() {
  const drag = engineAssembly.drag;
  if (!drag || !drag.moving) return;
  const id = drag.id;
  const bb = getPartLocalBBox(id);
  const home = poseToWorld(getHomeLocalPose(id, getBboxAnchor(bb)));
  const near = isDragNearHome(id);
  const ok = !getInstallBlocker(id);
  const k = getViewScale();
  ctx.save();
  applyPose(home);
  ctx.globalAlpha = near ? 0.4 : 0.2;
  engineAssembly.drawingBench = true;
  try {
    drawAssemblyPartLocal(id);
  } finally {
    engineAssembly.drawingBench = false;
  }
  ctx.globalAlpha = 1;
  ctx.beginPath();
  roundRectPath(bb.x0 - 5, bb.y0 - 5, bb.x1 - bb.x0 + 10, bb.y1 - bb.y0 + 10, 9);
  ctx.setLineDash([7 / k, 5 / k]);
  ctx.lineDashOffset = -performance.now() / 40;
  ctx.strokeStyle = !ok ? "rgba(255, 120, 100, 0.9)" : near ? "rgba(120, 255, 170, 0.95)" : "rgba(130, 190, 255, 0.7)";
  ctx.lineWidth = 2 / k;
  ctx.stroke();
  ctx.restore();
}

function drawAssemblyTooltip() {
  const h = engineAssembly.hover;
  const ptr = engineAssembly.pointer;
  if (!h || !ptr || engineAssembly.drag) return;
  const part = ASM_BY_ID[h.id];
  const title = getPartTitle(h.id);
  const lines = h.ok
    ? [h.where === "engine" ? `${title} — снять` : `${title} — поставить`, `${part.how} · ${part.tool}`]
    : [title, h.why];
  const k = getViewScale();
  ctx.save();
  ctx.font = `${Math.round(12 / k)}px Inter, Arial, sans-serif`;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16 / k;
  const lh = 17 / k;
  const hgt = lines.length * lh + 8 / k;
  const leftward = ptr.x + 16 + w * k > window.innerWidth - 8;
  const up = ptr.y - 18 - hgt * k < 4;
  const p = screenToWorld(leftward ? ptr.x - 16 - w * k : ptr.x + 16, up ? ptr.y + 22 + hgt * k : ptr.y - 14);
  ctx.beginPath();
  roundRectPath(p.x, p.y - hgt, w, hgt, 7 / k);
  ctx.fillStyle = "rgba(12, 16, 26, 0.94)";
  ctx.fill();
  ctx.strokeStyle = h.ok ? "rgba(120, 176, 255, 0.8)" : "rgba(255, 120, 100, 0.8)";
  ctx.lineWidth = 1 / k;
  ctx.stroke();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  lines.forEach((line, i) => {
    ctx.fillStyle = i === 0 ? (h.ok ? "#d6e6ff" : "#ffd0c8") : (h.ok ? "rgba(180, 196, 220, 0.85)" : "#ffb3a6");
    ctx.fillText(line, p.x + 8 / k, p.y - hgt + 4 / k + lh * (i + 0.5));
  });
  ctx.restore();
}

/** Подпись текущего шага у детали: «Откручиваю гайки головки · 3/5». */
function drawOpCaption() {
  const op = engineAssembly.op;
  if (!op) return;
  const text = getOpStageText(op);
  if (!text) return;
  const st = getPartPoseState(op.id);
  const bb = getPartLocalBBox(op.id);
  const c = st.pose;
  const top = rotVec(0, ((bb.y0 - bb.y1) * 0.5 - 14) * c.sc, c.ang);
  const s = worldToScreen(c.wx + top.x, c.wy + top.y);
  const k = getViewScale();
  const sx = Math.max(150, Math.min(window.innerWidth - 150, s.x));
  const sy = Math.max(118, s.y);
  const p = screenToWorld(sx, sy);
  ctx.save();
  ctx.font = `600 ${Math.round(12 / k)}px Inter, Arial, sans-serif`;
  const w = ctx.measureText(text).width + 22 / k;
  const h = 22 / k;
  ctx.beginPath();
  roundRectPath(p.x - w / 2, p.y - h, w, h, 11 / k);
  ctx.fillStyle = "rgba(40, 30, 14, 0.9)";
  ctx.fill();
  ctx.strokeStyle = "rgba(230, 180, 90, 0.8)";
  ctx.lineWidth = 1 / k;
  ctx.stroke();
  // Полоска прогресса операции.
  const t = getOpTime(op);
  ctx.fillStyle = "rgba(255, 200, 110, 0.85)";
  ctx.fillRect(p.x - w / 2 + 8 / k, p.y - 3 / k, (w - 16 / k) * t, 1.6 / k);
  ctx.fillStyle = "#ffe6bc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, p.x, p.y - h / 2 - 1 / k);
  ctx.restore();
}

function getOpStageText(op) {
  const d = op.def;
  const stage = getOpStage(op);
  let text = d.stages[stage];
  if (!text) text = d.stages.find(Boolean) || d.name;
  if (op.dir === "install") {
    text = ["Затягиваю крепёж", "Ставлю на место", "Несу к двигателю"][stage];
    if (stage === 0 && op.fasteners.count) text = `Затягиваю ${getFastenerNoun(op.id)} крест-накрест`;
    if (op.id === "plug" && stage === 1) text = "Вкручиваю свечу от руки, затем ключом";
    if (op.id === "piston" && stage === 0) text = "Вставляю палец и стопорное кольцо";
  }
  if (stage === 0 && op.fasteners.count > 1) {
    const u = getOpU(op);
    const done = Math.min(op.fasteners.count, Math.floor((op.dir === "remove" ? u : d.uF - u) / Math.max(1e-6, d.uF) * op.fasteners.count + 1));
    text += ` · ${done}/${op.fasteners.count}`;
  }
  return text;
}

function getFastenerNoun(id) {
  return { head: "гайки головки", cylinder: "гайки основания", reed: "гайки фланца", caseHalf: "болты картера", caseLeft: "крепления двигателя", pipe: "пружины" }[id] || "крепёж";
}

// ───────────────────────────── крепёж в движении ─────────────────────────────

/** Ход откручивания i-го из n крепежей при u (0 — затянут, 1 — снят). */
function getFastenerProgress(i, n, uF, u) {
  if (uF <= 0) return 1;
  // Крест-накрест: окна чуть перекрываются, порядок — через один.
  const order = [];
  for (let k = 0; k < n; k += 2) order.push(k);
  for (let k = 1; k < n; k += 2) order.push(k);
  const slot = order.indexOf(i);
  const span = uF / Math.max(1, n);
  const t0 = slot * span * 0.85;
  const t1 = t0 + span * 1.6;
  return clamp01((u - t0) / Math.max(1e-6, t1 - t0));
}

/** Рисует откручиваемый крепёж текущей операции (вызывается из drawEngine, координаты разреза). */
function drawAssemblyFasteners() {
  // Пружины трубы на месте видно всегда.
  if (isAssemblyPartInPlace("pipe") && isAssemblyEnabled()) for (const s of getPipeSprings()) drawExhaustSpring(s, 0);
  const op = engineAssembly.op;
  if (!op || !op.fasteners.list.length) return;
  const u = getOpU(op);
  const uF = op.def.uF;
  if (u > uF + 1e-6 && op.id !== "piston") return;
  const list = op.fasteners.list;
  ctx.save();
  if (op.id === "piston") {
    drawPistonPinFasteners(op, u, uF);
    ctx.restore();
    return;
  }
  list.forEach((fa, i) => {
    const p = getFastenerProgress(i, list.length, uF, u);
    if (p >= 1) return;
    if (fa.kind === "nut") drawSpinningNut(fa, p);
    else if (fa.kind === "bolt") drawSpinningBolt(fa, p);
    else if (fa.kind === "spring") drawExhaustSpring(fa, p);
  });
  ctx.restore();
}

function drawSpinningNut(fa, p) {
  // Гайка идёт вверх по резьбе шпильки и в конце снимается.
  const rise = fa.lift * Math.min(1, p / 0.8);
  const alpha = p < 0.8 ? 1 : 1 - (p - 0.8) / 0.2;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(fa.x, fa.y);
  ctx.rotate(fa.ang);
  // Резьба шпильки, открывающаяся под гайкой.
  ctx.fillStyle = "#b7c1d0";
  ctx.fillRect(-fa.w * 0.22, -rise, fa.w * 0.44, rise + fa.h);
  ctx.fillStyle = "rgba(20, 26, 36, 0.4)";
  for (let y = -rise; y < fa.h; y += 2) ctx.fillRect(-fa.w * 0.22, y, fa.w * 0.44, 0.7);
  drawNutSide(0, -rise, fa.w, fa.h);
  // Блик бегает по граням — гайка вращается.
  const ph = (p * 9) % 1;
  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.fillRect(-fa.w / 2 + ph * fa.w * 0.8, -rise + 1, fa.w * 0.16, fa.h - 1.5);
  ctx.restore();
}

function drawSpinningBolt(fa, p) {
  // Болт выворачивается «на нас»: растёт и крутится, в конце исчезает.
  const alpha = p < 0.75 ? 1 : 1 - (p - 0.75) / 0.25;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(fa.x, fa.y);
  ctx.rotate(p * Math.PI * 8);
  const r = fa.r * (1 + 0.5 * p);
  // Стержень болта в тени под головкой.
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.3, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(0, 0, 0, ${0.25 * p})`;
  ctx.fill();
  drawBoltHead(0, 0, r);
  ctx.restore();
  if (p > 0.05) {
    // Пустое отверстие под болт.
    ctx.beginPath();
    ctx.arc(fa.x, fa.y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(8, 10, 14, ${Math.min(1, p * 2)})`;
    ctx.fill();
  }
}

/** Пружина трубы: p=0 — на крючках, дальше растягивается и снимается. */
function drawExhaustSpring(s, p) {
  const stretch = p < 0.6 ? p / 0.6 : 1;
  const alpha = p < 0.6 ? 1 : 1 - (p - 0.6) / 0.4;
  if (alpha <= 0) return;
  // Крючок на трубе оттягивают в сторону от трубы.
  const x1 = s.x1 + 12 * stretch;
  const y1 = s.y1 + s.out * 9 * stretch;
  const dx = x1 - s.x0;
  const dy = y1 - s.y0;
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;
  const coils = 9;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(s.x0, s.y0);
  for (let i = 0; i <= coils * 2; i += 1) {
    const t = 0.12 + 0.76 * (i / (coils * 2));
    const a = (i % 2 ? 1 : -1) * 3.2;
    ctx.lineTo(s.x0 + ux * L * t + nx * a, s.y0 + uy * L * t + ny * a);
  }
  ctx.lineTo(x1, y1);
  ctx.strokeStyle = "#c9d2df";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  for (const [x, y] of [[s.x0, s.y0], [x1, y1]]) {
    ctx.beginPath();
    ctx.arc(x, y, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = "#8e9aac";
    ctx.fill();
  }
  ctx.restore();
}

/** Стопорное кольцо выскакивает, палец выходит из бобышек (к зрителю). */
function drawPistonPinFasteners(op, u, uF) {
  const pose = poseToLocal(getPartPoseState("piston").pose);
  const yRef = getPistonRefY();
  const wr = getWristPinPos(yRef);
  ctx.save();
  applyPose(pose);
  const clipP = clamp01(u / (uF * 0.4));
  if (clipP < 1) {
    // Стопор: кольцо у бобышки, сжимается круглогубцами и вылетает.
    const a = clipP * clipP;
    const x = wr.x - 16 - a * 40;
    const y = wr.y - 4 - a * 26 + a * a * 30;
    ctx.globalAlpha = 1 - clamp01((clipP - 0.6) / 0.4);
    ctx.beginPath();
    ctx.arc(x, y, 5.5 * (1 - 0.25 * Math.min(1, clipP * 3)), 0.5, Math.PI * 2 - 0.5);
    ctx.strokeStyle = "#e3e8f0";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  const pinP = clamp01((u - uF * 0.4) / (uF * 0.6));
  if (u <= uF && pinP > 0) {
    // Палец выходит «на нас»: торец растёт и тает, за ним пустое отверстие бобышки.
    ctx.beginPath();
    ctx.arc(wr.x, wr.y, rodDims().wristR * 0.95, 0, Math.PI * 2);
    ctx.fillStyle = "#121822";
    ctx.fill();
    ctx.globalAlpha = 1 - pinP;
    ctx.translate(wr.x + pinP * 10, wr.y + pinP * 6);
    ctx.scale(1 + pinP * 0.7, 1 + pinP * 0.7);
    drawWristPin({ x: 0, y: 0 });
  }
  ctx.restore();
}

// ───────────────────────────── отрисовка в двигателе ─────────────────────────────

/**
 * Снимаемая деталь, пока она у мотора: рисуется на своём месте в стопке (main.js → drawEngine),
 * иначе цилиндр закрыл бы поршень.
 */
function drawAsmPartInEngine(id) {
  const pose = getAsmEngineLocalPose(id);
  if (!pose) return false;
  ctx.save();
  applyPose(pose);
  try {
    drawAssemblyPartLocal(id);
  } finally {
    ctx.restore();
  }
  return true;
}

/**
 * Без правой половины картера видно левую изнутри: стенка в тени, на привалочной плоскости —
 * прокладка (или голая плоскость), по оси вала — подшипник и сальник в гнёздах (их закрывают
 * щёки, пока стоит коленвал). Рисуется, пока левая половина на месте.
 */
function drawOpenCaseOverlay(g) {
  if (isAssemblyPartInPlace("caseHalf") && !isPartAnimating("caseHalf")) return;
  const op = engineAssembly.op;
  if (op && op.id === "caseHalf" && getPartPoseState("caseHalf").phase === "fast") return;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const R = getCrankcaseOuterR();
  drawCaseInsideShade(g);
  const inPlace = (id) => isAssemblyPartInPlace(id);
  if (inPlace("caseGasket")) drawCaseGasket(g, getCaseGasketBolts(g));
  else {
    // Голая привалочная плоскость разъёма с остатками герметика.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R - 4, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(205, 214, 228, 0.55)";
    ctx.lineWidth = 2.4;
    ctx.setLineDash([16, 3, 4, 3]);
    ctx.stroke();
    ctx.restore();
  }
  if (!inPlace("crank")) drawCaseAxisSeats(cx, cy, { bearing: inPlace("bearingL"), seal: inPlace("sealL") });
}

// ───────────────────────────── оверлей ─────────────────────────────

/** Детали не в двигателе: на верстаке, в полёте, в руке. */
function drawAssemblyOverlay() {
  if (!isAssemblyEnabled()) return;
  // Верстак (стол, детали в полёте, подписи) — только на экране разборки (Э1.9). На стенде мотор
  // рисуется как есть: снятых деталей на нём нет, а операции при уходе с верстака заморожены.
  if (!screenAllows("assembly")) return;
  stepAssembly();
  syncAssemblyUiProgress();
  if (engineAssembly.mode) drawEngineHoverHighlight();
  if (isBenchVisible()) {
    assemblyDebugCounters.benchFrames += 1;
    const L = getBenchLayout();
    drawBenchFrame(L);
    const op = engineAssembly.op;
    const later = [];
    for (const p of ASM_PARTS) {
      const id = p.id;
      const parent = p.parent;
      const st = getPartPoseState(id);
      if (st.phase === "home") continue;
      // У мотора деталь рисует drawEngine (на своём месте в стопке).
      if (isHomeInEngine(id) && (st.phase === "fast" || (st.phase === "extract" && !ASM_TOWARD_VIEWER.has(id)))) continue;
      // Свеча в снятой ГБЦ и шатун в снятом коленвале рисуются вместе с ними.
      if (isPartInstalled(id) && parent && !isAssemblyPartInPlace(parent) && !(op && op.id === id)) continue;
      if (st.phase === "bench") drawPartAtPose(id, st.pose, st.alpha);
      else later.push([id, st]);
    }
    drawDragGhost();
    for (const [id, st] of later) drawPartAtPose(id, st.pose, st.alpha);
  }
  drawOpCaption();
  if (engineAssembly.mode) drawAssemblyTooltip();
}

// ───────────────────────────── указатель ─────────────────────────────

function getBenchHit(clientX, clientY) {
  if (!isBenchVisible()) return null;
  const L = getBenchLayout();
  if (clientX < L.x || clientX > L.x + L.w || clientY < L.y || clientY > L.y + L.h) return null;
  for (const s of L.slots) if (clientX >= s.x && clientX <= s.x + s.w && clientY >= s.y && clientY <= s.y + s.h) return { id: s.id, inBench: true };
  return { id: null, inBench: true };
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / Math.max(1e-6, dx * dx + dy * dy)));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** Какая деталь в разрезе под точкой (координаты разреза). */
function getEnginePartAt(x, y) {
  const inBox = (id, pad = 0) => {
    const b = getPartLocalBBox(id);
    return x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
  };
  const g = getEngineBodyGeom();
  if (isAssemblyPartInPlace("plug") && inBox("plug", 2)) return "plug";
  if (isAssemblyPartInPlace("pipe") && isPointOnExhaustPipe(x, y)) return "pipe";
  if (isAssemblyPartInPlace("head") && inBox("head")) return "head";
  if (isAssemblyPartInPlace("reed") && inBox("reed")) return "reed";
  if (isAssemblyPartInPlace("piston")) {
    // В системе координат поршня (он может висеть на шатуне под углом).
    const bb = getPartLocalBBox("piston");
    const pose = getHomeLocalPose("piston", getBboxAnchor(bb));
    const v = rotVec(x - pose.wx, y - pose.wy, -pose.ang);
    const px = pose.ax + v.x;
    const py = pose.ay + v.y;
    if (px >= bb.x0 && px <= bb.x1 && py >= bb.y0 && py <= bb.y1) return "piston";
  }
  if (isAssemblyPartInPlace("crank")) {
    const a = getVisCrankAngle();
    const pin = getCrankPinPos(a);
    if (isAssemblyPartInPlace("rod")) {
      const chi = freeRod.mode !== "guided" ? freeRod.chi : getGuidedRodChi(a);
      const L = engineGeom.rodLength;
      if (pointToSegmentDist(x, y, pin.x, pin.y, pin.x + Math.cos(chi) * L, pin.y + Math.sin(chi) * L) < rodDims().shankBig + 4) {
        // Шатун снимается только с коленвалом.
        return "crank";
      }
    }
    if (Math.hypot(x - engineGeom.crankcaseCx, y - engineGeom.crankcaseCy) <= getCrankWebRadius()) return "crank";
  }
  if (isAssemblyPartInPlace("cylinder") && inBox("cylinder") && y >= g.jointY && y <= g.cylinderSkirtBottomY) return "cylinder";
  const d = Math.hypot(x - engineGeom.crankcaseCx, y - engineGeom.crankcaseCy);
  if (isAssemblyPartInPlace("caseHalf")) {
    if (d <= getCrankcaseOuterR() + 14) return "caseHalf";
  } else if (isAssemblyPartInPlace("caseLeft")) {
    // Раскрытый картер: по оси — подшипник (сальник за ним), на разъёме — прокладка.
    const r = getCaseAxisRadiiPx();
    if (!isAssemblyPartInPlace("crank")) {
      if (isAssemblyPartInPlace("bearingL") && d <= r.bearingOut) return "bearingL";
      if (isAssemblyPartInPlace("sealL") && d <= r.sealOut) return "sealL";
    }
    const gr = getCaseGasketRadii();
    if (isAssemblyPartInPlace("caseGasket") && d >= gr.r0 - 3 && d <= gr.r1 + 3) return "caseGasket";
    if (d <= getCrankcaseOuterR() + 14) return "caseLeft";
  }
  return null;
}

/** Точка на трубе (координаты разреза): рядом с осью трассы в пределах радиуса. */
function isPointOnExhaustPipe(x, y) {
  if (!exhaustPipe.initialized) return false;
  const R = buildExhaustPipeRoute();
  const k = getExhaustPxPerMm();
  for (let i = 0; i < R.n; i += 2) {
    const r = (0.5 * getExhaustPipeDiameterAt(R.s[i]) + 2) * k;
    const dx = x - R.x[i];
    const dy = y - R.y[i];
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}

function computeAssemblyHover(clientX, clientY, worldPos) {
  const bench = getBenchHit(clientX, clientY);
  if (bench) {
    if (!bench.id) return null;
    if (isPartInstalled(bench.id)) return { where: "bench", id: bench.id, ok: false, why: "стоит на двигателе" };
    const why = getCommonBlocker() || getInstallBlocker(bench.id);
    return { where: "bench", id: bench.id, ok: !why || why === "…", why };
  }
  if (!engineAssembly.mode) return null;
  const local = typeof REG.engineLocalFromWorld === "function" ? REG.engineLocalFromWorld(worldPos.x, worldPos.y) : worldPos;
  const id = getEnginePartAt(local.x, local.y);
  if (!id) return null;
  const why = getCommonBlocker() || getRemoveBlocker(id);
  return { where: "engine", id, ok: !why || why === "…", why };
}

/** Нажатие на холст: true — событие обработано (деталь снята, начато перетаскивание и т.п.). */
function handleAssemblyPointerDown(event, worldPos) {
  if (!isAssemblyEnabled()) return false;
  const bench = getBenchHit(event.clientX, event.clientY);
  if (bench) {
    if (bench.id) {
      if (isPartInstalled(bench.id)) showAssemblyMessage(`${ASM_BY_ID[bench.id].name} стоит на двигателе`, false);
      else if (!engineAssembly.op) engineAssembly.drag = { id: bench.id, sx: event.clientX, sy: event.clientY, x: event.clientX, y: event.clientY, moving: false };
    }
    return true;
  }
  if (!engineAssembly.mode) return false;
  const local = typeof REG.engineLocalFromWorld === "function" ? REG.engineLocalFromWorld(worldPos.x, worldPos.y) : worldPos;
  const id = getEnginePartAt(local.x, local.y);
  if (!id) return false;
  removeAssemblyPart(id);
  engineAssembly.hover = computeAssemblyHover(event.clientX, event.clientY, worldPos);
  return true;
}

function handleAssemblyPointerMove(event) {
  if (!isAssemblyEnabled()) return;
  engineAssembly.pointer = { x: event.clientX, y: event.clientY };
  const drag = engineAssembly.drag;
  if (drag && !drag.back) {
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moving && Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > 6) drag.moving = true;
    if (drag.moving) {
      engineAssembly.hover = null;
      canvas.style.cursor = "grabbing";
      return;
    }
  }
  if (event.target !== canvas) {
    engineAssembly.hover = null;
    return;
  }
  engineAssembly.hover = computeAssemblyHover(event.clientX, event.clientY, getWorldFromClient(event.clientX, event.clientY));
  const h = engineAssembly.hover;
  canvas.style.cursor = h ? (h.ok ? (h.where === "bench" ? "grab" : "pointer") : "not-allowed") : "";
}

function handleAssemblyPointerUp(event) {
  const drag = engineAssembly.drag;
  if (!drag || drag.back) return;
  canvas.style.cursor = "";
  if (!drag.moving) {
    // Просто нажали — поставить на место.
    engineAssembly.drag = null;
    installAssemblyPart(drag.id);
    return;
  }
  drag.x = event.clientX;
  drag.y = event.clientY;
  const bbox = getPartLocalBBox(drag.id);
  const pose = getDragPose(drag.id, bbox, getBenchPose(drag.id, bbox));
  if (isDragNearHome(drag.id)) {
    engineAssembly.drag = null;
    if (installAssemblyPart(drag.id, false, { fromPose: pose })) return;
  }
  // Мимо или нельзя — деталь возвращается на коврик.
  engineAssembly.drag = { id: drag.id, back: { t0: performance.now(), from: pose } };
}

// ───────────────────────────── панель ─────────────────────────────

function setAssemblyMode(on) {
  engineAssembly.mode = Boolean(on) && isAssemblyEnabled();
  if (!engineAssembly.mode) {
    engineAssembly.hover = null;
    canvas.style.cursor = "";
  }
  updateAssemblyUi();
}

function getPartRowState(id) {
  const on = isPartInstalled(id);
  if (engineAssembly.op && engineAssembly.op.id === id) return { state: "busy", action: null, why: null };
  const why = on ? getRemoveBlocker(id) : getInstallBlocker(id);
  return { state: on ? "on" : "off", action: on ? "remove" : "install", why };
}

function updateAssemblyUi() {
  const ui = engineAssembly.ui;
  if (!ui) return;
  ui.btn.classList.toggle("active", engineAssembly.mode);
  const removed = getRemovedPartNames();
  ui.btn.textContent = engineAssembly.mode ? "Разборка ✓" : removed.length ? `Разборка (${removed.length})` : "Разборка";
  ui.bar.hidden = !engineAssembly.mode;
  ui.status.textContent = removed.length
    ? (removed.length === ASM_PARTS.length ? "Двигатель полностью разобран" : `Снято деталей: ${removed.length} из ${ASM_PARTS.length}`)
    : "Двигатель собран";
  for (const p of ASM_PARTS) {
    const row = ui.rows[p.id];
    const st = getPartRowState(p.id);
    row.dataset.state = st.state;
    row.classList.toggle("blocked", Boolean(st.why));
    row.title = st.why || `${p.how} · ${p.tool}`;
    row.querySelector(".asm-act").textContent = st.state === "busy" ? "…" : st.state === "on" ? "Снять" : "Поставить";
    const part = getSlotPart(p.id);
    const sub = row.querySelector(".asm-sub");
    const subText = part && !part.stock ? part.short : p.tool;
    if (sub.textContent !== subText) sub.textContent = subText;
    row.classList.toggle("custom", Boolean(part && !part.stock));
    // Склад: снятую деталь (на верстаке) можно заменить экземпляром со склада или новой.
    // Стоящую на моторе — нельзя: сначала снять (правило верстака).
    const swap = row.querySelector(".asm-swap");
    const canSwap = st.state === "off";
    swap.hidden = !canSwap;
    if (canSwap) renderSwapOptions(p.id, swap.querySelector("select"));
  }
  const nonStock = countNonStockParts();
  ui.build.textContent = `Масса деталей ${engineBuild.massKg.toFixed(2)} кг · ${nonStock ? `не штатных: ${nonStock}` : "все детали штатные"}`;
  renderPartCard();
}

const SWAP_GROUP_LABEL = {
  cur: "Снята с мотора (лежит на верстаке)",
  stock: "Склад",
  new: "Новая из каталога — временно, до магазина (Э5)"
};

/** Список склада для места slot: стоящий экземпляр, склад с состоянием, новые из каталога. */
function renderSwapOptions(slot, sel) {
  const choices = listSlotChoices(slot);
  const sig = choices.map((c) => `${c.value}|${c.label}`).join("\n");
  if (sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  let html = "";
  for (const g of ["cur", "stock", "new"]) {
    const items = choices.filter((c) => c.group === g);
    if (!items.length) continue;
    html += `<optgroup label="${escapeHtml(SWAP_GROUP_LABEL[g])}">`
      + items.map((c) => `<option value="${escapeHtml(c.value)}">${escapeHtml(c.label)}</option>`).join("")
      + "</optgroup>";
  }
  sel.innerHTML = html;
  sel.value = "cur";
}

/** Карточка детали: что это, что меняет, с чем не дружит. */
function renderPartCard() {
  const ui = engineAssembly.ui;
  if (!ui) return;
  const id = ui.bar.hidden ? null : ui.focus;
  const part = id ? getSlotPart(id) : null;
  ui.card.hidden = !part;
  if (!part) return;
  if (ui.card.classList.contains("asm-pop")) {
    const row = ui.rows[id].getBoundingClientRect();
    const bar = ui.bar.getBoundingClientRect();
    ui.card.style.left = `${Math.round(bar.right + 10)}px`;
    ui.card.style.top = `${Math.round(Math.max(8, Math.min(window.innerHeight - 220, row.top - 6)))}px`;
  }
  const issues = getEngineBuildIssues(id);
  const inst = getSlotInstance(id);
  const html = `<div class="asm-card-title">${escapeHtml(part.name)}</div>`
    + `<div class="asm-card-desc">${escapeHtml(part.desc)}</div>`
    + `<div class="asm-card-effect">${escapeHtml(part.effect)}</div>`
    + `<div class="asm-card-meta">${part.massKg < 0.1 ? `${Math.round(part.massKg * 1000)} г` : `${part.massKg.toFixed(2)} кг`}${part.stock ? " · штатная" : ""}</div>`
    + (inst ? `<div class="asm-card-meta">Экземпляр: ${escapeHtml(instanceLabel(inst))} · ${inst.hours.toFixed(2)} ч</div>` : "")
    + issues.map((i) => `<div class="asm-card-issue ${i.level}">${escapeHtml(i.text)}</div>`).join("");
  if (ui.cardHtml !== html) {
    ui.card.innerHTML = html;
    ui.cardHtml = html;
  }
}

function escapeHtml(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
}

/**
 * Замена детали со склада: на место slot — экземпляр со склада (value «uid:…») или новая деталь
 * каталога («new:…», временно до магазина Э5). Только снятую (на верстаке) и на заглушенном
 * моторе; снятый экземпляр уходит на склад со своим износом, поставленный приносит свой.
 */
function swapAssemblyPart(slot, value) {
  const choice = parseSlotChoice(value);
  if (!choice) return false;
  if (isPartInstalled(slot)) {
    showAssemblyMessage("Сначала снимите деталь с двигателя", true);
    return false;
  }
  if (isEngineTurning()) {
    showAssemblyMessage("Сначала заглушите двигатель — вал ещё крутится", true);
    return false;
  }
  const r = swapSlotPart(slot, choice);
  if (!r.ok) {
    showAssemblyMessage(`Не заменено: ${r.error}`, true);
    return false;
  }
  onEnginePartsReplaced([slot]);
  const part = getSlotPart(slot);
  const err = getBuildErrorFor(slot);
  const from = "uid" in choice ? `Со склада: ${part.name} (${r.installed.uid})` : `Новая: ${part.name} (${r.installed.uid})`;
  showAssemblyMessage(err ? `${part.name}: ${err}` : `${from}; ${r.removed.uid} — на склад`, Boolean(err));
  return true;
}

/** Панель «Поршень, кольцо, цилиндр»: какие стоят цилиндр и поршень, какой зазор им нужен. */
function updatePartsReadout() {
  const el = document.getElementById("partsReadout");
  if (!el) return;
  const cyl = getSlotPart("cylinder");
  const pis = getSlotPart("piston");
  el.textContent = `${cyl ? cyl.name : "—"} · ${pis ? pis.name : "—"}. Холодный зазор для этой пары ≈${engineBuild.recommendedClearanceMm.toFixed(3)} мм. Детали меняются на верстаке («Разборка»).`;
}

/**
 * Детали заменены (верстак, конфиг). Износ поставленных экземпляров уже в физике
 * (profile-store.swapSlotPart) — здесь только интерфейс.
 */
function onEnginePartsReplaced() {
  updateAssemblyUi();
}

/** Прогресс текущей операции в панели (каждый кадр). */
function syncAssemblyUiProgress() {
  const ui = engineAssembly.ui;
  if (!ui || ui.bar.hidden) return;
  const op = engineAssembly.op;
  if (!op) {
    if (ui.opShown) {
      ui.op.classList.remove("show");
      ui.opShown = false;
    }
    return;
  }
  if (!ui.opShown) {
    ui.op.classList.add("show");
    ui.opShown = true;
  }
  const text = `${op.def.name}: ${getOpStageText(op)}`;
  if (ui.opText.textContent !== text) ui.opText.textContent = text;
  ui.opBar.style.width = `${(getOpTime(op) * 100).toFixed(1)}%`;
}

function initEngineAssembly() {
  if (!isAssemblyEnabled()) return;
  loadEngineAssembly();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "assemblyToggle";
  btn.className = "engine-switch assembly-switch";
  btn.title = "Разборка и сборка двигателя";
  btn.addEventListener("click", () => setAssemblyMode(!engineAssembly.mode));
  document.body.appendChild(btn);

  const bar = document.createElement("div");
  bar.className = "assembly-bar";
  bar.hidden = true;
  const rows = ASM_DISASSEMBLY_ORDER.map((id, i) => {
    const p = ASM_BY_ID[id];
    return `<li class="asm-row" data-id="${id}"><span class="asm-num">${i + 1}</span><span class="asm-name">${p.short}<small class="asm-sub">${p.tool}</small></span><button type="button" class="asm-act"></button>`
      + `<label class="asm-swap" hidden><span>Склад:</span><select data-slot="${id}"></select></label></li>`;
  }).join("");
  bar.innerHTML = `
    <div class="asm-head"><span class="asm-title">Разборка двигателя</span><span class="assembly-status"></span></div>
    <div class="asm-op"><div class="asm-op-text"></div><div class="asm-op-track"><i></i></div></div>
    <ol class="asm-list">${rows}</ol>
    <div class="asm-build"></div>
    <div class="assembly-bar-row">
      <button type="button" data-asm="remove">Разобрать всё</button>
      <button type="button" data-asm="install">Собрать всё</button>
      <button type="button" data-asm="done">Готово</button>
    </div>
    <div class="asm-hint">Нажмите на деталь в разрезе — снимется по порядку. Снятую деталь можно заменить другой со склада (выбор под строкой). Разобранный мотор можно крутить кикстартером: без свечи смесь бьёт из отверстия, а на снятой свече видна искра; без поршня шатун болтается и бьёт по картеру; картер без сальников и прокладки подсасывает воздух.</div>
    <div class="assembly-msg"></div>`;
  document.body.appendChild(bar);
  // Карточка детали: на компьютере всплывает справа от строки, на телефоне — под списком.
  const card = document.createElement("div");
  card.className = "asm-card";
  card.hidden = true;
  if (isMobileDevice) bar.insertBefore(card, bar.querySelector(".asm-build"));
  else {
    card.classList.add("asm-pop");
    document.body.appendChild(card);
  }
  bar.addEventListener("scroll", () => renderPartCard());
  bar.addEventListener("pointerleave", () => {
    if (isMobileDevice || bar.contains(document.activeElement)) return;
    engineAssembly.ui.focus = null;
    renderPartCard();
  });
  bar.addEventListener("click", (event) => {
    const b = event.target.closest && event.target.closest("[data-asm]");
    if (b) {
      if (b.dataset.asm === "done") setAssemblyMode(false);
      else startAssemblySequence(b.dataset.asm);
      return;
    }
    if (event.target.closest && event.target.closest(".asm-swap")) return;
    const row = event.target.closest && event.target.closest(".asm-row");
    if (!row) return;
    engineAssembly.ui.focus = row.dataset.id;
    const st = getPartRowState(row.dataset.id);
    if (st.action === "remove") removeAssemblyPart(row.dataset.id);
    else if (st.action === "install") installAssemblyPart(row.dataset.id);
  });
  bar.addEventListener("change", (event) => {
    const sel = event.target.closest && event.target.closest("select[data-slot]");
    if (!sel) return;
    engineAssembly.ui.focus = sel.dataset.slot;
    swapAssemblyPart(sel.dataset.slot, sel.value);
    sel.value = "cur";
    updateAssemblyUi();
  });
  bar.addEventListener("pointerover", (event) => {
    const row = event.target.closest && event.target.closest(".asm-row");
    if (row && engineAssembly.ui.focus !== row.dataset.id) {
      engineAssembly.ui.focus = row.dataset.id;
      renderPartCard();
    }
  });
  const rowEls = {};
  for (const el of bar.querySelectorAll(".asm-row")) rowEls[el.dataset.id] = el;
  engineAssembly.ui = {
    btn, bar, rows: rowEls,
    status: bar.querySelector(".assembly-status"),
    msg: bar.querySelector(".assembly-msg"),
    op: bar.querySelector(".asm-op"),
    opText: bar.querySelector(".asm-op-text"),
    opBar: bar.querySelector(".asm-op-track i"),
    opShown: false,
    card,
    cardHtml: "",
    build: bar.querySelector(".asm-build"),
    focus: null
  };
  onEngineBuildChange(updateAssemblyUi);
  onEngineBuildChange(updatePartsReadout);
  updatePartsReadout();
  setInterval(() => {
    const m = engineAssembly.message;
    if (m && performance.now() > m.until) {
      engineAssembly.message = null;
      engineAssembly.ui.msg.classList.remove("show");
    }
    // Блокировки зависят от оборотов (заглушен ли мотор) — освежаем панель.
    if (!engineAssembly.ui.bar.hidden) updateAssemblyUi();
  }, 300);
  window.addEventListener("keydown", (event) => {
    if (event.code === "Escape" && engineAssembly.mode) setAssemblyMode(false);
  });
  window.addEventListener("pointerup", handleAssemblyPointerUp);
  window.addEventListener("pointercancel", () => {
    const d = engineAssembly.drag;
    if (d && !d.back) engineAssembly.drag = null;
  });
  updateAssemblyUi();
}

initEngineAssembly();

export { ASM_ASSEMBLY_ORDER, ASM_BY_ID, ASM_DISASSEMBLY_ORDER, ASM_PARTS, ASM_QUEUE_SPEED, ASM_TOWARD_VIEWER, ASSEMBLY_STORAGE_KEY, applyPose, areCaseBoltsVisible, composeChildPose, computeAssemblyHover, drawAsmPartInEngine, drawAssemblyFasteners, drawAssemblyOverlay, drawAssemblyPartLocal, drawAssemblyTooltip, drawBenchFrame, drawBenchShadow, drawDragGhost, drawEngineHoverHighlight, drawExhaustSpring, drawOpCaption, drawOpenCaseOverlay, drawPartAtPose, drawPistonPinFasteners, drawSpinningBolt, drawSpinningNut, easeInOut, engineAssembly, freezeAssemblyOps, getAsmEngineLocalPose, getAssemblyDebugState, getBboxAnchor, getBenchHit, getBenchLayout, getBenchPose, getCommonBlocker, getDragPose, getEnginePartAt, getFastenerNoun, getFastenerProgress, getHomeLocalPose, getHomeWorldPose, getInstallBlocker, getOpStage, getOpStageText, getOpTime, getOpU, getPartFasteners, getPartLocalBBox, getPartPath, getPartPoseState, getPartRowState, getPipeSprings, getPistonRefY, getRemoveBlocker, getRemovedPartNames, getRodConstraint, getViewScale, getVisCrankAngle, handleAssemblyPointerDown, handleAssemblyPointerMove, handleAssemblyPointerUp, initEngineAssembly, installAssemblyPart, isAsmFastenerOn, isAssemblyEnabled, isAssemblyPartInPlace, isBenchVisible, isDragNearHome, isEngineAssemblyIntact, isEngineGasPathClosed, isEngineTurning, isHomeInEngine, isPartAnimating, isPartInstalled, isPartPhysicallyPresent, isPointOnExhaustPipe, lerpPose, loadEngineAssembly, offsetPose, onAssemblyChanged, onEnginePartsReplaced, pointToSegmentDist, poseToLocal, poseToWorld, removeAssemblyPart, restoreCrankAngleFromBench, resumeAssemblyOps, rotVec, sanitizeAssemblyState, saveEngineAssembly, screenToWorld, setAssemblyMode, showAssemblyMessage, startAssemblyOp, startAssemblySequence, stepAssembly, syncAssemblyUiProgress, updateAssemblyUi, worldToScreen };
