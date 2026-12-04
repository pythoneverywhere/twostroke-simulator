import { REG } from "../../engine-core/registry.ts";
import { PRESSURE_VISUAL_GAIN, ctx } from "../core.js";
import { getHotMetalColor } from "../../engine-core/two-stroke/thermal.js";
import { EXHAUST_PIPE_PROFILES, getExhaustPipeCell, getExhaustPipeLengthM } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { castingColor } from "./engine-body-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getPassThroughOpenings } from "../../engine-core/two-stroke/engine-geometry.ts";
import { EngineModel } from "../../engine-core/geometry/engine-model.js";
import { P_AMB } from "../../engine-core/two-stroke/gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "EXHAUST_PIPE_WALL_MM", { get: () => EXHAUST_PIPE_WALL_MM, configurable: true, enumerable: true });
Object.defineProperty(REG, "exhaustPipeRoute", { get: () => exhaustPipeRoute, configurable: true, enumerable: true });
REG.getExhaustPxPerMm = getExhaustPxPerMm;
REG.buildExhaustPipeRoute = buildExhaustPipeRoute;
REG.getExhaustPipePoint = getExhaustPipePoint;
REG.traceExhaustPipeBand = traceExhaustPipeBand;

/**
 * Отрисовка резонатора и его трассы.
 *
 * Трасса задаётся как гибка настоящей трубы — прямые участки и дуги заданного радиуса,
 * в миллиметрах от оси коленвала (мир без наклона цилиндра): от фланца выпуска колено уходит
 * вниз перед картером, диффузоры и «пузо» идут назад под днищем двигателя, отражающий конус —
 * за коробкой передач, стингер поднимается назад-вверх и открыт в атмосферу. Длины участков по профилю — те же, что в 1D-модели (exhaust-pipe.js).
 *
 * Рисуется в координатах разреза двигателя (внутри поворота на наклон цилиндра), поэтому
 * трасса, построенная в мире, переводится в них обратным поворотом.
 */

const EXHAUST_ROUTE_MM = [
  { line: 25 },                 // прямой участок из фланца
  { arcTo: 90, r: 80 },         // колено вниз
  { lineToY: 75 },              // вниз перед картером
  { arcTo: 180, r: 120 },       // под днище
  { lineToX: -243 },            // назад под двигателем: диффузоры и «пузо»
  { arcTo: 230, r: 110 },       // за коробкой — вверх (отражающий конус)
  { lineToS: Infinity }         // стингер — срез в атмосферу
];
const EXHAUST_PIPE_WALL_MM = 1.6;
const EXHAUST_PIPE_STEP_MM = 4;

const exhaustPipeRoute = { key: "", n: 0, s: null, x: null, y: null, tx: null, ty: null, lengthMm: 0, wallT: null };
// Трасса полной длины для снятой трубы на верстаке (в 1D-модели без трубы длина ≈ 0).
const exhaustPipeBenchRoute = { key: "", n: 0, s: null, x: null, y: null, tx: null, ty: null, lengthMm: 0, wallT: null };

function getExhaustPxPerMm() {
  return EngineModel.DEFAULT_STROKE_PX / (REG.engineSpec.strokeM * 1000);
}

/** Фланец трубы в координатах разреза: середина выхода канала выпуска. */
function getExhaustFlangeLocal() {
  const ex = getPassThroughOpenings().exhaust;
  return { x: ex.x, y: (ex.outY1 + ex.outY2) * 0.5 };
}

function buildExhaustPipeRoute(lengthOverrideMm) {
  const tilt = REG.getCylinderTiltRad();
  const F = getExhaustFlangeLocal();
  // В редакторе — длина редактируемого профиля, иначе — та, что посчитана в 1D-модели.
  const editing = typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive();
  const lengthMm = lengthOverrideMm ?? (REG.exhaustPipe.initialized && !editing ? REG.exhaustPipe.length : getExhaustPipeLengthM()) * 1000;
  const key = [tilt.toFixed(4), F.x.toFixed(1), F.y.toFixed(1), lengthMm.toFixed(0)].join("|");
  const R = lengthOverrideMm !== undefined ? exhaustPipeBenchRoute : exhaustPipeRoute;
  if (R.key === key) return R;
  const k = getExhaustPxPerMm();
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  // Фланец в мире, мм от оси коленвала.
  const c = Math.cos(tilt);
  const sn = Math.sin(tilt);
  const lx = (F.x - cx) / k;
  const ly = (F.y - cy) / k;
  let x = lx * c - ly * sn;
  let y = lx * sn + ly * c;
  let ang = tilt;
  let s = 0;
  const pts = [{ s, x, y, ang }];
  const push = () => pts.push({ s, x, y, ang });
  const step = EXHAUST_PIPE_STEP_MM;
  const lineTo = (len) => {
    let rest = Math.max(0, Math.min(len, lengthMm - s));
    while (rest > 1e-6) {
      const d = Math.min(step, rest);
      x += Math.cos(ang) * d;
      y += Math.sin(ang) * d;
      s += d;
      rest -= d;
      push();
    }
  };
  for (const seg of EXHAUST_ROUTE_MM) {
    if (s >= lengthMm) break;
    if (seg.line !== undefined) lineTo(seg.line);
    else if (seg.lineToY !== undefined) {
      const sy = Math.sin(ang);
      if (Math.abs(sy) > 1e-3) lineTo(Math.max(0, (seg.lineToY - y) / sy));
    } else if (seg.lineToX !== undefined) {
      const sx = Math.cos(ang);
      if (Math.abs(sx) > 1e-3) lineTo(Math.max(0, (seg.lineToX - x) / sx));
    } else if (seg.lineToS !== undefined) {
      lineTo(Math.min(seg.lineToS, lengthMm) - s);
    } else if (seg.arcTo !== undefined) {
      let turn = (seg.arcTo * Math.PI) / 180 - ang;
      while (turn > Math.PI) turn -= 2 * Math.PI;
      while (turn <= -Math.PI) turn += 2 * Math.PI;
      const arcLen = Math.abs(turn) * seg.r;
      const nSteps = Math.max(1, Math.ceil(arcLen / step));
      const dAng = turn / nSteps;
      const dLen = arcLen / nSteps;
      for (let i = 0; i < nSteps && s < lengthMm; i += 1) {
        // Хорда дуги: направление посередине шага.
        const mid = ang + 0.5 * dAng;
        const chord = 2 * seg.r * Math.sin(0.5 * Math.abs(dAng));
        x += Math.cos(mid) * chord;
        y += Math.sin(mid) * chord;
        ang += dAng;
        s += dLen;
        push();
      }
    }
  }
  if (s < lengthMm) lineTo(lengthMm - s);
  // Мир (мм) → координаты разреза (px): обратный поворот на наклон.
  const n = pts.length;
  R.n = n;
  R.s = new Float64Array(n);
  R.x = new Float64Array(n);
  R.y = new Float64Array(n);
  R.tx = new Float64Array(n);
  R.ty = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = pts[i];
    const wx = p.x * k;
    const wy = p.y * k;
    R.s[i] = p.s;
    R.x[i] = cx + wx * c + wy * sn;
    R.y[i] = cy - wx * sn + wy * c;
    R.tx[i] = Math.cos(p.ang - tilt);
    R.ty[i] = Math.sin(p.ang - tilt);
  }
  R.lengthMm = s;
  R.key = key;
  return R;
}

/** Точка трубы: s — мм от фланца, lat — поперёк (−1…1 от радиуса). Координаты разреза, px. */
function getExhaustPipePoint(sMm, lat = 0, out = {}) {
  const R = buildExhaustPipeRoute();
  const sc = Math.max(0, Math.min(R.lengthMm, sMm));
  let i = Math.min(R.n - 2, Math.max(0, Math.floor(sc / EXHAUST_PIPE_STEP_MM)));
  while (i > 0 && R.s[i] > sc) i -= 1;
  while (i < R.n - 2 && R.s[i + 1] < sc) i += 1;
  const t = (sc - R.s[i]) / Math.max(1e-9, R.s[i + 1] - R.s[i]);
  const tx = R.tx[i] + (R.tx[i + 1] - R.tx[i]) * t;
  const ty = R.ty[i] + (R.ty[i + 1] - R.ty[i]) * t;
  const tl = Math.hypot(tx, ty) || 1;
  const rPx = 0.5 * REG.getExhaustPipeDiameterAt(sc) * getExhaustPxPerMm() * lat;
  out.x = R.x[i] + (R.x[i + 1] - R.x[i]) * t - (ty / tl) * rPx;
  out.y = R.y[i] + (R.y[i + 1] - R.y[i]) * t + (tx / tl) * rPx;
  out.tx = tx / tl;
  out.ty = ty / tl;
  return out;
}

/** Контур трубы с радиусом rFn(s) (мм) на участке [s0, s1]: путь по одной стороне и обратно. */
function traceExhaustPipeBand(s0, s1, rFn) {
  const R = buildExhaustPipeRoute();
  const k = getExhaustPxPerMm();
  const left = [];
  const right = [];
  for (let i = 0; i < R.n; i += 1) {
    const s = R.s[i];
    if (s < s0 - 1e-6 || s > s1 + 1e-6) continue;
    const r = rFn(s) * k;
    left.push([R.x[i] - R.ty[i] * r, R.y[i] + R.tx[i] * r]);
    right.push([R.x[i] + R.ty[i] * r, R.y[i] - R.tx[i] * r]);
  }
  ctx.beginPath();
  for (let i = 0; i < left.length; i += 1) ctx.lineTo(left[i][0], left[i][1]);
  for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i][0], right[i][1]);
  ctx.closePath();
}

/** Температура стенки по длине: средний узел «труба» тепловой модели × профиль нагрева газом. */
function updateExhaustPipeWallProfile() {
  const P = REG.exhaustPipe;
  if (!P.initialized) return null;
  const R = exhaustPipeRoute;
  if (!R.wallT || R.wallT.length !== P.n) R.wallT = new Float64Array(P.n).fill(REG.engineThermal.T.pipe);
  if (!P.Tavg || P.Tavg.length !== P.n) return null;
  const Ta = REG.engineThermal.ambientK;
  let mean = 0;
  for (let i = P.nDuct; i < P.n; i += 1) mean += P.Tavg[i];
  mean /= Math.max(1, P.n - P.nDuct);
  const ex = Math.max(1, mean - Ta);
  for (let i = 0; i < P.n; i += 1) {
    R.wallT[i] = Ta + (REG.engineThermal.T.pipe - Ta) * Math.max(0.2, (P.Tavg[i] - Ta) / ex);
  }
  return R.wallT;
}

function drawExhaustPipe() {
  const P = REG.exhaustPipe;
  if (!P.initialized) return;
  // Снятая труба лежит на верстаке (engine-assembly.js → drawExhaustPipeBenchPart).
  if (typeof REG.isAssemblyPartInPlace === "function" && !REG.isAssemblyPartInPlace("pipe")) {
    // Трубу только что сняли / ставят: она ещё у мотора — стягивается с патрубка.
    const pose = typeof REG.getAsmEngineLocalPose === "function" ? REG.getAsmEngineLocalPose("pipe") : null;
    if (pose) {
      ctx.save();
      REG.applyPose(pose);
      drawExhaustPipeBenchPart();
      ctx.restore();
    }
    return;
  }
  const R = buildExhaustPipeRoute();
  const wallT = updateExhaustPipeWallProfile();
  const dx = P.dx * 1000;
  const wall = EXHAUST_PIPE_WALL_MM;
  void dx;
  ctx.save();
  ctx.lineJoin = "round";
  // Ячейки резонатора: от фланца (первые nDuct ячеек — канал в цилиндре, он нарисован разрезом).
  const i0 = P.nDuct;
  const sOf = (i) => i * dx - P.ductLen * 1000; // мм от фланца
  // Стальная стенка: цвет по температуре участка (участки внахлёст на шаг трассы — без швов).
  for (let i = i0; i < P.n; i += 1) {
    const s0 = sOf(i);
    const s1 = Math.min(R.lengthMm, sOf(i + 1) + EXHAUST_PIPE_STEP_MM);
    const T = wallT ? wallT[i] : REG.engineThermal.T.pipe;
    traceExhaustPipeBand(s0, s1, (s) => 0.5 * REG.getExhaustPipeDiameterAt(s) + wall);
    ctx.fillStyle = castingColor(T, 0.95);
    ctx.fill();
  }
  // Свечение раскалённого коллектора.
  if (wallT) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = i0; i < P.n; i += 1) {
      const glow = getHotMetalColor(wallT[i]).glow;
      if (glow <= 0.01) continue;
      traceExhaustPipeBand(sOf(i), sOf(i + 1), (s) => 0.5 * REG.getExhaustPipeDiameterAt(s) + wall + 3);
      ctx.fillStyle = `rgba(255, 90, 30, ${0.25 * glow})`;
      ctx.fill();
    }
    ctx.restore();
  }
  // Вид «целиком»: труба сплошная — без газа и давления внутри, с бликом вдоль.
  if (typeof REG.isExteriorView === "function" && REG.isExteriorView()) {
    REG.drawExhaustPipeExteriorShading();
    ctx.restore();
    return;
  }
  // Газ внутри.
  traceExhaustPipeBand(0, R.lengthMm, (s) => 0.5 * REG.getExhaustPipeDiameterAt(s));
  ctx.fillStyle = "rgb(22, 27, 36)";
  ctx.fill();
  // Давление по ячейкам 1D-модели (как карта давления в двигателе: красное — избыток, синее —
  // разрежение). Цвет смешивается с цветом газа заранее и рисуется непрозрачным: участки
  // внахлёст не дают тёмных швов.
  for (let i = i0; i < P.n; i += 1) {
    const c = getExhaustPipeCell(i);
    const g = c.p / P_AMB - 1;
    if (Math.abs(g) < 0.006) continue;
    const alpha = Math.min(0.88, 0.08 + Math.abs(g) * 0.46 * PRESSURE_VISUAL_GAIN);
    const tint = g > 0 ? [255, 72, 58] : [58, 132, 255];
    const base = [22, 27, 36];
    const mix = (k) => Math.round(base[k] + (tint[k] - base[k]) * alpha);
    traceExhaustPipeBand(sOf(i), Math.min(R.lengthMm, sOf(i + 1) + EXHAUST_PIPE_STEP_MM), (s) => 0.5 * REG.getExhaustPipeDiameterAt(s));
    ctx.fillStyle = `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
    ctx.fill();
  }
  // Сварные швы между конусами.
  const pts = EXHAUST_PIPE_PROFILES[P.profileKey || "expansion"];
  ctx.strokeStyle = "rgba(40, 32, 28, 0.55)";
  ctx.lineWidth = 2;
  const k = getExhaustPxPerMm();
  const tmp = {};
  for (let j = 1; j < pts.length - 1; j += 1) {
    const sMm = pts[j].s;
    const a = getExhaustPipePoint(sMm, 0, tmp);
    const r = (0.5 * REG.getExhaustPipeDiameterAt(sMm) + wall) * k;
    ctx.beginPath();
    ctx.moveTo(a.x - a.ty * r, a.y + a.tx * r);
    ctx.lineTo(a.x + a.ty * r, a.y - a.tx * r);
    ctx.stroke();
  }
  // Срез стингера.
  const e = getExhaustPipePoint(R.lengthMm, 0, tmp);
  const re = (0.5 * REG.getExhaustPipeDiameterAt(R.lengthMm) + wall) * k;
  ctx.strokeStyle = "rgba(210, 214, 220, 0.9)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(e.x - e.ty * re, e.y + e.tx * re);
  ctx.lineTo(e.x + e.ty * re, e.y - e.tx * re);
  ctx.stroke();
  ctx.restore();
}

/** Габарит резонатора полной длины в координатах разреза (для верстака). */
function getExhaustPipeBenchBBox() {
  const R = buildExhaustPipeRoute(getExhaustPipeLengthM() * 1000);
  const k = getExhaustPxPerMm();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < R.n; i += 1) {
    const r = (0.5 * REG.getExhaustPipeDiameterAt(R.s[i]) + EXHAUST_PIPE_WALL_MM) * k;
    x0 = Math.min(x0, R.x[i] - r); x1 = Math.max(x1, R.x[i] + r);
    y0 = Math.min(y0, R.y[i] - r); y1 = Math.max(y1, R.y[i] + r);
  }
  return { x0, y0, x1, y1 };
}

/** Снятая труба: стальная, без газа внутри, с фланцем и сварными швами. */
function drawExhaustPipeBenchPart() {
  const R = buildExhaustPipeRoute(getExhaustPipeLengthM() * 1000);
  const k = getExhaustPxPerMm();
  const T = typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized ? REG.engineThermal.T.pipe : 293;
  const band = (rFn) => {
    ctx.beginPath();
    const left = [];
    const right = [];
    for (let i = 0; i < R.n; i += 1) {
      const r = rFn(R.s[i]) * k;
      left.push([R.x[i] - R.ty[i] * r, R.y[i] + R.tx[i] * r]);
      right.push([R.x[i] + R.ty[i] * r, R.y[i] - R.tx[i] * r]);
    }
    for (const p of left) ctx.lineTo(p[0], p[1]);
    for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i][0], right[i][1]);
    ctx.closePath();
  };
  band((s) => 0.5 * REG.getExhaustPipeDiameterAt(s) + EXHAUST_PIPE_WALL_MM);
  ctx.fillStyle = castingColor(T, 0.95);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.6)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // Блик вдоль трубы.
  band((s) => 0.18 * REG.getExhaustPipeDiameterAt(s));
  ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
  ctx.fill();
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.exhaustPipeRoute = exhaustPipeRoute;

Object.defineProperty(REG, "EXHAUST_PIPE_WALL_MM", { value: EXHAUST_PIPE_WALL_MM, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "exhaustPipeRoute", { value: exhaustPipeRoute, writable: false, configurable: true, enumerable: true });

export { EXHAUST_PIPE_STEP_MM, EXHAUST_PIPE_WALL_MM, EXHAUST_ROUTE_MM, buildExhaustPipeRoute, drawExhaustPipe, drawExhaustPipeBenchPart, exhaustPipeBenchRoute, exhaustPipeRoute, getExhaustFlangeLocal, getExhaustPipeBenchBBox, getExhaustPipePoint, getExhaustPxPerMm, traceExhaustPipeBand, updateExhaustPipeWallProfile };
