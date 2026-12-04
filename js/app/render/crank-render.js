import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { engine, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { engineThermal } from "../../engine-core/two-stroke/thermal.js";
import { gasModel, getTimeScale } from "../../engine-core/two-stroke/gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.getCrankAngleOffsetRad = getCrankAngleOffsetRad;
REG.drawCrankAndRod = drawCrankAndRod;

/**
 * Кривошипно-шатунный механизм: полноразмерная щека коленвала с противовесом,
 * двутавровый шатун с неразъёмной нижней головкой (как у 2Т) и игольчатыми подшипниками,
 * поршневой палец в бобышке поршня.
 *
 * Обрыв шатуна (engineThermal.rodBroken): стержень лопается у нижней головки.
 * Коленвал по инерции проворачивается и заклинивает, обломки болтаются на своих пальцах
 * (маятник с подвижной опорой, g и ускорение пальца), бьются о стенки, осколки
 * разлетаются по картеру и оседают на дно. Анимация — только визуальная: физика двигателя
 * в этот момент уже остановлена (updateSeizure → true).
 */

// Размеры деталей в мм (типичный 125-кубовый 2Т), на рисунке переводятся в px по масштабу модели.
const ROD_MM = {
  bigR: 18,          // нижняя головка Ø36
  bigBore: 13,       // отверстие под иглы Ø26
  pinR: 10,          // шатунная шейка Ø20
  needleR: 1.5,      // иглы Ø3
  smallR: 11.5,      // верхняя головка Ø23
  smallBore: 9.5,    // под игольчатый подшипник Ø19
  wristR: 7.5,       // поршневой палец Ø15, полый
  wristHole: 4.5,
  shankBig: 7.5,     // полуширина стержня у нижней головки (15 мм)
  shankSmall: 5.5,   // у верхней (11 мм)
  webR: 56,          // щека Ø112
  mainR: 12.5,       // коренная шейка Ø25
  bossR: 14          // бобышка поршня
};
const ROD_BREAK_FRAC = 0.22; // место излома: доля стержня от нижней головки
let rodDimsCache = null;
function rodDims() {
  const mpp = getRenderMPerPx();
  if (rodDimsCache && rodDimsCache.mpp === mpp) return rodDimsCache;
  const d = { mpp, breakFrac: ROD_BREAK_FRAC };
  for (const k of Object.keys(ROD_MM)) d[k] = (ROD_MM[k] * 1e-3) / mpp;
  rodDimsCache = d;
  return d;
}
// Рваная кромка излома: смещение вдоль оси (px) по высоте сечения от −1 до +1.
const ROD_FRACTURE = [0, 2.6, -1.8, 3.4, -0.6, 1.9, -2.4, 2.2, -1.1, 1.4, 0];

const rodBreakAnim = {
  active: false,
  t: 0,
  lastNow: 0,
  crank0: 0,
  omega0: 0,
  crankVis: 0,
  low: { chi: 0, w: 0 },   // направление обломка от шатунной шейки
  up: { chi: 0, w: 0 },    // направление обломка от поршневого пальца
  pinPrev: null,
  pinVel: null,
  debris: [],
  cracks: []
};

function getCrankAngleOffsetRad() {
  return ((engineGeom.crankPinAngleOffsetDeg ?? 0) * Math.PI) / 180;
}

function getCrankWebRadius() {
  return Math.min(rodDims().webR, engineGeom.crankcaseRx - 6);
}

function getWristPinPos(pistonY) {
  return {
    x: engineGeom.cylinderX + engineGeom.cylinderW * 0.5 + (engineGeom.rodXOffset ?? 0),
    y: pistonY + (engineGeom.pistonPinH ?? engineGeom.pistonHeight * 0.5)
  };
}

function getCrankPinPos(crankAngle) {
  return {
    x: engineGeom.crankcaseCx + Math.sin(crankAngle) * engineGeom.crankRadius,
    y: engineGeom.crankcaseCy - Math.cos(crankAngle) * engineGeom.crankRadius
  };
}

function getRenderMPerPx() {
  return gasModel.mPerPx > 0 ? gasModel.mPerPx : 0.0004;
}

// ───────────────────────────── коленвал ─────────────────────────────

function drawCrankWeb(cx, cy, a) {
  const Rw = getCrankWebRadius();
  const g = ctx.createRadialGradient(cx - Rw * 0.3, cy - Rw * 0.35, Rw * 0.1, cx, cy, Rw);
  g.addColorStop(0, "#4d5d76");
  g.addColorStop(0.7, "#2f3b52");
  g.addColorStop(1, "#212b3d");
  ctx.beginPath();
  ctx.arc(cx, cy, Rw, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "#87a6d0";
  ctx.lineWidth = 2;
  ctx.stroke();
  // Фаска по ободу щеки.
  ctx.beginPath();
  ctx.arc(cx, cy, Rw - 4, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(135, 166, 208, 0.25)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Противовес: тяжёлые (вольфрамовые) вставки напротив шатунной шейки.
  const rc = Rw * 0.64;
  const rPlug = Math.max(4, Rw * 0.15);
  for (const da of [-0.62, 0, 0.62]) {
    const ang = a + Math.PI + da;
    const px = cx + Math.sin(ang) * rc;
    const py = cy - Math.cos(ang) * rc;
    ctx.beginPath();
    ctx.arc(px, py, rPlug, 0, Math.PI * 2);
    ctx.fillStyle = "#171e2b";
    ctx.fill();
    ctx.strokeStyle = "#62789a";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px - rPlug * 0.25, py - rPlug * 0.3, rPlug * 0.35, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(160, 180, 210, 0.18)";
    ctx.fill();
  }
  // Облегчение со стороны шейки: серповидная выборка.
  ctx.beginPath();
  ctx.arc(cx, cy, Rw * 0.86, a - Math.PI / 2 - 0.55, a - Math.PI / 2 + 0.55);
  ctx.arc(cx, cy, Rw * 0.73, a - Math.PI / 2 + 0.55, a - Math.PI / 2 - 0.55, true);
  ctx.closePath();
  ctx.fillStyle = "rgba(10, 14, 22, 0.35)";
  ctx.fill();

  // Коренная шейка вала со шпоночным пазом.
  const mr = rodDims().mainR;
  ctx.beginPath();
  ctx.arc(cx, cy, mr, 0, Math.PI * 2);
  ctx.fillStyle = "#a8b6cb";
  ctx.fill();
  ctx.strokeStyle = "#56647a";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(a);
  ctx.fillStyle = "#2a3446";
  ctx.fillRect(-mr * 0.17, -mr, mr * 0.34, mr * 0.38);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fillStyle = "#56647a";
  ctx.fill();
}

function drawCrankPin(pin, a, withRod = true) {
  const d = rodDims();
  const rr = (d.bigBore + d.pinR) * 0.5;
  const n = withRod ? Math.max(8, Math.floor((Math.PI * 2 * rr) / (d.needleR * 2.3))) : 0;
  // Игольчатый подшипник нижней головки (сепаратор крутится с половинной скоростью).
  if (withRod) {
    ctx.beginPath();
    ctx.arc(pin.x, pin.y, d.bigBore, 0, Math.PI * 2);
    ctx.fillStyle = "#121925";
    ctx.fill();
  }
  ctx.fillStyle = "#a9b6c9";
  for (let i = 0; i < n; i += 1) {
    const t = a * 0.5 + (i / n) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(pin.x + Math.cos(t) * rr, pin.y + Math.sin(t) * rr, d.needleR, 0, Math.PI * 2);
    ctx.fill();
  }
  const g = ctx.createRadialGradient(pin.x - 2, pin.y - 2, 0.5, pin.x, pin.y, rodDims().pinR);
  g.addColorStop(0, "#f4f7fb");
  g.addColorStop(1, "#8e9bb0");
  ctx.beginPath();
  ctx.arc(pin.x, pin.y, rodDims().pinR - 1, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
}

function drawPistonPinBoss(wrist) {
  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, rodDims().bossR, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(20, 28, 40, 0.28)";
  ctx.fill();
  ctx.strokeStyle = "rgba(154, 169, 192, 0.45)";
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawWristPin(wrist) {
  // Игольчатый подшипник верхней головки (иглы Ø2).
  const d = rodDims();
  const rr = (d.smallBore + d.wristR) * 0.5;
  const nr = Math.max(0.8, (d.smallBore - d.wristR) * 0.42);
  const n = Math.max(8, Math.floor((Math.PI * 2 * rr) / (nr * 2.4)));
  ctx.fillStyle = "#a3b0c4";
  for (let i = 0; i < n; i += 1) {
    const t = (i / n) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(wrist.x + Math.cos(t) * rr, wrist.y + Math.sin(t) * rr, nr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, d.wristR, 0, Math.PI * 2);
  ctx.fillStyle = "#d8dfea";
  ctx.fill();
  ctx.strokeStyle = "#6b788d";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, d.wristHole, 0, Math.PI * 2);
  ctx.fillStyle = "#1a2230";
  ctx.fill();
}

// ───────────────────────────── шатун ─────────────────────────────

/** Контур шатуна в локальных координатах: x — от центра нижней головки к верхней (длина L). */
function traceRodOutline(L) {
  const d = rodDims();
  // Галтели: стержень плавно переходит в головки.
  const hb = d.shankBig * 1.5;     // где галтель касается нижней головки
  const hs = d.shankSmall * 1.35;
  const ab = Math.asin(Math.min(0.97, hb / d.bigR));
  const as = Math.asin(Math.min(0.97, hs / d.smallR));
  const xb0 = d.bigR * Math.cos(ab);
  const xs0 = L - d.smallR * Math.cos(as);
  const xb = d.bigR + d.shankBig * 1.2;
  const xs = L - d.smallR - d.shankSmall * 1.1;
  ctx.beginPath();
  ctx.moveTo(xb0, hb);
  ctx.quadraticCurveTo(xb0 + (xb - xb0) * 0.35, d.shankBig, xb, d.shankBig);
  ctx.lineTo(xs, d.shankSmall);
  ctx.quadraticCurveTo(xs0 - (xs0 - xs) * 0.35, d.shankSmall, xs0, hs);
  ctx.arc(L, 0, d.smallR, Math.PI - as, Math.PI + as, true);
  ctx.quadraticCurveTo(xs0 - (xs0 - xs) * 0.35, -d.shankSmall, xs, -d.shankSmall);
  ctx.lineTo(xb, -d.shankBig);
  ctx.quadraticCurveTo(xb0 + (xb - xb0) * 0.35, -d.shankBig, xb0, -hb);
  ctx.arc(0, 0, d.bigR, -ab, ab, true);
  ctx.closePath();
}

function drawRodBody(L) {
  const d = rodDims();
  const g = ctx.createLinearGradient(0, -d.bigR, 0, d.bigR);
  g.addColorStop(0, "#66748a");
  g.addColorStop(0.45, "#cdd8ea");
  g.addColorStop(0.55, "#c3cfe2");
  g.addColorStop(1, "#5d6a80");
  traceRodOutline(L);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "#465267";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Двутавр: продольная выборка стенки стержня.
  const x0 = d.bigR + d.shankBig * 0.6;
  const x1 = L - d.smallR - d.shankSmall * 0.4;
  const h0 = d.shankBig * 0.5;
  const h1 = d.shankSmall * 0.45;
  ctx.beginPath();
  ctx.moveTo(x0 + h0, -h0);
  ctx.lineTo(x1 - h1, -h1);
  ctx.quadraticCurveTo(x1, -h1, x1, 0);
  ctx.quadraticCurveTo(x1, h1, x1 - h1, h1);
  ctx.lineTo(x0 + h0, h0);
  ctx.quadraticCurveTo(x0, h0, x0, 0);
  ctx.quadraticCurveTo(x0, -h0, x0 + h0, -h0);
  ctx.closePath();
  ctx.fillStyle = "#7b889d";
  ctx.fill();
  ctx.strokeStyle = "rgba(40, 50, 66, 0.7)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Смазочные прорези нижней головки (масло из картерной смеси к иглам).
  ctx.strokeStyle = "#1b2331";
  ctx.lineWidth = Math.max(2, d.bigR * 0.1);
  ctx.lineCap = "round";
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(0, 0, (d.bigR + d.bigBore) * 0.5, s * Math.PI * 0.62 - 0.22, s * Math.PI * 0.62 + 0.22);
    ctx.stroke();
  }
  // Отверстия головок.
  ctx.beginPath();
  ctx.arc(L, 0, d.smallBore, 0, Math.PI * 2);
  ctx.fillStyle = "#151c28";
  ctx.fill();
}

/** Рваная граница излома в локальных координатах, сверху вниз. */
function getFracturePoints(L) {
  const d = rodDims();
  const xb = d.bigR + d.breakFrac * (L - d.bigR - d.smallR);
  const pts = [];
  const n = ROD_FRACTURE.length - 1;
  const hw = d.shankBig + 2;
  const k = d.shankBig / 8;
  for (let i = 0; i <= n; i += 1) pts.push({ x: xb + ROD_FRACTURE[i] * k, y: -hw + (2 * hw * i) / n });
  return { xb, pts };
}

/** Целый шатун или его часть (part: "low" | "up"), в текущей системе координат. */
function drawRodLocal(L, part) {
  if (!part) {
    drawRodBody(L);
    return;
  }
  const { pts } = getFracturePoints(L);
  const far = part === "low" ? -rodDims().bigR - 6 : L + rodDims().smallR + 6;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(far, pts[0].y - 20);
  ctx.lineTo(pts[0].x, pts[0].y - 20);
  for (const p of pts) ctx.lineTo(p.x, p.y);
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y + 20);
  ctx.lineTo(far, pts[pts.length - 1].y + 20);
  ctx.closePath();
  ctx.clip();
  drawRodBody(L);
  // Свежий излом — светлый зернистый металл.
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.strokeStyle = "#eef3fa";
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();
}

function drawRodBetween(pin, wrist) {
  const L = Math.hypot(wrist.x - pin.x, wrist.y - pin.y);
  ctx.save();
  ctx.translate(pin.x, pin.y);
  ctx.rotate(Math.atan2(wrist.y - pin.y, wrist.x - pin.x));
  drawRodLocal(L, null);
  ctx.restore();
}

// ───────────────────────────── обрыв ─────────────────────────────

function getRodLengthPx() {
  // Длина шатуна между центрами — та же, что в кинематике.
  return engineGeom.rodLength;
}

function startRodBreakAnim(crankAngleVis, pistonY) {
  const A = rodBreakAnim;
  const th = engineThermal;
  A.active = true;
  A.t = 0;
  A.lastNow = performance.now();
  A.crank0 = crankAngleVis;
  A.crankVis = crankAngleVis;
  A.omega0 = Math.max(60, th.rodBreakOmega || 0);
  const pin = getCrankPinPos(crankAngleVis);
  const wrist = getWristPinPos(pistonY);
  const psi = Math.atan2(wrist.y - pin.y, wrist.x - pin.x);
  // Угловая скорость шатуна в момент обрыва — из кинематики (поршень уже стоит, наклон по шейке).
  const da = 1e-3;
  const pin2 = getCrankPinPos(crankAngleVis + da);
  const psi2 = Math.atan2(wrist.y - pin2.y, wrist.x - pin2.x);
  const psiDot = ((psi2 - psi) / da) * A.omega0;
  A.low.chi = psi;
  A.low.w = psiDot;
  A.up.chi = psi + Math.PI;
  A.up.w = psiDot;
  A.pinPrev = pin;
  A.pinVel = { x: Math.cos(crankAngleVis) * engineGeom.crankRadius * A.omega0, y: Math.sin(crankAngleVis) * engineGeom.crankRadius * A.omega0 };
  A.cracks = [];
  // Осколки — из места излома, со скоростью шатунной шейки.
  const L = getRodLengthPx();
  const { xb } = getFracturePoints(L);
  const bx = pin.x + Math.cos(psi) * xb;
  const by = pin.y + Math.sin(psi) * xb;
  A.debris = [];
  for (let i = 0; i < 14; i += 1) {
    const k = 0.15 + Math.random() * 0.45;
    const sp = (Math.random() - 0.5) * 2;
    const verts = [];
    const nv = 3 + Math.floor(Math.random() * 2);
    const size = (1.2 + Math.random() * 2.8) * 1e-3 / getRenderMPerPx();
    for (let j = 0; j < nv; j += 1) {
      const t = (j / nv) * Math.PI * 2 + Math.random() * 0.6;
      verts.push({ x: Math.cos(t) * size * (0.6 + Math.random() * 0.6), y: Math.sin(t) * size * (0.6 + Math.random() * 0.6) });
    }
    A.debris.push({
      x: bx + (Math.random() - 0.5) * 6,
      y: by + (Math.random() - 0.5) * 6,
      vx: A.pinVel.x * k + sp * 900,
      vy: A.pinVel.y * k + (Math.random() - 0.5) * 1800,
      rot: Math.random() * 6,
      vr: (Math.random() - 0.5) * 60,
      verts,
      shade: Math.random()
    });
  }
}

/** Точка внутри полости: картер (круг) или горловина/цилиндр над ним. */
function isInsideCrankCavity(x, y, C, caseR, boreL, boreR) {
  if (Math.hypot(x - C.x, y - C.y) <= caseR) return true;
  return y < C.y && x > boreL && x < boreR;
}

/** Стенка картера под этим углом (а не проём горловины). */
function isCaseWallAngle(ang, C, caseR, boreL, boreR) {
  const x = C.x + Math.cos(ang) * (caseR + 6);
  const y = C.y + Math.sin(ang) * (caseR + 6);
  return !(y < C.y && x > boreL - 6 && x < boreR + 6);
}

/** Маятник с подвижной опорой: χ'' = 3/(2ℓ)·(g − a_оп)·d′ − c·χ'. ℓ в м, a в м/с². */
function stepStub(s, lenM, ax, ay, dt, damp) {
  const gx = -ax;
  const gy = 9.81 - ay;
  const dpx = -Math.sin(s.chi);
  const dpy = Math.cos(s.chi);
  const acc = (3 / (2 * lenM)) * (gx * dpx + gy * dpy) - damp * s.w;
  s.w += acc * dt;
  s.chi += s.w * dt;
}

function stepRodBreakAnim(pistonY) {
  const A = rodBreakAnim;
  const now = performance.now();
  const real = Math.min(0.05, Math.max(0, (now - A.lastNow) / 1000));
  A.lastNow = now;
  const ts = getTimeScale();
  let remaining = real * ts;
  const mpp = getRenderMPerPx();
  const L = getRodLengthPx();
  const { xb } = getFracturePoints(L);
  const lowLen = xb;
  const upLen = L - xb;
  const C = { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy };
  const caseR = engineGeom.crankcaseRx - 3;
  const wrist = getWristPinPos(pistonY);
  const boreL = engineGeom.cylinderX + 4;
  const boreR = engineGeom.cylinderX + engineGeom.cylinderW - 4;
  const tau = 0.012; // коленвал заклинивает обломком за ~1–2 оборота
  let guard = 0;
  while (remaining > 1e-9 && guard < 6000) {
    guard += 1;
    const dt = Math.min(remaining, A.t < 0.08 ? 2e-5 : 4e-4);
    remaining -= dt;
    A.t += dt;
    A.crankVis = A.crank0 + A.omega0 * tau * (1 - Math.exp(-A.t / tau));
    const pin = getCrankPinPos(A.crankVis);
    // Ускорение шейки (м/с²) — разностями.
    const vx = (pin.x - A.pinPrev.x) / dt;
    const vy = (pin.y - A.pinPrev.y) / dt;
    const ax = ((vx - A.pinVel.x) / dt) * mpp;
    const ay = ((vy - A.pinVel.y) / dt) * mpp;
    A.pinVel = { x: vx, y: vy };
    A.pinPrev = pin;

    // Нижний обломок на шатунной шейке; конец не выходит за стенку картера.
    const low = A.low;
    const prevLow = low.chi;
    stepStub(low, lowLen * mpp, ax, ay, dt, 3);
    const ex = pin.x + Math.cos(low.chi) * (lowLen + 4);
    const ey = pin.y + Math.sin(low.chi) * (lowLen + 4);
    if (!isInsideCrankCavity(ex, ey, C, caseR, boreL, boreR)) {
      const impact = Math.abs(low.w) * lowLen * mpp;
      const ang = Math.atan2(ey - C.y, ex - C.x);
      if (impact > 15 && A.cracks.length < 2 && isCaseWallAngle(ang, C, caseR, boreL, boreR)) {
        if (!A.cracks.some((c) => Math.abs(Math.atan2(Math.sin(c.ang - ang), Math.cos(c.ang - ang))) < 0.3)) {
          A.cracks.push({ ang, size: Math.min(1, impact / 60), seed: Math.random() * 1000 });
        }
      }
      low.chi = prevLow;
      low.w *= -0.3;
    }

    // Верхний обломок на поршневом пальце: поршень стоит, ограничен стенками цилиндра.
    const up = A.up;
    const prevUp = up.chi;
    stepStub(up, upLen * mpp, 0, 0, dt, 2.5);
    const ux = wrist.x + Math.cos(up.chi) * (upLen + 3);
    if (ux < boreL || ux > boreR) {
      up.chi = prevUp;
      up.w *= -0.35;
    }

    // Осколки: баллистика, отскоки от стенки картера.
    const gpx = 9.81 / mpp;
    for (const p of A.debris) {
      if (p.rest) continue;
      p.vy += gpx * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      const dx = p.x - C.x;
      const dy = p.y - C.y;
      const r = Math.hypot(dx, dy);
      if (r > caseR - 2 && !(p.y < C.y && p.x > boreL && p.x < boreR)) {
        const nx = dx / r;
        const ny = dy / r;
        p.x = C.x + nx * (caseR - 2);
        p.y = C.y + ny * (caseR - 2);
        const vn = p.vx * nx + p.vy * ny;
        if (vn > 0) {
          p.vx -= 1.35 * vn * nx;
          p.vy -= 1.35 * vn * ny;
          p.vx *= 0.7;
          p.vy *= 0.7;
          p.vr *= 0.6;
        }
        if (ny > 0.6 && Math.hypot(p.vx, p.vy) < 60) {
          p.rest = true;
          p.vx = 0;
          p.vy = 0;
        }
      }
    }
  }
}

function drawCrackMarks() {
  const C = { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy };
  const R = engineGeom.crankcaseRx + 1;
  for (const c of rodBreakAnim.cracks) {
    let seed = c.seed;
    const rnd = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    // Трещина идёт по стенке картера от места удара: ломаная вдоль и поперёк стенки.
    const branches = 3 + Math.round(c.size * 2);
    for (let i = 0; i < branches; i += 1) {
      let a = c.ang + (rnd() - 0.5) * 0.12;
      let r = R;
      const dirT = rnd() < 0.5 ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(C.x + Math.cos(a) * r, C.y + Math.sin(a) * r);
      const segs = 3 + Math.floor(rnd() * 3);
      for (let k = 0; k < segs; k += 1) {
        a += dirT * (0.02 + rnd() * 0.05) * (0.5 + c.size);
        r += (rnd() - 0.3) * 4;
        ctx.lineTo(C.x + Math.cos(a) * r, C.y + Math.sin(a) * r);
      }
      ctx.strokeStyle = "rgba(8, 11, 16, 0.9)";
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }
    // Сильный удар выбивает кусок стенки — сквозное отверстие.
    if (c.size > 0.7) {
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = c.ang + ((i / 8) * Math.PI * 2);
        const rr = 2.5 + rnd() * 2.5;
        const px = C.x + Math.cos(c.ang) * (R + 2) + Math.cos(a) * rr;
        const py = C.y + Math.sin(c.ang) * (R + 2) + Math.sin(a) * rr;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = "#05070a";
      ctx.fill();
    }
  }
}

function drawDebris() {
  for (const p of rodBreakAnim.debris) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.beginPath();
    p.verts.forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
    ctx.closePath();
    const c = Math.round(150 + 90 * p.shade);
    ctx.fillStyle = `rgb(${c}, ${c + 6}, ${Math.min(255, c + 18)})`;
    ctx.fill();
    ctx.restore();
  }
}

// ───────────────────────────── вход ─────────────────────────────

/**
 * Коленвал, шатун и палец. Вызывается из drawEngine после поршня.
 * opts.rod — шатун запрессован в коленвал; opts.piston — поршень с пальцем стоит на шатуне.
 * opts.rodChi — шатун не направлен поршнем в цилиндре (разборка, assembly-physics.js): висит на
 * шейке под этим углом (от шейки к верхней головке).
 */
function drawCrankAndRod(pistonY, opts = {}) {
  const withRod = opts.rod !== false;
  const withPiston = opts.piston !== false;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const broken = withRod && engineThermal.rodBroken;
  let a = engine.crankAngle + getCrankAngleOffsetRad();
  const wrist = getWristPinPos(pistonY);

  if (broken) {
    if (!rodBreakAnim.active) startRodBreakAnim(a, pistonY);
    stepRodBreakAnim(pistonY);
    a = rodBreakAnim.crankVis;
  } else if (rodBreakAnim.active) {
    rodBreakAnim.active = false; // переборка: новый шатун
    rodBreakAnim.debris = [];
    rodBreakAnim.cracks = [];
  }

  const pin = getCrankPinPos(a);
  drawCrankWeb(cx, cy, a);

  if (!broken) {
    const free = Number.isFinite(opts.rodChi);
    const top = free
      ? { x: pin.x + Math.cos(opts.rodChi) * engineGeom.rodLength, y: pin.y + Math.sin(opts.rodChi) * engineGeom.rodLength }
      : wrist;
    if (withRod) drawRodBetween(pin, top);
    drawCrankPin(pin, a, withRod);
    if (withRod && withPiston) drawWristPin(top);
    return;
  }

  const A = rodBreakAnim;
  const L = getRodLengthPx();
  // Нижний обломок: локальная ось x идёт от шейки вдоль χ_low.
  ctx.save();
  ctx.translate(pin.x, pin.y);
  ctx.rotate(A.low.chi);
  drawRodLocal(L, "low");
  ctx.restore();
  drawCrankPin(pin, a);
  if (withPiston) {
    // Верхний обломок: χ_up направлено от пальца к излому, т.е. ось шатуна = χ_up + π.
    ctx.save();
    ctx.translate(wrist.x, wrist.y);
    ctx.rotate(A.up.chi + Math.PI);
    ctx.translate(-L, 0);
    drawRodLocal(L, "up");
    ctx.restore();
    drawWristPin(wrist);
  }
  drawDebris();
  drawCrackMarks();
}

/** Коленвал на верстаке (с шатуном, если он запрессован): угол щёк и шатуна — какие были при снятии. */
function drawCrankBenchPart(angle, withRod, rodChi = -Math.PI / 2) {
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const pin = getCrankPinPos(angle);
  drawCrankWeb(cx, cy, angle);
  if (withRod) drawRodBetween(pin, { x: pin.x + Math.cos(rodChi) * engineGeom.rodLength, y: pin.y + Math.sin(rodChi) * engineGeom.rodLength });
  drawCrankPin(pin, angle, withRod);
}

/** Шатун отдельно (распрессован): вертикально, нижняя головка внизу в точке (x, y). */
function drawRodBenchPart(x, y) {
  drawRodBetween({ x, y }, { x, y: y - engineGeom.rodLength });
}

export { ROD_BREAK_FRAC, ROD_FRACTURE, ROD_MM, drawCrackMarks, drawCrankAndRod, drawCrankBenchPart, drawCrankPin, drawCrankWeb, drawDebris, drawPistonPinBoss, drawRodBenchPart, drawRodBetween, drawRodBody, drawRodLocal, drawWristPin, getCrankAngleOffsetRad, getCrankPinPos, getCrankWebRadius, getFracturePoints, getRenderMPerPx, getRodLengthPx, getWristPinPos, isCaseWallAngle, isInsideCrankCavity, rodBreakAnim, rodDims, rodDimsCache, startRodBreakAnim, stepRodBreakAnim, stepStub, traceRodOutline };
