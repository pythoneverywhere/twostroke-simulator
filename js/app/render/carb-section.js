/**
 * Разрез карбюратора с плоским золотником (Keihin PWK у 2Т, Keihin FCR у 4Т) — общий рисунок.
 *
 * Рисуется в миллиметрах: начало координат — выходная (по потоку) грань золотника на оси диффузора,
 * x — по потоку, y — вниз. Вызывающий код ставит преобразование (масштаб px/мм, сдвиг, поворот).
 * Размеры золотника, иглы, распылителя, жиклёров и подъём золотника берутся из модели
 * (js/engine-core/carb-model.ts), поэтому на рисунке видно то же, что считает физика: игла выходит
 * из распылителя, уровень в камере, пузырьки воздуха в эмульсии, струи из распылителя, выхода ХХ,
 * форсунки насоса. Каналы, лежащие в другой плоскости (power jet, пусковой, насос), — пунктиром.
 */
import { circleArea, jetD, needleDiameterAt } from "../../engine-core/carb-model.ts";

const METAL = "#6b7685";
const METAL_D = "#4b5563";
const METAL_L = "#8d98a8";
const EDGE = "#9aa8ba";
const BORE = "#151b26";
const FUEL = "#e0b341";
const FUEL_D = "#a9822a";
const BRASS = "#c9a24a";
const STEEL = "#d9dee6";
const AIR = "rgba(170, 210, 255, 0.45)";

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/** Состояние анимации на каждый карбюратор (фазы бегущих штрихов). */
const anims = new Map();
function animFor(key) {
  let a = anims.get(key);
  if (!a) {
    a = { air: 0, main: 0, pilot: 0, power: 0, starter: 0, pump: 0, line: 0, bub: 0 };
    anims.set(key, a);
  }
  return a;
}

/** Опорные точки рисунка (мм) — для шланга от бака, ручек и границ сцены. */
export function carbSectionAnchors(kind, R, outMm) {
  const L = layoutMm(kind, R);
  return {
    hoseInlet: { x: L.bowl.x0 - 4, y: L.yG + 4 },
    bodyX0: L.xIn - 18,
    bodyX1: outMm ?? L.xOut,
    bowl: L.bowl,
    bottom: L.bottom,
    top: L.towerTop - 10,
    chokeKnob: kind === "fcr" ? { x: L.starterX, y: -R - 13 } : null,
    hotKnob: kind === "fcr" ? { x: L.hotX, y: -R - 11 } : null,
    mouth: { x: L.xIn - 18, y: 0 }
  };
}

function layoutMm(kind, R) {
  const S = kind === "fcr" ? 15 : 16;           // толщина золотника вдоль потока
  const xIn = -46;
  const xOut = 24;
  const yG = R + 7;                              // разъём поплавковой камеры
  const bowl = { x0: -33, x1: 12, y0: yG, y1: yG + 36 };
  return {
    S, xIn, xOut, yG, bowl,
    needleX: -S / 2,
    pilotX: 5,
    bypass: [-2.2, -4.6],
    outletX: kind === "fcr" ? 12 : 4,
    towerTop: -R - 2 * R - 16,
    starterX: -S - 11,
    hotX: 13,
    bottom: bowl.y1 + (kind === "fcr" ? 10 : 2),
    fuelScrewX: 19
  };
}

/** Толщина линии не тоньше minPx экранных пикселей. */
function lw(ctx, mm, minPx = 0.8) {
  const m = ctx.getTransform();
  const s = Math.hypot(m.a, m.b) || 1;
  return Math.max(mm, minPx / s);
}

function rect(ctx, x0, y0, x1, y1, fill, stroke, w = 0.4) {
  ctx.beginPath();
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw(ctx, w); ctx.stroke(); }
}

/** Канал с бензином/воздухом: тёмная трубка, внутри — бегущие штрихи, если течёт. */
function duct(ctx, pts, width, fill, phase, flowing, dashed = false) {
  const path = () => { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]); };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (dashed) ctx.setLineDash([lw(ctx, 1.6, 3), lw(ctx, 1.1, 2)]);
  path();
  ctx.strokeStyle = BORE;
  ctx.lineWidth = lw(ctx, width + 0.5, 1.6);
  ctx.globalAlpha = dashed ? 0.75 : 1;
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (fill) {
    path();
    ctx.strokeStyle = fill;
    ctx.lineWidth = lw(ctx, width, 1);
    ctx.globalAlpha = dashed ? 0.55 : 0.85;
    ctx.stroke();
    if (flowing) {
      ctx.setLineDash([lw(ctx, 1.2, 2.5), lw(ctx, 1.8, 3.5)]);
      ctx.lineDashOffset = -phase;
      path();
      ctx.strokeStyle = "rgba(255, 244, 200, 0.9)";
      ctx.lineWidth = lw(ctx, width * 0.45, 0.7);
      ctx.globalAlpha = 1;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Струя распыла: веер капель от точки (x,y) по направлению (dx,dy). */
function spray(ctx, x, y, dx, dy, k, len, spread, seed) {
  if (k < 0.02) return;
  const n = Math.round(6 + 16 * k);
  ctx.save();
  ctx.fillStyle = `rgba(245, 205, 95, ${0.35 + 0.5 * k})`;
  const nx = -dy, ny = dx;
  for (let i = 0; i < n; i += 1) {
    const t = ((i * 0.618 + seed) % 1);
    const s = ((i * 0.377 + seed * 1.7) % 1) - 0.5;
    const d = t * len * (0.4 + 0.6 * k);
    const px = x + dx * d + nx * s * spread * t;
    const py = y + dy * d + ny * s * spread * t;
    ctx.beginPath();
    ctx.arc(px, py, lw(ctx, 0.35 * (1 - 0.5 * t), 0.7), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Нарисовать разрез. o: {
 *   kind: "pwk"|"fcr", geo (CarbGeometry), tune (CarbTune), st (CarbState),
 *   lift (0..1), air (кг/с через щель), dt (с анимации), levelMm (бензин над дном камеры),
 *   closeMm (уровень закрытия поплавка), choke, hotStart, stackMm (удлинитель раструба), key,
 *   outMm (длина корпуса за золотником)
 * }
 */
export function drawCarbSection(ctx, o) {
  const g = o.geo;
  const R = g.boreM * 500;
  const L = layoutMm(o.kind, R);
  const st = o.st;
  const tune = o.tune;
  const a = animFor(o.key || o.kind);
  const dt = Math.max(0, Math.min(0.1, o.dt || 0));
  const liftMm = clamp(o.lift, 0, 1) * 2 * R;
  const fcr = o.kind === "fcr";
  const S = L.S;
  const xIn = L.xIn;
  const xOut = o.outMm ?? L.xOut;
  const yG = L.yG;
  const bw = L.bowl;
  const nx = L.needleX;

  // фазы бегущих штрихов ∝ расходу
  const flowK = (m, k) => Math.min(60, m * k);
  a.air = (a.air + clamp(o.air * 2500, -40, 160) * dt) % 20;
  a.main = (a.main + flowK(st.mainFlow, 9e4) * dt) % 6;
  a.pilot = (a.pilot + flowK(st.pilotFlow, 6e5) * dt) % 6;
  a.power = (a.power + flowK(st.powerFlow, 2e5) * dt) % 6;
  a.starter = (a.starter + flowK(st.starterFlow, 3e5) * dt) % 6;
  a.pump = (a.pump + flowK(st.pumpFlow, 1e5) * dt) % 6;
  a.line = (a.line + flowK(st.inflow, 6e3) * dt) % 6;
  a.bub = (a.bub + (1 + st.mainBleedAir * 4e4) * dt) % 1;

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // ── раструб и удлинитель ──
  const stack = Math.max(0, o.stackMm || 0);
  const mouthX = xIn - 18 - stack;
  ctx.fillStyle = METAL_D;
  for (const sgn of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(xIn, sgn * (R + 4));
    ctx.lineTo(xIn - stack, sgn * (R + 4));
    ctx.quadraticCurveTo(mouthX + 4, sgn * (R + 4), mouthX - 2, sgn * (R + 13));
    ctx.lineTo(mouthX + 1, sgn * (R + 13));
    ctx.quadraticCurveTo(mouthX + 6, sgn * (R + 1), xIn - stack, sgn * R);
    ctx.lineTo(xIn, sgn * R);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = EDGE;
    ctx.lineWidth = lw(ctx, 0.4);
    ctx.stroke();
  }
  if (stack > 0.5) {
    ctx.fillStyle = "#aeb9c8";
    rect(ctx, xIn - 6, -R - 6, xIn - 3, -R - 3.5, "#aeb9c8");
    rect(ctx, xIn - 6, R + 3.5, xIn - 3, R + 6, "#aeb9c8");
  }

  // ── полость диффузора (до выходной грани золотника; дальше поле течения рисует смесь) ──
  ctx.globalAlpha = 0.85;
  rect(ctx, mouthX + 3, -R, 0, R, BORE);
  ctx.globalAlpha = 1;

  // ── корпус: верхняя стенка с колодцем золотника, нижняя — пол с каналами ──
  ctx.fillStyle = METAL;
  ctx.strokeStyle = EDGE;
  ctx.lineWidth = lw(ctx, 0.5);
  ctx.beginPath();
  ctx.moveTo(xIn, -R);
  ctx.lineTo(xIn, -R - 6);
  ctx.lineTo(-S - 5, -R - 6);
  ctx.lineTo(-S - 5, L.towerTop);
  ctx.lineTo(5, L.towerTop);
  ctx.lineTo(5, -R - 6);
  ctx.lineTo(xOut, -R - 6);
  ctx.lineTo(xOut, -R);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // колодец золотника (полость)
  rect(ctx, -S - 1, L.towerTop + 4, 1, -R, "#202837");
  // крышка, трос газа
  rect(ctx, -S - 7, L.towerTop - 4, 7, L.towerTop + 1, METAL_D, EDGE, 0.4);
  ctx.strokeStyle = "#c7d0dc";
  ctx.lineWidth = lw(ctx, 0.7, 1);
  ctx.beginPath();
  ctx.moveTo(-S / 2, L.towerTop - 4);
  ctx.lineTo(-S / 2, L.towerTop - 16);
  ctx.stroke();
  // пол диффузора
  ctx.fillStyle = METAL;
  ctx.beginPath();
  ctx.rect(xIn, R, xOut - xIn, yG - R);
  ctx.fill();
  ctx.strokeStyle = EDGE;
  ctx.lineWidth = lw(ctx, 0.5);
  ctx.stroke();
  // выходной патрубок
  rect(ctx, xOut - 7, -R - 3, xOut, -R, METAL_L);
  rect(ctx, xOut - 7, R, xOut, R + 3, METAL_L);

  // ── поплавковая камера ──
  ctx.fillStyle = METAL;
  ctx.beginPath();
  ctx.rect(bw.x0, bw.y0, bw.x1 - bw.x0, bw.y1 - bw.y0);
  ctx.fill();
  ctx.stroke();
  const inX0 = bw.x0 + 2, inX1 = bw.x1 - 2, inY0 = yG + 1, inY1 = bw.y1 - 2;
  rect(ctx, inX0, inY0, inX1, inY1, "#1b2230");
  // бензин: уровень от модели (уровень закрытия поплавка — на высоте поплавка под разъёмом)
  const fh = tune.floatHeight;
  const levelY = clamp(yG + Math.max(1.5, fh - 2) + (o.closeMm - o.levelMm), inY0, inY1);
  ctx.globalAlpha = 0.85;
  rect(ctx, inX0, levelY, inX1, inY1, FUEL);
  ctx.globalAlpha = 1;
  // сливной винт
  rect(ctx, -4, bw.y1, 2, bw.y1 + 2, METAL_D);

  // ── поплавок с язычком и игольчатый клапан ──
  const pivot = { x: bw.x0 + 9, y: yG + 3 };
  const floatTop = levelY - 3.2;
  const fx0 = bw.x0 + 12, fx1 = bw.x1 - 4;
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = "#d4dbe5";
  ctx.beginPath();
  ctx.rect(fx0, floatTop, fx1 - fx0, 6.5);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = "#8a96a6";
  ctx.lineWidth = lw(ctx, 0.35);
  ctx.strokeRect(fx0, floatTop, fx1 - fx0, 6.5);
  ctx.strokeStyle = "#b8c2cf";
  ctx.lineWidth = lw(ctx, 0.6, 1);
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(fx0, floatTop + 2);
  ctx.stroke();
  ctx.fillStyle = STEEL;
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, lw(ctx, 0.8, 1.2), 0, Math.PI * 2);
  ctx.fill();
  // седло и игла клапана: игла лежит на язычке поплавка
  const seatX = bw.x0 + 5;
  rect(ctx, seatX - 2, yG - 1.5, seatX + 2, yG + 1.2, BRASS);
  const tang = pivot.y + (floatTop + 2 - pivot.y) * ((seatX - pivot.x) / (fx0 - pivot.x));
  const needleBottom = Math.max(yG + 2, Math.min(levelY, tang + 2.5));
  ctx.fillStyle = STEEL;
  ctx.beginPath();
  ctx.moveTo(seatX - 0.8, needleBottom);
  ctx.lineTo(seatX + 0.8, needleBottom);
  ctx.lineTo(seatX + 0.8, needleBottom - 3.2);
  ctx.lineTo(seatX, needleBottom - 4.2);
  ctx.lineTo(seatX - 0.8, needleBottom - 3.2);
  ctx.closePath();
  ctx.fill();
  // штуцер и канал к седлу
  duct(ctx, [[bw.x0 - 3, yG + 4], [bw.x0 + 1, yG + 4], [seatX, yG + 4], [seatX, yG + 1]], 1.1, st.tapOpen || st.inflow > 0 ? FUEL : null, a.line, st.inflow > 1e-6);
  rect(ctx, bw.x0 - 4, yG + 2.6, bw.x0, yG + 5.4, METAL_L);

  // ── главная система: главный жиклёр → эмульсионная трубка → распылитель ──
  const njTop = R - 1.4;                         // срез распылителя выступает над полом
  const mjY = bw.y1 - 4;
  const njD = g.needleJetD * 1000;
  // держатель с эмульсионной трубкой
  rect(ctx, nx - 2.8, R, nx + 2.8, mjY, METAL_L, EDGE, 0.3);
  rect(ctx, nx - njD / 2, njTop, nx + njD / 2, mjY + 0.5, "#232b38");
  rect(ctx, nx - 2.8, njTop, nx - njD / 2, R, METAL_L);
  rect(ctx, nx + njD / 2, njTop, nx + 2.8, R, METAL_L);
  // бензин в трубке: при расходе — до среза, иначе — на уровне камеры
  const tubeFuelTop = st.mainFlow > 1e-6 ? njTop : Math.max(njTop, levelY);
  if (mjY > tubeFuelTop) rect(ctx, nx - njD / 2 + 0.2, tubeFuelTop, nx + njD / 2 - 0.2, mjY + 0.5, FUEL_D);
  if (st.mainFlow > 1e-6) {
    ctx.save();
    ctx.setLineDash([lw(ctx, 1, 2), lw(ctx, 1.6, 3)]);
    ctx.lineDashOffset = a.main;
    ctx.strokeStyle = "rgba(255, 244, 200, 0.85)";
    ctx.lineWidth = lw(ctx, 0.5, 0.7);
    ctx.beginPath();
    ctx.moveTo(nx + njD * 0.3, mjY);
    ctx.lineTo(nx + njD * 0.3, njTop);
    ctx.stroke();
    ctx.restore();
  }
  // эмульсионные отверстия и пузырьки воздуха
  const holeY0 = R + 2.5, holeY1 = Math.min(mjY - 3, yG + 6);
  ctx.fillStyle = "#11161f";
  for (let y = holeY0; y <= holeY1; y += 2.2) {
    ctx.fillRect(nx - 2.8, y, 1.2, 0.7);
    ctx.fillRect(nx + 1.6, y, 1.2, 0.7);
  }
  const bub = clamp(st.mainBleedAir * 2e4, 0, 1);
  if (bub > 0.02) {
    ctx.fillStyle = "rgba(220, 235, 255, 0.85)";
    const nB = Math.round(3 + 9 * bub);
    for (let i = 0; i < nB; i += 1) {
      const t = (i / nB + a.bub) % 1;
      const y = holeY1 - t * (holeY1 - njTop);
      const x = nx + ((i % 3) - 1) * njD * 0.25;
      ctx.beginPath();
      ctx.arc(x, y, lw(ctx, 0.3, 0.7), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // главный жиклёр (латунный шестигранник с отверстием по номеру)
  const mjR = jetD(tune.mainJet) * 500;
  rect(ctx, nx - 2.6, mjY, nx + 2.6, mjY + 3.2, BRASS, "#7d6420", 0.25);
  rect(ctx, nx - mjR, mjY, nx + mjR, mjY + 3.2, levelY < mjY + 3.2 ? FUEL_D : "#232b38");
  // воздушный главный жиклёр: из раструба по полу в колодец эмульсионной трубки
  const majX = xIn - 5;
  duct(ctx, [[majX, R + 0.2], [majX, R + 1.8], [nx - 3.2, R + 1.8], [nx - 3.2, holeY0 + 1]], 0.9, AIR, 0, false);
  rect(ctx, majX - 1.2, R - 0.3, majX + 1.2, R + 0.9, BRASS);

  // ── игла и золотник ──
  const slideBottom = R - liftMm;
  const cutMm = tune.cutaway * g.cutawayUnitM * 1000;
  // игла: прямая часть и конус по модели; рисуем до пера в распылителе
  // Длина постоянная: при закрытом золотнике перо стоит у главного жиклёра, при полном газе — ещё в распылителе.
  const needleTopY = slideBottom - 6;
  const needleLen = mjY - 2 - (R - 6);
  ctx.fillStyle = "#e9edf3";
  ctx.beginPath();
  const prof = [];
  for (let s = 0; s <= needleLen; s += 1) {
    // точка иглы на высоте y стоит в срезе распылителя, когда золотник поднят на (y − njTop) больше
    const y = needleTopY + s;
    const dMm = needleDiameterAt(g, tune, (liftMm - (y - (slideBottom + (R - njTop)))) / 1000) * 1000;
    prof.push([y, dMm]);
  }
  const tipY = needleTopY + needleLen;
  ctx.moveTo(nx - prof[0][1] / 2, prof[0][0]);
  for (const [y, d] of prof) ctx.lineTo(nx - d / 2, y);
  ctx.lineTo(nx, tipY + 1);
  for (let i = prof.length - 1; i >= 0; i -= 1) ctx.lineTo(nx + prof[i][1] / 2, prof[i][0]);
  ctx.closePath();
  ctx.fill();
  // золотник (поверх иглы сверху): плоский, со срезом на входной кромке
  const slideTop = slideBottom - 2 * R - 8;
  ctx.fillStyle = "#c3ccd8";
  ctx.strokeStyle = "#7d8ba0";
  ctx.lineWidth = lw(ctx, 0.4);
  ctx.beginPath();
  ctx.moveTo(-S, slideTop);
  ctx.lineTo(0, slideTop);
  ctx.lineTo(0, slideBottom);
  ctx.lineTo(-S * 0.45, slideBottom);
  ctx.lineTo(-S, slideBottom - cutMm);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // ролики (FCR) / направляющая
  if (fcr) {
    ctx.fillStyle = STEEL;
    for (const yy of [slideTop + 6, slideTop + 2 * R - 2]) {
      ctx.beginPath();
      ctx.arc(1.6, yy, lw(ctx, 1.4, 1.5), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // держатель иглы и клипса
  rect(ctx, nx - 2.2, slideBottom - 8, nx + 2.2, slideBottom - 4, METAL_D);
  ctx.fillStyle = "#ffcf5a";
  ctx.fillRect(nx - 1.8, slideBottom - 7.2 + (tune.needleClip - g.clipRef) * 0.3, 3.6, 0.6);

  // ── система ХХ ──
  const pY = R + 3.6;                             // горизонтальный канал эмульсии ХХ
  const pjY = bw.y1 - 6;
  const pFuel = st.pilotFlow > 1e-7;
  // жиклёр ХХ и подъёмный канал
  duct(ctx, [[L.pilotX, pjY], [L.pilotX, pY]], 1.0, FUEL_D, a.pilot, pFuel);
  rect(ctx, L.pilotX - 1.6, pjY, L.pilotX + 1.6, pjY + 3, BRASS, "#7d6420", 0.25);
  // канал эмульсии: к выходу ХХ и байпасам
  const outlets = [[L.outletX, R], ...L.bypass.map((x) => [x, R])];
  duct(ctx, [[L.bypass[1], pY], [fcr ? L.fuelScrewX : L.pilotX + 2, pY]], 0.9, pFuel ? "#d9b96a" : "#3a4658", a.pilot, pFuel);
  for (const [x] of outlets) duct(ctx, [[x, pY], [x, R + 0.1]], 0.6, pFuel ? "#d9b96a" : "#3a4658", a.pilot, pFuel);
  if (fcr) {
    // топливный винт снизу: конус в канале к выходу ХХ
    const fsTurns = tune.fuelScrew ?? 1.75;
    const sx = L.fuelScrewX;
    rect(ctx, sx - 2.5, R + 4.5, sx + 2.5, R + 17, METAL);
    const tipYs = pY + 0.4 + fsTurns * 0.5;
    ctx.fillStyle = STEEL;
    ctx.beginPath();
    ctx.moveTo(sx - 1.2, R + 18 + fsTurns * 0.5);
    ctx.lineTo(sx - 1.2, tipYs + 1.4);
    ctx.lineTo(sx, tipYs);
    ctx.lineTo(sx + 1.2, tipYs + 1.4);
    ctx.lineTo(sx + 1.2, R + 18 + fsTurns * 0.5);
    ctx.closePath();
    ctx.fill();
    rect(ctx, sx - 2.2, R + 18 + fsTurns * 0.5, sx + 2.2, R + 19.5 + fsTurns * 0.5, METAL_D);
    duct(ctx, [[sx, pY], [L.outletX, pY]], 0.7, pFuel ? "#d9b96a" : "#3a4658", a.pilot, pFuel);
    // воздушный жиклёр ХХ в раструбе
    const pajX = xIn - 9;
    duct(ctx, [[pajX, R + 0.2], [pajX, R + 4.6], [L.bypass[1] - 1, R + 4.6], [L.bypass[1] - 1, pY]], 0.8, AIR, 0, false);
    rect(ctx, pajX - 1.1, R - 0.3, pajX + 1.1, R + 0.8, BRASS);
  } else {
    // винт качества (воздушный): воздух из раструба через конус винта в эмульсию ХХ
    const asX = xIn + 6;
    const turns = tune.airScrew ?? 1.5;
    duct(ctx, [[xIn - 9, R + 0.2], [xIn - 9, R + 4.6], [L.bypass[1] - 1, R + 4.6], [L.bypass[1] - 1, pY]], 0.8, AIR, 0, false);
    rect(ctx, asX - 2.6, R + 5.5, asX + 2.6, R + 17, METAL);
    const tipYs = R + 5 + turns * 0.5;
    ctx.fillStyle = STEEL;
    ctx.beginPath();
    ctx.moveTo(asX - 1.3, R + 19 + turns * 0.5);
    ctx.lineTo(asX - 1.3, tipYs + 1.5);
    ctx.lineTo(asX, tipYs);
    ctx.lineTo(asX + 1.3, tipYs + 1.5);
    ctx.lineTo(asX + 1.3, R + 19 + turns * 0.5);
    ctx.closePath();
    ctx.fill();
    // пружина и шлиц
    ctx.strokeStyle = "#9aa3b2";
    ctx.lineWidth = lw(ctx, 0.3, 0.6);
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const y = R + 12 + turns * 0.5 + i * 1.1;
      ctx.moveTo(asX - 2, y);
      ctx.lineTo(asX + 2, y + 0.55);
    }
    ctx.stroke();
    rect(ctx, asX - 2.3, R + 19 + turns * 0.5, asX + 2.3, R + 20.6 + turns * 0.5, METAL_D);
  }
  // струи из выходов ХХ
  const pK = clamp(st.pilotFlow / 1.5e-5, 0, 1);
  spray(ctx, L.outletX, R, 0.55, -0.83, pK, 6, 3, a.pilot * 0.17);
  if (liftMm > 0.5) spray(ctx, L.bypass[0], R, 0.6, -0.8, pK * 0.6, 4, 2.5, a.pilot * 0.23);

  // ── power jet (PWK): из камеры по стенке (другая плоскость) к распылителю в потолке ──
  if (!fcr && (tune.powerJet ?? 0) > 0) {
    const px = -S - 6;
    const on = st.powerFlow > 1e-6;
    duct(ctx, [[bw.x0 + 3, bw.y1 - 4], [xIn + 2, bw.y1 - 4], [xIn + 2, -R - 3.5], [px, -R - 3.5], [px, -R + 0.8]], 0.9, FUEL_D, a.power, on, true);
    rect(ctx, px - 1.4, -R - 1, px + 1.4, -R + 1, BRASS);
    spray(ctx, px, -R + 1, 0.7, 0.7, clamp(st.powerFlow / 3e-4, 0, 1), 9, 4, a.power * 0.2);
  }

  // ── FCR: пусковая система, горячий пуск, ускорительный насос ──
  if (fcr) {
    // пусковой плунжер слева от колодца
    const sx = L.starterX;
    const up = o.choke ? 4 : 0;
    rect(ctx, sx - 3.2, -R - 12, sx + 3.2, -R - 6, METAL_D, EDGE, 0.3);
    rect(ctx, sx - 1.4, -R - 9 - up, sx + 1.4, -R - 2.5 - up, STEEL);
    ctx.beginPath();
    ctx.arc(sx, -R - 13 - up, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = o.choke ? "#ffd75a" : "#9aa3b3";
    ctx.fill();
    ctx.strokeStyle = "rgba(10,13,18,0.9)";
    ctx.lineWidth = lw(ctx, 0.35, 0.8);
    ctx.stroke();
    const sOn = st.starterFlow > 1e-7;
    duct(ctx, [[bw.x0 + 6, bw.y1 - 4], [bw.x0 + 6, yG + 9], [xIn + 4, yG + 9], [xIn + 4, -R - 4], [sx, -R - 4], [sx, -R - 5.5]], 0.8, FUEL_D, a.starter, sOn, true);
    duct(ctx, [[sx, -R - 4.2], [3, -R - 4.2], [8, -R - 4.2], [8, -R + 0.2]], 0.9, o.choke ? "#d9b96a" : "#3a4658", a.starter, sOn, true);
    spray(ctx, 8, -R, 0.5, 0.85, clamp(st.starterFlow / 1.5e-4, 0, 1), 7, 3, a.starter * 0.2);
    // горячий пуск: красная кнопка справа, воздух в обход золотника
    const hx = L.hotX;
    const hup = o.hotStart ? 3.5 : 0;
    rect(ctx, hx - 2.6, -R - 10, hx + 2.6, -R - 6, METAL_D, EDGE, 0.3);
    rect(ctx, hx - 1.1, -R - 8 - hup, hx + 1.1, -R - 3 - hup, STEEL);
    ctx.beginPath();
    ctx.arc(hx, -R - 11 - hup, 2.1, 0, Math.PI * 2);
    ctx.fillStyle = o.hotStart ? "#ff5a4a" : "#a8443c";
    ctx.fill();
    ctx.stroke();
    if (o.hotStart) duct(ctx, [[xIn - 2, -R - 1.8], [hx - 3, -R - 1.8], [hx, -R - 1.8], [hx + 4, -R + 0.2]], 1.2, AIR, a.air, true, true);
    // ускорительный насос под камерой: диафрагма, шток к рычагу на оси золотника, утечка, форсунка
    const P = g.pump;
    const px0 = bw.x0 + 4, px1 = bw.x0 + 22, py0 = bw.y1, py1 = bw.y1 + 7;
    rect(ctx, px0, py0, px1, py1, METAL, EDGE, 0.4);
    const stroke = P ? clamp(st.pumpV / P.strokeM3, 0, 1) : 0;
    const dy = py0 + 2 + stroke * 2.6;
    rect(ctx, px0 + 1.5, py0 + 0.8, px1 - 1.5, dy, st.pumpP > 2000 ? FUEL : FUEL_D);
    ctx.strokeStyle = "#2b2f38";
    ctx.lineWidth = lw(ctx, 0.7, 1);
    ctx.beginPath();
    ctx.moveTo(px0 + 1.5, dy);
    ctx.quadraticCurveTo((px0 + px1) / 2, dy + 1.2, px1 - 1.5, dy);
    ctx.stroke();
    // шток и рычаг (снаружи корпуса)
    const rodX = px0 - 3;
    const leverPivot = { x: -S - 8, y: -R - 10 };
    const ang = -0.35 + o.lift * 0.9;
    const arm = { x: leverPivot.x + Math.cos(ang) * -6, y: leverPivot.y + Math.sin(ang) * 6 };
    ctx.save();
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = "#b8c2cf";
    ctx.lineWidth = lw(ctx, 0.6, 1);
    ctx.beginPath();
    ctx.moveTo(leverPivot.x, leverPivot.y);
    ctx.lineTo(arm.x, arm.y);
    ctx.lineTo(rodX, arm.y + 4);
    ctx.lineTo(rodX, py1 - 1);
    ctx.lineTo((px0 + px1) / 2, py1 - 1);
    ctx.lineTo((px0 + px1) / 2, dy + 0.8);
    ctx.stroke();
    ctx.restore();
    // утечка обратно в камеру
    const lx = px1 - 4;
    duct(ctx, [[lx, py0 + 1], [lx, py0 - 1.5]], 0.6, FUEL_D, a.pump, st.pumpLeak > 1e-6);
    rect(ctx, lx - 1, py0 - 0.6, lx + 1, py0 + 0.6, BRASS);
    // канал к форсунке (другая плоскость) и струя в диффузор перед золотником
    const nzX = -S - 4;
    duct(ctx, [[px0 + 2, py0 + 2], [xIn + 7, py0 + 2], [xIn + 7, -R - 2.2], [nzX, -R - 2.2], [nzX, -R + 0.5]], 0.7, FUEL_D, a.pump, st.pumpFlow > 1e-6, true);
    rect(ctx, nzX - 1, -R - 0.8, nzX + 1, -R + 0.8, BRASS);
    spray(ctx, nzX, -R + 0.8, 0.45, 0.9, clamp(st.pumpFlow / 4e-4, 0, 1), 16, 4, a.pump * 0.2);
  }

  // ── воздух в диффузоре: штрихи со скоростью потока; под золотником — сжатая струя ──
  ctx.save();
  ctx.strokeStyle = AIR;
  ctx.lineWidth = lw(ctx, 0.5, 1);
  for (let row = 0; row < 5; row += 1) {
    const y = -R + (2 * R) * (0.1 + row * 0.2);
    const blocked = y < slideBottom;
    const xEnd = blocked ? -S - 1 : xOut;
    for (let x = mouthX - 20 + a.air; x < xEnd; x += 20) {
      const x0 = Math.max(mouthX + 2, x), x1 = Math.min(xEnd, x + 6);
      if (x1 > x0) { ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); }
    }
  }
  ctx.restore();

  // ── струя из распылителя ──
  const mK = clamp(st.mainFlow / (fcr ? 1.8e-3 : 1.2e-3), 0, 1);
  spray(ctx, nx, njTop, 0.75, -0.6, mK, 12 + 10 * mK, 3 + Math.min(liftMm, 8), a.main * 0.15);

  ctx.restore();
}

/** Сечение жиклёра по номеру (для подписей). */
export function jetArea(num) {
  return circleArea(jetD(num));
}

/**
 * Карбюратор снаружи (вид «целиком») — в тех же миллиметрах и с той же раскладкой, что и разрез:
 * всё, что видно в разрезе, закрыто корпусом. o: { kind, geo, tune, stackMm, outMm, edge }.
 */
export function drawCarbExteriorMm(ctx, o) {
  const R = o.geo.boreM * 500;
  const L = layoutMm(o.kind, R);
  const fcr = o.kind === "fcr";
  const S = L.S;
  const xIn = L.xIn;
  const xOut = o.outMm ?? L.xOut;
  const bw = L.bowl;
  const stack = Math.max(0, o.stackMm || 0);
  const mouthX = xIn - 18 - stack;
  const edge = o.edge || "rgba(10, 13, 18, 0.85)";
  const W = R + 6;                                   // полувысота корпуса диффузора
  const vert = (y0, y1) => {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, "#5c6573");
    g.addColorStop(0.3, "#c3cbd6");
    g.addColorStop(0.6, "#8d97a5");
    g.addColorStop(1, "#4c5461");
    return g;
  };
  const horiz = (x0, x1) => {
    const g = ctx.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, "#5c6573");
    g.addColorStop(0.35, "#c9d1dc");
    g.addColorStop(1, "#4f5764");
    return g;
  };
  const rr = (x, y, w, h, r) => {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  };
  const finish = (fill) => {
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = lw(ctx, 0.35, 0.9);
    ctx.stroke();
  };
  const bolt = (x, y, r) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    g.addColorStop(0, "#e3e8ef");
    g.addColorStop(1, "#6d7684");
    finish(g);
    ctx.strokeStyle = "rgba(20, 24, 30, 0.8)";
    ctx.beginPath();
    ctx.moveTo(x - r * 0.6, y);
    ctx.lineTo(x + r * 0.6, y);
    ctx.stroke();
  };

  ctx.save();
  ctx.lineJoin = "round";

  // Поплавковая камера (под корпусом) со сливной пробкой и винтами крышки.
  rr(bw.x0, bw.y0 - 3, bw.x1 - bw.x0, bw.y1 - bw.y0 + 3, 4);
  finish(horiz(bw.x0, bw.x1));
  bolt(bw.x0 + 3.5, bw.y0 + 2, 1.3);
  bolt(bw.x1 - 3.5, bw.y0 + 2, 1.3);
  rr(-4.5, bw.y1 - 0.5, 7, 3, 0.8);
  finish("#3b424e");
  // Штуцер подачи бензина слева на камере.
  rr(bw.x0 - 5, L.yG + 2.4, 5.5, 3.2, 0.8);
  finish(vert(L.yG + 2.4, L.yG + 5.6));
  if (fcr) {
    // крышка ускорительного насоса под камерой и рычаг
    rr(bw.x0 + 3, bw.y1 - 1, 20, 8.5, 2.5);
    finish(horiz(bw.x0 + 3, bw.x0 + 23));
    bolt(bw.x0 + 6, bw.y1 + 4, 1.1);
    bolt(bw.x0 + 20, bw.y1 + 4, 1.1);
  }

  // Прилив под диффузором: держатель распылителя и винт качества / топливный винт.
  const asX = fcr ? L.fuelScrewX : xIn + 6;
  rr(asX - 3.2, R + 3, 6.4, 16.5, 1.5);
  finish(horiz(asX - 3.2, asX + 3.2));
  rr(asX - 2.3, R + 19, 4.6, 2.2, 0.6);
  finish("#a9b3c1");

  // Раструб и корпус диффузора.
  ctx.beginPath();
  ctx.moveTo(xIn, -W);
  ctx.lineTo(xIn - stack, -W + 1.5);
  ctx.quadraticCurveTo(mouthX + 4, -W + 1.5, mouthX - 2, -R - 14);
  ctx.lineTo(mouthX - 2, R + 14);
  ctx.quadraticCurveTo(mouthX + 4, W - 1.5, xIn - stack, W - 1.5);
  ctx.lineTo(xIn, W);
  ctx.closePath();
  finish(vert(-R - 14, R + 14));
  ctx.beginPath();
  ctx.ellipse(mouthX - 1.5, 0, 1.6, R + 12.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#2a2f37";
  ctx.fill();
  if (stack > 0.5) {
    ctx.fillStyle = "#a7b1c0";
    ctx.fillRect(xIn - 6, -W - 0.5, 3, 2 * W + 1);
  }
  rr(xIn, -W, xOut - xIn, L.yG - 2 + W, 2.5);
  finish(vert(-W, L.yG));
  // выходной фланец под резиновый патрубок
  rr(xOut - 6, -W - 1.5, 6, 2 * W + 3, 1.2);
  finish(horiz(xOut - 6, xOut));

  // Башня золотника, крышка с винтами, регулятор троса и трос.
  const tx0 = -S - 6, tx1 = 6;
  rr(tx0, L.towerTop, tx1 - tx0, -W - L.towerTop + 1, 2.5);
  finish(horiz(tx0, tx1));
  rr(tx0 - 1.5, L.towerTop - 4.5, tx1 - tx0 + 3, 5, 1.5);
  finish("#7d8796");
  bolt(tx0 + 1.5, L.towerTop - 2, 1.2);
  bolt(tx1 - 1.5, L.towerTop - 2, 1.2);
  const cx = -S / 2;
  rr(cx - 2.2, L.towerTop - 12, 4.4, 7.5, 0.8);
  finish("#a9b3c1");
  ctx.strokeStyle = "#16191e";
  ctx.lineWidth = lw(ctx, 2.2, 2);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx, L.towerTop - 12);
  ctx.bezierCurveTo(cx, L.towerTop - 36, cx - 18, L.towerTop - 42, cx - 38, L.towerTop - 38);
  ctx.stroke();

  if (fcr) {
    // подсос (жёлтая ручка) и горячий пуск (красная кнопка) сверху корпуса
    for (const [x, col, r] of [[L.starterX, o.choke ? "#ffd75a" : "#c9a23a", 2.6], [L.hotX, o.hotStart ? "#ff5a4a" : "#a8443c", 2.1]]) {
      rr(x - 2.8, -W - 5, 5.6, 5.2, 1);
      finish("#5c6573");
      ctx.beginPath();
      ctx.arc(x, -W - 7, r, 0, Math.PI * 2);
      finish(col);
    }
  } else {
    // винт оборотов холостого хода с накаткой — сбоку корпуса за золотником
    const ix = 8;
    rr(ix - 2, R + 1, 4, 8, 0.6);
    finish("#c2a560");
    ctx.strokeStyle = "rgba(14, 19, 28, 0.8)";
    ctx.lineWidth = lw(ctx, 0.25, 0.6);
    ctx.beginPath();
    for (let y = R + 2.2; y < R + 8.6; y += 1.3) { ctx.moveTo(ix - 2, y); ctx.lineTo(ix + 2, y); }
    ctx.stroke();
  }
  ctx.restore();
}
