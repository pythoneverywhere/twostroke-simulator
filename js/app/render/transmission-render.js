import { REG } from "../../engine-core/registry.ts";
import { canvas, canvasWrap, ctx, getWorldFromClient, isMobileDevice } from "../core.js";
import { drivetrain, drivetrainSpec, getClutchEngagement, getGearLabel } from "../../engine-core/two-stroke/drivetrain.js";
import { isStarterButtonPressed } from "../../engine-core/two-stroke/electric-starter.js";
import { castingColor, drawBoltHead, getCastTemps } from "./engine-body-render.js";
import { engine, engineGeom, isKillSwitchActive, kickStarter, throttleHandle } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { getThrottle } from "../../engine-core/two-stroke/controls.ts";
import { EngineModel } from "../../engine-core/geometry/engine-model.js";
import { SHAFTS as LAYOUT_SHAFTS } from "../../engine-core/layout/yz125-layout.ts";
import { engineSpec } from "../../engine-core/two-stroke/gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.getTransmissionLayout = getTransmissionLayout;
REG.getCylinderTiltRad = getCylinderTiltRad;
REG.engineLocalFromWorld = engineLocalFromWorld;
REG.getCasePieces = getCasePieces;
REG.drawUnifiedCaseSeam = drawUnifiedCaseSeam;
REG.getHandlebarHit = getHandlebarHit;
REG.drawHandlebar = drawHandlebar;
REG.getFullKickGeom = getFullKickGeom;
REG.getYzKickPoints = getYzKickPoints;
REG.drawYzKickStarter = drawYzKickStarter;

/**
 * Отрисовка полной модели YZ125: наклон цилиндра, единый литой картер двигателя и коробки
 * передач (тот же металл и нагрев, что у картера коленвала), вскрытая полость коробки с
 * корзиной сцепления, шестернями и барабаном, звезда и цепь, рычаг сцепления и индикатор
 * передачи.
 *
 * Корпус коробки рисуется ДО разреза двигателя, а шов между ним и стенкой картера коленвала
 * закрашивается изнутри drawEngineCasting (hook drawUnifiedCaseSeam) — получается одна отливка.
 *
 * Валы (мм от оси коленвала, x — вперёд/вправо, y — вниз). Размеры шестерён — как у YZ125
 * (первичка 19/64 зуба, модуль 2 → межосевое 83 мм; звезда 13z цепи 520). Коробка —
 * позади коленвала, впуск с карбюратором проходит над ней (как у YZ125), кикстартер —
 * в верхнем заднем углу картера.
 */

// Наклон цилиндра вперёд. Точного заводского угла YZ125 под рукой нет; 25° выбрано так,
// чтобы впуск (в разрезе он входит в картер сзади на высоте коленвала) смотрел назад-вверх,
// как лепестки и карбюратор у основания цилиндра YZ, а коробка встала позади коленвала.
const CYLINDER_TILT_DEG = 25;

// Оси валов — из компоновки мотора (engine-core/layout/yz125-layout.ts), общей для всех ракурсов.
const TRANSMISSION_LAYOUT_MM = {
  main: LAYOUT_SHAFTS.main,        // 83 мм от коленвала: позади и на 42° ниже горизонтали
  counter: LAYOUT_SHAFTS.counter,  // 62 мм от первичного, позади
  drum: LAYOUT_SHAFTS.drum,        // под валами КПП: вилки достают до обоих
  basketPitchR: 64,     // 64 зуба, модуль 2
  crankGearR: 19,       // 19 зубьев
  gearCenterMm: 62,
  sprocketR: 33.2,      // 13 зубьев, шаг 15.875
  rearSprocketR: 121.4, // 48 зубьев
  chainLengthToRearMm: 560,
  // Литьё: радиусы наружных обводов картера и вскрытых полостей.
  caseMainR: 70,
  caseCounterR: 48,
  caseDrumR: 26,
  cavityMainR: 68,
  cavityCounterR: 45,
  cavityDrumR: 21
};

function getTransmissionPxPerMm() {
  return EngineModel.DEFAULT_STROKE_PX / (engineSpec.strokeM * 1000);
}

function getTransmissionLayout() {
  const k = getTransmissionPxPerMm();
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const L = TRANSMISSION_LAYOUT_MM;
  const at = (p) => ({ x: cx + p.x * k, y: cy + p.y * k });
  // Наружный радиус картера коленвала — как у литья в engine-body-render.js.
  const crankCaseR = engineGeom.crankcaseRx + 6 + REG.CASTING.wall;
  return { k, crank: { x: cx, y: cy }, main: at(L.main), counter: at(L.counter), drum: at(L.drum), crankCaseR };
}

// ───────────── наклон цилиндра ─────────────

function getCylinderTiltRad() {
  if (!REG.isFullDrivetrainActive()) return 0;
  return (CYLINDER_TILT_DEG * Math.PI) / 180;
}

function applyEngineTiltTransform() {
  const tilt = getCylinderTiltRad();
  if (!tilt) return;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.translate(-cx, -cy);
}

/** Обратный поворот: рисовать в координатах мира, находясь внутри наклонённого разреза. */
function undoEngineTiltTransform() {
  const tilt = getCylinderTiltRad();
  if (!tilt) return;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  ctx.translate(cx, cy);
  ctx.rotate(-tilt);
  ctx.translate(-cx, -cy);
}

/** Точка мира → координаты разреза двигателя (до поворота). Для попаданий мышью. */
function engineLocalFromWorld(x, y) {
  const tilt = getCylinderTiltRad();
  if (!tilt) return { x, y };
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(-tilt);
  const s = Math.sin(-tilt);
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
}

// ───────────── геометрические помощники ─────────────

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function circlePoints(c, r, n = 48) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2;
    out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
  }
  return out;
}

function traceGear(cx, cy, rPitch, teeth, angle, toothH) {
  const rOut = rPitch + toothH * 0.5;
  const rIn = rPitch - toothH * 0.6;
  const step = (Math.PI * 2) / teeth;
  ctx.beginPath();
  for (let i = 0; i < teeth; i += 1) {
    const a0 = angle + i * step;
    ctx.lineTo(cx + Math.cos(a0) * rIn, cy + Math.sin(a0) * rIn);
    ctx.lineTo(cx + Math.cos(a0 + step * 0.18) * rOut, cy + Math.sin(a0 + step * 0.18) * rOut);
    ctx.lineTo(cx + Math.cos(a0 + step * 0.5) * rOut, cy + Math.sin(a0 + step * 0.5) * rOut);
    ctx.lineTo(cx + Math.cos(a0 + step * 0.68) * rIn, cy + Math.sin(a0 + step * 0.68) * rIn);
  }
  ctx.closePath();
}

/** Цвет нагрева дисков сцепления: оливково-бурый → красный → оранжевый. */
function getClutchHeatColor(T, alpha = 1) {
  const x = clamp01((T - 330) / 300);
  const r = Math.round(120 + 135 * x);
  const g = Math.round(92 + 40 * x - 70 * x * x);
  const b = Math.round(60 - 30 * x);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ───────────── литой картер: формы ─────────────

/**
 * Куски наружного обвода картера (каждый — замкнутый выпуклый многоугольник в координатах
 * мира). Объединение кусков и есть силуэт отливки. Между картером коленвала и вторичным
 * валом намеренно нет перемычки: там вогнутость, в которую садится впуск с карбюратором.
 */
function getCasePieces(lay) {
  const L = TRANSMISSION_LAYOUT_MM;
  const k = lay.k;
  const crank = circlePoints(lay.crank, lay.crankCaseR);
  const main = circlePoints(lay.main, L.caseMainR * k);
  const counter = circlePoints(lay.counter, L.caseCounterR * k);
  const drum = circlePoints(lay.drum, L.caseDrumR * k);
  return {
    // Всё, кроме самого картера коленвала: его рисует литьё разреза двигателя.
    gearbox: [
      convexHull([...crank, ...main]),
      convexHull([...main, ...counter]),
      convexHull([...main, ...drum]),
      convexHull([...crank, ...drum])
    ],
    crank
  };
}

function tracePolys(polys) {
  for (const poly of polys) {
    poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
  }
}

/** Полость коробки (вскрыта разрезом): корзина, шестерни вторичного вала, барабан. */
function traceGearboxCavity(lay) {
  const L = TRANSMISSION_LAYOUT_MM;
  const k = lay.k;
  const main = circlePoints(lay.main, L.cavityMainR * k);
  const counter = circlePoints(lay.counter, L.cavityCounterR * k);
  const drum = circlePoints(lay.drum, L.cavityDrumR * k);
  tracePolys([convexHull([...main, ...counter]), drum]);
}

/** Крепления двигателя к раме — бобышки на наружном обводе общей отливки. */
function getUnifiedCaseLugs(lay) {
  const L = TRANSMISSION_LAYOUT_MM;
  const k = lay.k;
  return [
    // спереди внизу картера
    { x: lay.crank.x + (lay.crankCaseR + 10) * Math.SQRT1_2, y: lay.crank.y + (lay.crankCaseR + 10) * Math.SQRT1_2, r: 15 },
    // сзади за вторичным валом (у оси маятника)
    { x: lay.counter.x - L.caseCounterR * k - 12, y: lay.counter.y + 6, r: 15 },
    // снизу под сцеплением
    { x: lay.main.x + 8, y: lay.main.y + L.caseMainR * k + 12, r: 15 }
  ];
}

function getUnifiedCaseColor(k = 0.8) {
  const T = typeof getCastTemps === "function" ? getCastTemps() : { crank: 293 };
  return castingColor(T.crank, k);
}

/**
 * Вызывается из drawEngineCasting (внутри наклонённого разреза) сразу после тёмной обводки
 * стенок: закрашивает внешнюю тёмную кромку картера коленвала там, где к нему прилегает
 * литьё коробки, — шва между «двумя деталями» не остаётся.
 */
function drawUnifiedCaseSeam() {
  if (!REG.isFullDrivetrainActive()) return;
  const lay = getTransmissionLayout();
  const pieces = getCasePieces(lay);
  // Углы, где снаружи от стенки картера коленвала продолжается литьё коробки.
  const R = lay.crankCaseR;
  const N = 180;
  const inside = [];
  for (let i = 0; i < N; i += 1) {
    const a = (i / N) * Math.PI * 2;
    const x = lay.crank.x + Math.cos(a) * (R + 9);
    const y = lay.crank.y + Math.sin(a) * (R + 9);
    inside.push(pieces.gearbox.some((p) => isInsideConvexPoly(p, x, y)));
  }
  ctx.save();
  undoEngineTiltTransform();
  ctx.strokeStyle = getUnifiedCaseColor(0.8);
  ctx.lineWidth = 5.5;
  ctx.lineCap = "butt";
  for (let i = 0; i < N; i += 1) {
    if (!inside[i]) continue;
    const a0 = (i / N) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(lay.crank.x, lay.crank.y, R + 0.3, a0 - 0.002, a0 + (Math.PI * 2) / N + 0.002);
    ctx.stroke();
  }
  ctx.restore();
}

// ───────────── картер с коробкой (под разрезом двигателя) ─────────────

function drawEngineCasesBack() {
  const lay = getTransmissionLayout();
  const { k, crank, main, counter, drum } = lay;
  const L = TRANSMISSION_LAYOUT_MM;
  const d = drivetrain;
  const pieces = getCasePieces(lay);
  const lugs = getUnifiedCaseLugs(lay);
  const outline = "rgba(14, 19, 28, 0.9)";

  ctx.save();
  ctx.lineJoin = "round";

  // 1) Приливы крепления — под отливкой (как в engine-body-render).
  for (const l of lugs) {
    ctx.beginPath();
    ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
    ctx.fillStyle = getUnifiedCaseColor(0.8);
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // 2) Наружный обвод отливки: тёмная кромка, потом металл (внутренние кромки закрываются).
  const allPieces = [...pieces.gearbox, pieces.crank];
  ctx.beginPath();
  tracePolys(allPieces);
  ctx.strokeStyle = outline;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = getUnifiedCaseColor(0.8);
  ctx.fill();
  // Объём литья: свет сверху-слева — та же подсветка, что у стенок двигателя.
  ctx.save();
  ctx.clip();
  const shade = ctx.createLinearGradient(counter.x - 120, crank.y - 160, crank.x + 160, main.y + 200);
  shade.addColorStop(0, "rgba(255, 255, 255, 0.10)");
  shade.addColorStop(0.55, "rgba(0, 0, 0, 0)");
  shade.addColorStop(1, "rgba(0, 0, 0, 0.22)");
  ctx.fillStyle = shade;
  ctx.fillRect(counter.x - 300, crank.y - 300, 900, 900);
  ctx.restore();

  // 3) Вскрытая полость коробки: стенка картера коленвала отделяет её от кривошипной камеры.
  ctx.save();
  ctx.beginPath();
  ctx.rect(crank.x - 2000, crank.y - 2000, 4000, 4000);
  ctx.arc(crank.x, crank.y, lay.crankCaseR - 2, 0, Math.PI * 2, true);
  ctx.clip();
  ctx.beginPath();
  traceGearboxCavity(lay);
  ctx.strokeStyle = outline;
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.fillStyle = "#2a3039";
  ctx.fill();
  // Масло на дне полости.
  ctx.save();
  ctx.clip();
  const oilY = main.y + 26 * k;
  const oil = ctx.createLinearGradient(0, oilY, 0, oilY + 60 * k);
  oil.addColorStop(0, "rgba(150, 110, 40, 0.28)");
  oil.addColorStop(1, "rgba(110, 80, 25, 0.45)");
  ctx.fillStyle = oil;
  ctx.fillRect(counter.x - 200, oilY, 700, 400);
  ctx.restore();

  // Шестерни коробки: шесть пар постоянного зацепления (сбоку они соосны).
  const C = L.gearCenterMm * k;
  const activeGear = d.shiftTimer > 0 ? 0 : d.gear;
  const mainAngle = d.hubAngle;
  const counterAngle = d.counterAngle;
  drivetrainSpec.gearTeeth.forEach(([zm, zc], i) => {
    if (activeGear === i + 1) return;
    const R = zc / zm;
    const rm = C / (1 + R);
    ctx.strokeStyle = "rgba(160, 175, 195, 0.22)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(counter.x, counter.y, C - rm, 0, Math.PI * 2);
    ctx.stroke();
  });
  if (activeGear > 0) {
    const [zm, zc] = drivetrainSpec.gearTeeth[activeGear - 1];
    const R = zc / zm;
    const rm = C / (1 + R);
    const rc = C - rm;
    const toothH = ((2 * C) / (zm + zc)) * 2.2;
    const flash = d.clunk;
    ctx.fillStyle = `rgba(${150 + 90 * flash}, ${168 + 60 * flash}, ${190 + 30 * flash}, 0.9)`;
    ctx.strokeStyle = "#cfd9e6";
    ctx.lineWidth = 1;
    traceGear(counter.x, counter.y, rc, zc, counterAngle, toothH);
    ctx.fill();
    ctx.stroke();
    traceGear(main.x, main.y, rm, zm, mainAngle + Math.PI / zm, toothH);
    ctx.fill();
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(counter.x, counter.y, 7 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#9aa6b6";
  ctx.fill();

  // Корзина сцепления: ведомая шестерня первички (64 зуба) крутится всегда от коленвала.
  const basketAngle = -(engine.totalAngle || 0) / drivetrainSpec.primary;
  const basketR = L.basketPitchR * k;
  ctx.fillStyle = "#6c5a3f";
  ctx.strokeStyle = "#d7c29b";
  ctx.lineWidth = 1;
  traceGear(main.x, main.y, basketR, 64, basketAngle, 4.4 * k * 0.5 + 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(main.x, main.y, basketR - 7 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#3a3f49";
  ctx.fill();
  for (let i = 0; i < 8; i += 1) {
    const a = basketAngle + (i / 8) * Math.PI * 2;
    ctx.save();
    ctx.translate(main.x, main.y);
    ctx.rotate(a);
    ctx.fillStyle = "#1f242c";
    ctx.fillRect(basketR - 15 * k, -4.2 * k, 7 * k, 8.4 * k);
    ctx.restore();
  }
  // Фрикционные диски в зазоре корзины: цвет — нагрев, ореол — пробуксовка.
  const slipGlow = clamp01(d.slipPower / 1500);
  ctx.beginPath();
  ctx.arc(main.x, main.y, basketR - 16 * k, 0, Math.PI * 2);
  ctx.fillStyle = getClutchHeatColor(d.clutchT, 1);
  ctx.fill();
  if (slipGlow > 0.02) {
    ctx.strokeStyle = `rgba(255, 170, 80, ${0.25 + 0.6 * slipGlow})`;
    ctx.lineWidth = 3 + 5 * slipGlow;
    ctx.stroke();
  }
  // Нажимной диск на ступице: отходит (светлый зазор), когда рычаг выжат.
  const plateR = 44 * k;
  const engage = getClutchEngagement(d.lever);
  ctx.beginPath();
  ctx.arc(main.x, main.y, plateR + (1 - engage) * 3, 0, Math.PI * 2);
  ctx.fillStyle = "#1c2027";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(main.x, main.y, plateR, 0, Math.PI * 2);
  ctx.fillStyle = "#8d98a8";
  ctx.fill();
  ctx.strokeStyle = "#c9d3e0";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  for (let i = 0; i < 5; i += 1) {
    const a = mainAngle + (i / 5) * Math.PI * 2;
    const bx = main.x + Math.cos(a) * 30 * k;
    const by = main.y + Math.sin(a) * 30 * k;
    ctx.beginPath();
    ctx.arc(bx, by, 7 * k, 0, Math.PI * 2);
    ctx.fillStyle = "#5a6474";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(bx, by, 4.6 * k, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(230, 236, 245, ${0.45 + 0.5 * (1 - engage)})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(main.x, main.y, 11 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#3d4553";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(main.x, main.y, 5 * k, 0, Math.PI * 2);
  ctx.fillStyle = d.lever > 0.05 ? "#ffd27a" : "#aab5c4";
  ctx.fill();

  // Барабан переключения: звёздочка фиксатора, 7 положений (N и шесть передач).
  const drumR = 17 * k;
  const drumA = d.drumAngle * ((Math.PI * 2) / 7) - Math.PI / 2;
  ctx.beginPath();
  for (let i = 0; i < 14; i += 1) {
    const a = drumA + (i / 14) * Math.PI * 2;
    const rr = i % 2 === 0 ? drumR : drumR * 0.72;
    ctx.lineTo(drum.x + Math.cos(a) * rr, drum.y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fillStyle = "#6e7a8b";
  ctx.fill();
  ctx.strokeStyle = "#c4cfdd";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(drum.x, drum.y - drumR - 2, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#b9c5d4";
  ctx.fill();
  ctx.fillStyle = d.gear === 0 && d.shiftTimer <= 0 ? "#7dff9a" : "#e8f1ff";
  ctx.font = "bold 17px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(getGearLabel(d.shiftTimer > 0 ? d.targetGear : d.gear), drum.x, drum.y + 1);
  ctx.restore(); // конец клипа полости

  // 4) Болты по наружному обводу коробки (у картера коленвала свои — в engine-body-render).
  drawUnifiedCaseBolts(lay, pieces);
  for (const l of lugs) {
    ctx.beginPath();
    ctx.arc(l.x, l.y, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1b1f26";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(l.x, l.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#8995a8";
    ctx.fill();
  }

  // 5) Звезда и цепь — снаружи, на левой стороне мотора.
  const sprR = L.sprocketR * k;
  const rearR = L.rearSprocketR * k;
  const rear = { x: counter.x - L.chainLengthToRearMm * k, y: counter.y + 30 * k };
  const chainPos = (counterAngle * L.sprocketR * k) % 32;
  const tension = clamp01(Math.abs(d.wheelTorque) / 600);
  ctx.save();
  ctx.lineCap = "butt";
  ctx.setLineDash([9, 7]);
  const runs = [
    [counter.x, counter.y - sprR, rear.x, rear.y - rearR, chainPos],
    [counter.x, counter.y + sprR, rear.x, rear.y + rearR, -chainPos]
  ];
  runs.forEach(([x0, y0, x1, y1, off], i) => {
    const sag = i === 1 ? 10 * (1 - tension) + 3 : (d.wheelTorque < 0 ? 6 : 1);
    ctx.lineDashOffset = off;
    ctx.strokeStyle = "#151a22";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + sag, x1, y1);
    ctx.stroke();
    ctx.strokeStyle = i === 0 && d.wheelTorque > 50 ? "#b9c4d2" : "#8a96a6";
    ctx.lineWidth = 5;
    ctx.stroke();
  });
  ctx.restore();
  ctx.fillStyle = "#5d6878";
  ctx.strokeStyle = "#b6c2d2";
  ctx.lineWidth = 1.2;
  traceGear(counter.x, counter.y, sprR, 13, counterAngle, 7.5 * k * 0.5 + 4);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(counter.x, counter.y, 9 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#2b323d";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(counter.x, counter.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#c6d0de";
  ctx.fill();
  ctx.restore();
}

function isInsideConvexPoly(poly, x, y) {
  let sign = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (Math.abs(c) < 1e-9) continue;
    const s = Math.sign(c);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Болты крышек по наружному обводу коробки, на ~11 px внутрь от кромки. */
function drawUnifiedCaseBolts(lay, pieces) {
  const L = TRANSMISSION_LAYOUT_MM;
  const k = lay.k;
  const circles = [
    { c: lay.main, r: L.caseMainR * k },
    { c: lay.counter, r: L.caseCounterR * k },
    { c: lay.drum, r: L.caseDrumR * k }
  ];
  const inset = 11;
  const bolts = [];
  for (const { c, r } of circles) {
    const n = Math.max(6, Math.round((2 * Math.PI * r) / 18));
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2;
      const ex = c.x + Math.cos(a) * (r + 3);
      const ey = c.y + Math.sin(a) * (r + 3);
      // Точка на наружной кромке, если чуть дальше неё уже нет литья.
      if (pieces.gearbox.some((p) => isInsideConvexPoly(p, ex, ey))) continue;
      if (Math.hypot(ex - lay.crank.x, ey - lay.crank.y) < lay.crankCaseR + 24) continue;
      const kick = getFullKickGeom().pivot;
      if (Math.hypot(ex - kick.x, ey - kick.y) < 52) continue;
      const bx = c.x + Math.cos(a) * (r - inset);
      const by = c.y + Math.sin(a) * (r - inset);
      if (bolts.some((b) => Math.hypot(b.x - bx, b.y - by) < 58)) continue;
      bolts.push({ x: bx, y: by });
    }
  }
  const metal = getUnifiedCaseColor(0.9);
  for (const b of bolts) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = metal;
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.6)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    if (typeof drawBoltHead === "function") drawBoltHead(b.x, b.y, 4.4);
  }
}

// ───────────── руль: газ (справа), сцепление (слева), передний тормоз (справа) ─────────────

/**
 * Руль рисуется в левом верхнем углу экрана глазами гонщика: перекладина с хомутом посередине,
 * слева грипса и рычаг сцепления, справа поворотная ручка газа и рычаг тормоза с бачком.
 * Координаты раскладки — экранные пиксели от угла, переводятся в пиксели холста.
 */
const HB = {
  W: 300,
  gripY: 50, gripH: 18,
  leftGrip: [6, 72], rightGrip: [236, 294],
  clutchPivot: { x: 84, y: 37 }, brakePivot: { x: 216, y: 37 },
  killBtn: { x: 111, y: 64, r: 6.5 },   // красная кнопка глушения: между сцеплением и хомутом
  startBtn: { x: 186, y: 64, r: 6.5 },  // жёлтая кнопка электростартера: справа, у тормоза (сдвигается с правой частью)
  leverLen: 76,
  leverOpen: 0.30, leverTravel: 0.36   // рад: отпущенный рычаг отведён от грипсы, ход до неё
};

const handlebarAnim = { brake: 0, lastMs: 0 };
/** Куда рисуется руль: основной холст (ПК) или отдельный слой внизу экрана (телефон). */
const hbDraw = { ctx: null };

function getHandlebarLayout() {
  const wrap = canvasWrap.getBoundingClientRect();
  const rect = canvas.getBoundingClientRect();
  const s = canvas.width / Math.max(1, rect.width);
  const u = (isMobileDevice ? 0.8 : 1) * s;
  const o = getWorldFromClient(wrap.left + 14, wrap.top + 12);
  return { o, u };
}

function toHandlebarLocal(x, y) {
  const { o, u } = getHandlebarLayout();
  return { x: (x - o.x) / u, y: (y - o.y) / u };
}

/** Что на руле под указателем: "kill" | "start" | "clutch" | "brake" | "throttle" | null. */
function getHandlebarHit(x, y) {
  // На телефоне руль — отдельный слой внизу экрана (mobile-controls.js), на сцене его нет.
  if (isMobileDevice) return null;
  const p = toHandlebarLocal(x, y);
  const full = REG.isFullDrivetrainActive();
  if (Math.hypot(p.x - HB.killBtn.x, p.y - HB.killBtn.y) <= HB.killBtn.r + 5) return "kill";
  if (REG.isElectricStarterEnabled() && Math.hypot(p.x - HB.startBtn.x, p.y - HB.startBtn.y) <= HB.startBtn.r + 5) return "start";
  if (p.y < 0 || p.y > HB.gripY + 16) return null;
  if (full && p.x >= -2 && p.x <= 98) return "clutch";
  if (full && p.x >= 200 && p.x <= HB.W + 4 && p.y < HB.gripY - HB.gripH * 0.5 - 1) return "brake";
  if (p.x >= 224 && p.x <= HB.W + 4 && p.y >= HB.gripY - HB.gripH * 0.5 - 3) return "throttle";
  return null;
}

/** Положение рычага сцепления (0 — отпущен, 1 — прижат к грипсе) по углу указателя от оси рычага. */
function getClutchLeverFromPointer(x, y) {
  const p = toHandlebarLocal(x, y);
  let ang = Math.atan2(p.y - HB.clutchPivot.y, p.x - HB.clutchPivot.x);
  if (ang < 0) ang += Math.PI * 2;
  return clamp01((Math.PI + HB.leverOpen - ang) / HB.leverTravel);
}

function drawHandlebarLever(pivot, dir, pull, active) {
  const ctx = hbDraw.ctx;
  // dir = −1: рычаг уходит влево (сцепление), +1: вправо (тормоз).
  const a = dir < 0 ? Math.PI + HB.leverOpen - HB.leverTravel * pull : -HB.leverOpen + HB.leverTravel * pull;
  const L = HB.leverLen;
  ctx.save();
  ctx.translate(pivot.x, pivot.y);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(0, -4.2);
  ctx.quadraticCurveTo(L * 0.5, -3.2, L - 4, -2.4);
  ctx.arc(L - 4, 0, 3.4, -Math.PI / 2, Math.PI / 2);
  ctx.quadraticCurveTo(L * 0.5, 3.4, 0, 4.2);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, -4, 0, 4);
  g.addColorStop(0, active ? "#dfe7f1" : "#b9c3cf");
  g.addColorStop(1, active ? "#8794a5" : "#6c7786");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(10, 13, 18, 0.9)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  // Ось рычага.
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = "#3a414b";
  ctx.fill();
  ctx.strokeStyle = "rgba(10, 13, 18, 0.9)";
  ctx.stroke();
}

function drawHandlebarGrip(x0, x1, phase) {
  const ctx = hbDraw.ctx;
  const y = HB.gripY;
  const h = HB.gripH;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x0, y - h / 2, x1 - x0, h, 5) : ctx.rect(x0, y - h / 2, x1 - x0, h);
  const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
  g.addColorStop(0, "#3a3f47");
  g.addColorStop(0.45, "#1c2026");
  g.addColorStop(1, "#0e1013");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.clip();
  // Рифление: продольные валики; на ручке газа они «едут» при повороте (phase).
  ctx.strokeStyle = "rgba(150, 160, 175, 0.28)";
  ctx.lineWidth = 1.4;
  const step = 4.5;
  const off = ((phase % step) + step) % step;
  for (let yy = y - h / 2 - step + off; yy < y + h / 2 + step; yy += step) {
    ctx.beginPath();
    ctx.moveTo(x0 + 3, yy);
    ctx.lineTo(x1 - 3, yy);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Руль. Без аргумента — на основной холст в левый верхний угол (ПК). С target = { ctx, o, u, dr } —
 * на другой холст: o — начало раскладки, u — пикселей на единицу раскладки, dr — на сколько
 * единиц растянуть руль вширь (левая сторона остаётся слева, правая уезжает на dr, хомут — на dr/2).
 */
function drawHandlebar(target) {
  const full = REG.isFullDrivetrainActive();
  const lay = target || getHandlebarLayout();
  const { o, u } = lay;
  const dr = Math.max(0, lay.dr || 0);
  const dm = dr * 0.5;
  const W = HB.W + dr;
  hbDraw.ctx = (target && target.ctx) || canvas.getContext("2d");
  const ctx = hbDraw.ctx;
  const now = performance.now();
  const dt = Math.min(0.1, Math.max(0, (now - (handlebarAnim.lastMs || now)) / 1000));
  handlebarAnim.lastMs = now;
  const brakeOn = full && drivetrain.brakeHold;
  handlebarAnim.brake += ((brakeOn ? 1 : 0) - handlebarAnim.brake) * Math.min(1, dt * 18);
  const throttle = getThrottle();
  const gy = HB.gripY;

  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.scale(u, u);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Тросы: от рычагов/ручки газа вниз, к мотору.
  ctx.strokeStyle = "rgba(14, 16, 20, 0.95)";
  ctx.lineWidth = 3;
  const cable = (x0, y0, cx, cy, x1, y1) => {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(cx, cy, x1, y1);
    ctx.stroke();
  };
  if (full) cable(90, gy + 6, 104 + dm * 0.3, gy + 34, 132 + dm, gy + 40);
  cable(228 + dr, gy + 8, 214 + dr - dm * 0.3, gy + 34, 172 + dm, gy + 42);
  if (full) cable(206 + dr, gy - 4, 196 + dr - dm * 0.3, gy + 22, 160 + dm, gy + 42);

  // Перекладина руля с подъёмом к хомуту.
  const barPath = (yo) => {
    ctx.beginPath();
    ctx.moveTo(yo ? 14 : 10, gy + yo);
    ctx.lineTo(96 + dm, gy + yo);
    ctx.quadraticCurveTo(118 + dm, gy + yo, 126 + dm, gy - 8 + yo);
    ctx.lineTo(174 + dm, gy - 8 + yo);
    ctx.quadraticCurveTo(182 + dm, gy + yo, 204 + dm, gy + yo);
    ctx.lineTo(W - (yo ? 14 : 10), gy + yo);
  };
  barPath(0);
  ctx.strokeStyle = "#0b0d10";
  ctx.lineWidth = 11;
  ctx.stroke();
  ctx.strokeStyle = "#5c6573";
  ctx.lineWidth = 8.5;
  ctx.stroke();
  ctx.strokeStyle = "rgba(220, 228, 238, 0.35)";
  ctx.lineWidth = 2;
  barPath(-2.5);
  ctx.stroke();

  // Хомут руля с четырьмя болтами.
  ctx.save();
  ctx.translate(dm, 0);
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(134, gy - 18, 32, 20, 3) : ctx.rect(134, gy - 18, 32, 20);
  ctx.fillStyle = "#2b3038";
  ctx.fill();
  ctx.strokeStyle = "#0b0d10";
  ctx.lineWidth = 1;
  ctx.stroke();
  for (const bx of [139, 161]) for (const by of [gy - 14, gy - 2]) {
    ctx.beginPath();
    ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = "#9aa5b4";
    ctx.fill();
  }
  ctx.restore();

  // Кнопка глушения: корпус на перекладине, провод к мотору, красная кнопка (нажата — утоплена).
  {
    const kb = HB.killBtn;
    const pressed = isKillSwitchActive();
    cable(kb.x + 4, kb.y + 6, kb.x + 14, gy + 34, 140 + dm, gy + 42);
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(kb.x - 10, gy - 6, 20, kb.y - gy + 15, 4) : ctx.rect(kb.x - 10, gy - 6, 20, kb.y - gy + 15);
    ctx.fillStyle = "#23272e";
    ctx.fill();
    ctx.strokeStyle = "#0b0d10";
    ctx.lineWidth = 1;
    ctx.stroke();
    const r = pressed ? kb.r * 0.86 : kb.r;
    const g = ctx.createRadialGradient(kb.x - r * 0.35, kb.y - r * 0.4, r * 0.1, kb.x, kb.y, r);
    g.addColorStop(0, pressed ? "#c0392b" : "#ff7a6b");
    g.addColorStop(0.55, pressed ? "#8e1d12" : "#e0301e");
    g.addColorStop(1, pressed ? "#5a0f08" : "#8e1d12");
    ctx.beginPath();
    ctx.arc(kb.x, kb.y, r, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "#0b0d10";
    ctx.stroke();
    if (pressed) {
      ctx.beginPath();
      ctx.arc(kb.x, kb.y, kb.r + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 90, 70, 0.55)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  // Левая грипса и узел сцепления.
  drawHandlebarGrip(HB.leftGrip[0], HB.leftGrip[1], 0);
  if (full) {
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(76, gy - 16, 18, 26, 3) : ctx.rect(76, gy - 16, 18, 26);
    ctx.fillStyle = "#2b3038";
    ctx.fill();
    ctx.strokeStyle = "#0b0d10";
    ctx.stroke();
    drawHandlebarLever(HB.clutchPivot, -1, drivetrain.lever, drivetrain.leverKeyHold || drivetrain.leverPointer);
  }

  // Правая сторона: корпус газа, поворотная грипса, тормоз с бачком (сдвинуты на dr).
  ctx.save();
  ctx.translate(dr, 0);
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(224, gy - 12, 13, 24, 3) : ctx.rect(224, gy - 12, 13, 24);
  ctx.fillStyle = "#23272e";
  ctx.fill();
  ctx.strokeStyle = "#0b0d10";
  ctx.stroke();
  const twist = throttle * 14;
  drawHandlebarGrip(HB.rightGrip[0], HB.rightGrip[1], twist);
  // Торец ручки газа с меткой поворота.
  ctx.beginPath();
  ctx.ellipse(HB.rightGrip[1], gy, 3, HB.gripH / 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#2b3038";
  ctx.fill();
  ctx.strokeStyle = "#0b0d10";
  ctx.stroke();
  // Вид сверху, рычаги — впереди (выше грипсы): открытие газа катит верх грипсы к гонщику,
  // то есть вниз по экрану — метка и рифление движутся в одну сторону.
  const markY = gy + HB.gripH * 0.42 * Math.cos(Math.PI * (0.85 - 0.7 * throttle));
  ctx.beginPath();
  ctx.moveTo(HB.rightGrip[1] - 10, markY);
  ctx.lineTo(HB.rightGrip[1] - 1, markY);
  ctx.strokeStyle = throttleHandle.isHolding || throttleHandle.isKeyHolding ? "#ffd27a" : "#c8d2de";
  ctx.lineWidth = 2;
  ctx.stroke();
  if (REG.isElectricStarterEnabled()) drawHandlebarStartButton(gy, dm - dr, cable);
  if (full) {
    // Тормозной цилиндр с бачком и окошком уровня.
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(200, gy - 16, 20, 26, 3) : ctx.rect(200, gy - 16, 20, 26);
    ctx.fillStyle = "#2b3038";
    ctx.fill();
    ctx.strokeStyle = "#0b0d10";
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(194, gy - 30, 24, 13, 2) : ctx.rect(194, gy - 30, 24, 13);
    ctx.fillStyle = "#1f2329";
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(200, 170, 90, 0.75)";
    ctx.fillRect(198, gy - 26, 7, 5);
    drawHandlebarLever(HB.brakePivot, 1, handlebarAnim.brake, brakeOn);
  }
  ctx.restore();
  ctx.restore();
}

/**
 * Пульт стартера на правой стороне руля: корпус-хомут, жёлтая кнопка без фиксации (нажата —
 * утоплена и подсвечена), провод к реле. dmLocal — сдвиг середины руля в системе правой стороны.
 */
function drawHandlebarStartButton(gy, dmLocal, cable) {
  const ctx = hbDraw.ctx;
  const sb = HB.startBtn;
  const pressed = isStarterButtonPressed();
  ctx.strokeStyle = "rgba(14, 16, 20, 0.95)";
  ctx.lineWidth = 3;
  cable(sb.x - 4, sb.y + 6, sb.x - 16, gy + 34, 158 + dmLocal, gy + 42);
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(sb.x - 10, gy - 6, 20, sb.y - gy + 15, 4) : ctx.rect(sb.x - 10, gy - 6, 20, sb.y - gy + 15);
  ctx.fillStyle = "#23272e";
  ctx.fill();
  ctx.strokeStyle = "#0b0d10";
  ctx.lineWidth = 1;
  ctx.stroke();
  const r = pressed ? sb.r * 0.86 : sb.r;
  const g = ctx.createRadialGradient(sb.x - r * 0.35, sb.y - r * 0.4, r * 0.1, sb.x, sb.y, r);
  g.addColorStop(0, pressed ? "#e0b21c" : "#fff3a0");
  g.addColorStop(0.55, pressed ? "#b8860b" : "#f5c518");
  g.addColorStop(1, pressed ? "#6e4f05" : "#a87b06");
  ctx.beginPath();
  ctx.arc(sb.x, sb.y, r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "#0b0d10";
  ctx.stroke();
  // Значок стартера: круг со стрелкой вращения.
  ctx.save();
  ctx.translate(sb.x, sb.y);
  ctx.strokeStyle = "rgba(40, 28, 0, 0.85)";
  ctx.fillStyle = "rgba(40, 28, 0, 0.85)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.48, -Math.PI * 0.15, Math.PI * 1.45);
  ctx.stroke();
  const a = -Math.PI * 0.15;
  const ax = Math.cos(a) * r * 0.48;
  const ay = Math.sin(a) * r * 0.48;
  ctx.beginPath();
  ctx.moveTo(ax + 1.9, ay + 0.4);
  ctx.lineTo(ax - 1.1, ay - 1.6);
  ctx.lineTo(ax - 0.6, ay + 1.7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  if (pressed) {
    ctx.beginPath();
    ctx.arc(sb.x, sb.y, sb.r + 3.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 210, 60, 0.6)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

// ───────────── кикстартер YZ125 (полная модель) ─────────────

/**
 * Вал кикстартера — в верхнем заднем углу правой половины картера, за корзиной сцепления. Кик
 * первичный: шестерня кикстартера крутит корзину, а она через первичную передачу —
 * коленвал, поэтому заводится и на передаче с выжатым сцеплением (в физике — момент
 * прямо на коленвал, как и раньше). Рычаг в покое смотрит назад-вверх, нога толкает
 * педаль вниз — рычаг проходит через «назад» и уходит назад-вниз (~70°).
 */
const KICK_LAYOUT_MM = {
  shaft: LAYOUT_SHAFTS.kick,       // верхний задний угол картера, над вторичным валом
  knuckleLen: 24,                 // кулак на шлицах вала: от оси вала до начала рычага
  knuckleDeg: -95,                // кулак смотрит вверх
  armLen: 100,                    // рычаг (жёсткий, кованый): от кулака до лапки
  armDeg: 208,                    // рычаг в покое: назад и чуть вверх
  pegLen: 30,                     // складная лапка на конце рычага
  swingDeg: -65                   // ход пинка: весь кик поворачивается на валу назад-вниз
};

const DEG = Math.PI / 180;

/** Геометрия кика (рычаг жёсткий): для пересчёта мыши в ход рычага. */
function getFullKickGeom() {
  const lay = getTransmissionLayout();
  const k = lay.k;
  const K = KICK_LAYOUT_MM;
  const kx = Math.cos(K.knuckleDeg * DEG) * K.knuckleLen + Math.cos(K.armDeg * DEG) * K.armLen;
  const ky = Math.sin(K.knuckleDeg * DEG) * K.knuckleLen + Math.sin(K.armDeg * DEG) * K.armLen;
  const rest = Math.atan2(ky, kx);
  return {
    pivot: { x: lay.crank.x + K.shaft.x * k, y: lay.crank.y + K.shaft.y * k },
    length: Math.hypot(kx, ky) * k,
    rest,
    down: rest + K.swingDeg * DEG,
    hitR: 24
  };
}

function smooth01(x) {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

/**
 * Точки кика YZ в мире. Кулак и рычаг — одна жёсткая деталь на шлицах вала. На конце рычага
 * на шарнире сидит лапка: в покое она сложена поперёк рычага вверх (рычаг + лапка = «Г»);
 * при захвате лапка поворачивается на 90° вокруг оси рычага и встаёт наружу, к зрителю
 * (в проекции укорачивается до торца с насечкой). Затем пинок поворачивает весь кик на валу.
 */
function getYzKickPoints() {
  const kg = getFullKickGeom();
  const k = getTransmissionPxPerMm();
  const K = KICK_LAYOUT_MM;
  const ue = smooth01(kickStarter.unfold || 0);
  const swing = (kg.down - kg.rest) * kickStarter.press;
  const kn = K.knuckleDeg * DEG + swing;
  const hinge = {
    x: kg.pivot.x + Math.cos(kn) * K.knuckleLen * k,
    y: kg.pivot.y + Math.sin(kn) * K.knuckleLen * k
  };
  const armAngle = K.armDeg * DEG + swing;
  const armLen = K.armLen * k;
  const pedal = { x: hinge.x + Math.cos(armAngle) * armLen, y: hinge.y + Math.sin(armAngle) * armLen };
  const th = ue * Math.PI * 0.5;               // поворот лапки вокруг оси рычага
  const out = Math.sin(th);                    // насколько лапка смотрит на зрителя
  const pegAngle = armAngle + Math.PI * 0.5;   // сложенная лапка — поперёк рычага, вверх
  const pegLen = K.pegLen * k * Math.cos(th);
  const pegTip = { x: pedal.x + Math.cos(pegAngle) * pegLen, y: pedal.y + Math.sin(pegAngle) * pegLen };
  return { pivot: kg.pivot, hinge, pedal, pegTip, pegAngle, pegLen, knuckleAngle: kn, armAngle, armLen, out, ue, k };
}

function drawYzKickStarter() {
  const P = getYzKickPoints();
  const { pivot, hinge, pedal, armAngle, armLen, ue, k } = P;
  const glow = kickStarter.flash;
  const steel = "#2d3239";
  const steelMid = "#3e444d";
  const edge = "rgba(10, 13, 18, 0.95)";
  const hi = "rgba(205, 216, 232, 0.38)";

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Прилив вала кикстартера на крышке картера и сальник.
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 15 * k, 0, Math.PI * 2);
  ctx.fillStyle = getUnifiedCaseColor(0.88);
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 10.5 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#1a1d22";
  ctx.fill();

  // ── Кулак на шлицах вала: ступица со стяжным болтом и короткое плечо до шарнира ──
  const kn = P.knuckleAngle;
  const hubR = 9.5 * k;
  const kw = 6.2 * k;
  ctx.save();
  ctx.translate(pivot.x, pivot.y);
  ctx.rotate(kn);
  const kl = KICK_LAYOUT_MM.knuckleLen * k;
  ctx.beginPath();
  ctx.moveTo(0, -kw);
  ctx.lineTo(kl, -kw * 0.9);
  ctx.lineTo(kl, kw * 0.9);
  ctx.lineTo(0, kw);
  ctx.closePath();
  ctx.fillStyle = steelMid;
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, hubR, 0, Math.PI * 2);
  ctx.fillStyle = steelMid;
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, hubR * 0.55, 0, Math.PI * 2);
  ctx.fillStyle = "#15181c";
  ctx.fill();
  ctx.strokeStyle = "rgba(150, 160, 175, 0.55)";
  ctx.lineWidth = 0.9;
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * hubR * 0.32, Math.sin(a) * hubR * 0.32);
    ctx.lineTo(Math.cos(a) * hubR * 0.52, Math.sin(a) * hubR * 0.52);
    ctx.stroke();
  }
  ctx.fillStyle = "#15181c";
  ctx.fillRect(-hubR - 1, -0.9 * k, hubR * 0.6, 1.8 * k);     // прорезь хомута
  ctx.fillStyle = "#8f9aa8";
  ctx.fillRect(-hubR * 0.85, hubR * 0.55, 5.2 * k, 4 * k);    // стяжной болт
  ctx.strokeStyle = edge;
  ctx.lineWidth = 0.8;
  ctx.strokeRect(-hubR * 0.85, hubR * 0.55, 5.2 * k, 4 * k);
  ctx.restore();

  // ── Рычаг: кованый, жёстко продолжает кулак ──
  const w1 = 3.6 * k;     // полутолщина у педали
  const w0 = 5.2 * k;     // у шарнира
  const wMul = 1;
  ctx.save();
  ctx.translate(hinge.x, hinge.y);
  ctx.rotate(armAngle);
  ctx.beginPath();
  ctx.moveTo(0, -w0 * wMul);
  ctx.quadraticCurveTo(armLen * 0.55, -w0 * 0.75 * wMul, armLen, -w1 * wMul);
  ctx.lineTo(armLen, w1 * wMul);
  ctx.quadraticCurveTo(armLen * 0.55, w0 * 0.85 * wMul, 0, w0 * wMul);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, -w0, 0, w0);
  grad.addColorStop(0, steelMid);
  grad.addColorStop(1, steel);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(w0 * 1.6, -w0 * 0.55 * wMul);
  ctx.quadraticCurveTo(armLen * 0.55, -w0 * 0.45 * wMul, armLen - 6 * k, -w1 * 0.5 * wMul);
  ctx.strokeStyle = hi;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  // ── Складная лапка на конце рычага: шарнир, стержень, торец с насечкой ──
  const { pegTip, pegAngle, pegLen, out } = P;
  if (glow > 0.01) {
    ctx.beginPath();
    ctx.arc(pedal.x, pedal.y, 16 + glow * 10, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 201, 128, ${0.12 + glow * 0.24})`;
    ctx.fill();
  }
  const pw = 4.6 * k;                          // полуширина лапки
  ctx.save();
  ctx.translate(pedal.x, pedal.y);
  ctx.rotate(pegAngle);
  // Стержень лапки (в проекции короче, когда лапка выходит к зрителю).
  if (pegLen > 0.5) {
    ctx.beginPath();
    ctx.rect(0, -pw, pegLen, pw * 2);
    const pg = ctx.createLinearGradient(0, -pw, 0, pw);
    pg.addColorStop(0, "#5a636e");
    pg.addColorStop(1, steel);
    ctx.fillStyle = pg;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    // Насечка по боковой грани (наружу, по ходу рычага) — после поворота окажется сверху.
    ctx.fillStyle = "#9aa5b4";
    const n = Math.max(2, Math.round(pegLen / (4.5 * k)));
    for (let i = 0; i < n; i += 1) {
      const y0 = pw;
      const x0 = (i + 0.2) * (pegLen / n);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + (pegLen / n) * 0.3, y0 + 2.2 * k * (1 - out));
      ctx.lineTo(x0 + (pegLen / n) * 0.6, y0);
      ctx.closePath();
      ctx.fill();
    }
  }
  // Торец лапки: виден, когда лапка развёрнута к зрителю.
  if (out > 0.05) {
    const d = 10 * k * out;                    // торец в проекции
    ctx.beginPath();
    ctx.rect(pegLen - d * 0.15, -pw * 1.15, d, pw * 2.3);
    ctx.fillStyle = "#4a515b";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = "#b5c0cd";
    const teeth = 4;
    for (let i = 0; i < teeth; i += 1) {
      const y0 = -pw * 1.15 + (i + 0.2) * (pw * 2.3 / teeth);
      const x0 = pegLen - d * 0.15 + d;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + 2.4 * k * out, y0 + (pw * 2.3 / teeth) * 0.3);
      ctx.lineTo(x0, y0 + (pw * 2.3 / teeth) * 0.6);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();

  // Шарнир лапки: ось вдоль рычага — в проекции видна как втулка поперёк конца рычага.
  ctx.save();
  ctx.translate(pedal.x, pedal.y);
  ctx.rotate(armAngle);
  ctx.beginPath();
  ctx.rect(-5 * k, -4.2 * k, 10 * k, 8.4 * k);
  ctx.fillStyle = steelMid;
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-5 * k, 0);
  ctx.lineTo(5 * k, 0);
  ctx.strokeStyle = "rgba(150, 160, 175, 0.6)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Переход кулак → рычаг: заклёпанный бобышкой стык (не шарнир).
  ctx.beginPath();
  ctx.arc(hinge.x, hinge.y, 6.4 * k, 0, Math.PI * 2);
  ctx.fillStyle = steelMid;
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(hinge.x, hinge.y, 2.4 * k, 0, Math.PI * 2);
  ctx.fillStyle = "#8f9aa8";
  ctx.fill();
  void ue;
  ctx.restore();
}

function norm2(x, y) {
  const l = Math.hypot(x, y) || 1;
  return { x: x / l, y: y / l };
}

export { CYLINDER_TILT_DEG, DEG, HB, KICK_LAYOUT_MM, TRANSMISSION_LAYOUT_MM, applyEngineTiltTransform, circlePoints, convexHull, drawEngineCasesBack, drawHandlebar, drawHandlebarGrip, drawHandlebarLever, drawHandlebarStartButton, drawUnifiedCaseBolts, drawUnifiedCaseSeam, drawYzKickStarter, engineLocalFromWorld, getCasePieces, getClutchHeatColor, getClutchLeverFromPointer, getCylinderTiltRad, getFullKickGeom, getHandlebarHit, getHandlebarLayout, getTransmissionLayout, getTransmissionPxPerMm, getUnifiedCaseColor, getUnifiedCaseLugs, getYzKickPoints, handlebarAnim, hbDraw, isInsideConvexPoly, norm2, smooth01, toHandlebarLocal, traceGear, traceGearboxCavity, tracePolys, undoEngineTiltTransform };
