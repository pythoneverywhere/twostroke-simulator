import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { engineSound } from "../audio/engine-sound.js";
import { getEngineBodyGeom, isInsideUnifiedGrayPath } from "../geometry/section-geometry.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { getCastingFrame, getLeftCavityX } from "../render/engine-body-render.js";
import { getCrankPinPos, getRenderMPerPx, getWristPinPos, rodDims } from "../render/crank-render.js";
import { getPistonPartGeom } from "../render/engine-parts-render.js";
import { engine, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";
import { asmHas, getAssemblyPhysics } from "../../engine-core/assembly/assembly-state.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "freeRod", { get: () => freeRod, configurable: true, enumerable: true });

REG.getAssemblyFlowMask = getAssemblyFlowMask;
REG.updateFreeRod = updateFreeRod;
REG.drawFreeRodNicks = drawFreeRodNicks;
REG.drawFreeRodFx = drawFreeRodFx;
REG.drawPistonOnFreeRod = drawPistonOnFreeRod;

/**
 * Физика разобранного двигателя 2Т (детали снимает engine-assembly.js).
 *
 *  • getAssemblyPhysics — что снято, то и меняет газовую модель (gas-model.js): без свечи цилиндр
 *    открыт в атмосферу через резьбовое отверстие Ø11.5 мм — при кике смесь бьёт оттуда струёй;
 *    без головки цилиндр открыт всем зеркалом; без цилиндра нет окон и каналов, картер открыт
 *    горловиной; без половины картера полость коленвала открыта целиком; без поршня объёмы не
 *    меняются и газу не на что давить; без коленвала вал не провернуть; без лепесткового пакета
 *    окно впуска открыто в обе стороны. Свеча, снятая с мотора, остаётся на проводе — при
 *    прокрутке на ней видна искра (проверка искры «на массу»).
 *  • getAssemblyFlowMask — те же сведения для частиц и карты давления (flow-field.js, main.js).
 *  • Свободный шатун: без поршня (или без цилиндра, с поршнем) шатун ничем не направлен — это
 *    физический маятник на шатунной шейке. Шейка движется по окружности, её ускорение ω²r при
 *    прокрутке в десятки раз больше g, и шатун (с поршнем — тяжелее) бьётся о кромки горловины
 *    картера и шпильки цилиндра: удар — звук (engine-sound.js), стружка алюминия и забоины
 *    на кромке.
 *
 * Координаты — разрез двигателя до наклона (как у drawEngine).
 */

const FREE_ROD = {
  massRod: 0.1,       // кг, шатун YZ125 (≈ равномерный стержень)
  massPiston: 0.11,   // кг, поршень с пальцем и кольцом
  damp: 0.9,          // 1/с, трение в подшипнике нижней головки
  restitution: 0.32,  // отскок от алюминия
  soundMin: 0.35,     // м/с — тише не слышно
  chipMin: 1.6,       // м/с — от такого удара летит стружка
  nickMin: 0.9        // м/с — остаётся забоина
};

const freeRod = {
  chi: -Math.PI / 2,  // направление от шатунной шейки к верхней головке (экран: y вниз)
  w: 0,               // угловая скорость, рад/с (модельное время)
  mode: "none",       // none | guided | held | free
  lastNow: 0,
  prevTotal: null,
  withPiston: false,
  nicks: [],          // забоины на кромке картера { x, y, d }
  chips: [],          // стружка { x, y, vx, vy, life, ttl, s }
  flashes: [],        // вспышки удара { x, y, life, k }
  lastSoundSim: 0,
  simTime: 0,
  hits: 0,
  warned: false
};

// ───────────────────────────── что снято ─────────────────────────────


/** Маска полостей для частиц и карты давления; null — мотор собран. */
function getAssemblyFlowMask() {
  if (typeof REG.isEngineAssemblyIntact === "function" && REG.isEngineAssemblyIntact()) return null;
  const g = getEngineBodyGeom();
  const f = getCastingFrame(g);
  const mm = getSectionMmPerPx();
  const A = getAssemblyPhysics();
  return {
    noHead: !asmHas("head"),
    noCylinder: !asmHas("cylinder"),
    noCrank: !asmHas("crank"),
    plugOut: A.plugOut,
    caseOpen: !asmHas("caseHalf") || !asmHas("caseLeft"),
    noCase: !asmHas("caseLeft"),
    reedOut: A.reedOut,
    pistonGuided: asmHas("piston") && asmHas("cylinder"),
    deckY: f.baseY,
    jointY: g.jointY,
    plugX: g.sparkX,
    plugY: g.apexY,
    plugTopY: f.headTopY - 2 / mm
  };
}

// ───────────────────────────── свободный шатун ─────────────────────────────

/** Ускорение свободного падения в координатах разреза (мотор наклонён на раме). */
function getLocalGravity() {
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  return { x: 9.81 * Math.sin(tilt), y: 9.81 * Math.cos(tilt) };
}

/** Направление шатуна, когда поршень идёт в цилиндре. */
function getGuidedRodChi(crankAngleVis) {
  const pin = getCrankPinPos(crankAngleVis);
  const wrist = getWristPinPos(getPistonY());
  return Math.atan2(wrist.y - pin.y, wrist.x - pin.x);
}

/** Стенки, о которые бьётся шатун: дека картера и шпильки цилиндра. */
function getFreeRodWalls() {
  const g = getEngineBodyGeom();
  const f = getCastingFrame(g);
  const baseL = getLeftCavityX(g, f.baseY - 4) - f.w - 9;
  const baseR = g.rightWallX + f.w + 9;
  const studs = [];
  // Шпильки торчат, только когда цилиндр снят (и стоит правая половина — шпильки в обеих).
  if (!asmHas("cylinder")) for (const x of [baseL + 6, baseR - 6]) studs.push({ x, top: f.baseY - 34, half: 2.6 });
  return { deckY: f.baseY + 1, studs };
}

function isFreeRodSolidAt(x, y, W) {
  for (const s of W.studs) if (Math.abs(x - s.x) < s.half && y > s.top && y < W.deckY) return true;
  if (y <= W.deckY) return false;
  return !isInsideUnifiedGrayPath(x, y);
}

/** Точки контура шатуна (и поршня на нём) при угле chi. Возвращает массив { x, y, l } — l: плечо, px. */
function getFreeRodProbePoints(pin, chi, withPiston) {
  const L = engineGeom.rodLength;
  const d = rodDims();
  const ux = Math.cos(chi);
  const uy = Math.sin(chi);
  const nx = -uy;
  const ny = ux;
  const pts = [];
  for (const s of [0.42, 0.58, 0.74]) {
    const hw = d.shankBig + (d.shankSmall - d.shankBig) * s;
    for (const k of [-1, 1]) pts.push({ x: pin.x + ux * s * L + nx * hw * k, y: pin.y + uy * s * L + ny * hw * k, l: s * L });
  }
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    pts.push({ x: pin.x + ux * L + Math.cos(a) * d.smallR, y: pin.y + uy * L + Math.sin(a) * d.smallR, l: L });
  }
  if (withPiston) {
    const yRef = engineGeom.pistonMinY;
    const P = getPistonPartGeom(yRef);
    const wr = getWristPinPos(yRef);
    const wx = pin.x + ux * L;
    const wy = pin.y + uy * L;
    const th = chi + Math.PI / 2;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const top = yRef - P.dome;
    const mid = 0.5 * (top + P.bottom);
    for (const [px, py] of [[P.left, top], [P.right, top], [P.left, mid], [P.right, mid], [P.left, P.bottom], [P.right, P.bottom], [P.cx, top]]) {
      const rx = px - wr.x;
      const ry = py - wr.y;
      pts.push({ x: wx + rx * c - ry * s, y: wy + rx * s + ry * c, l: Math.hypot(L + -ry, rx) });
    }
  }
  return pts;
}

function findFreeRodContact(pin, chi, withPiston, W) {
  for (const p of getFreeRodProbePoints(pin, chi, withPiston)) if (isFreeRodSolidAt(p.x, p.y, W)) return p;
  return null;
}

/**
 * Режим шатуна определяет engine-assembly.js (getRodConstraint): guided — поршень в цилиндре,
 * held — шатун придерживают руками (идёт снятие/установка поршня или цилиндра), free — болтается.
 */
function updateFreeRod(crankAngleVis) {
  const R = freeRod;
  const c = typeof REG.getRodConstraint === "function" ? REG.getRodConstraint() : { mode: "guided" };
  const now = performance.now();
  const realDt = Math.min(0.05, Math.max(0, (now - (R.lastNow || now)) / 1000));
  R.lastNow = now;
  const total = typeof REG.gasModel !== "undefined" ? REG.gasModel.totalAngle : 0;
  const dA = R.prevTotal === null ? 0 : total - R.prevTotal;
  R.prevTotal = total;
  R.withPiston = Boolean(c.withPiston);
  stepFreeRodFx(realDt);
  if (c.mode === "guided" || c.mode === "none") {
    R.mode = c.mode;
    R.chi = getGuidedRodChi(crankAngleVis);
    R.w = 0;
    return;
  }
  if (c.mode === "held") {
    R.mode = "held";
    if (Number.isFinite(c.chi)) R.chi = c.chi;
    R.w = 0;
    return;
  }
  R.mode = "free";
  const ts = typeof REG.getTimeScale === "function" ? REG.getTimeScale() : 1;
  const simDt = realDt * ts;
  if (!(simDt > 0)) return;
  const mpp = getRenderMPerPx();
  const L = engineGeom.rodLength;
  const r = engineGeom.crankRadius;
  const mr = FREE_ROD.massRod;
  const mp = R.withPiston ? FREE_ROD.massPiston : 0;
  // Физический маятник: χ'' = k/ℓ · (g − a_шейки)·d′, k = (m_ш/2 + m_п)/(m_ш/3 + m_п).
  const k = (0.5 * mr + mp) / (mr / 3 + mp);
  const lenM = L * mpp;
  const omega = dA / simDt;
  const n = Math.min(1500, Math.max(1, Math.ceil(simDt / 1.5e-4), Math.ceil(Math.abs(dA) / 0.04)));
  const h = simDt / n;
  const grav = getLocalGravity();
  const W = getFreeRodWalls();
  const a0 = crankAngleVis - dA;
  let best = null;
  for (let i = 1; i <= n; i += 1) {
    const a = a0 + (dA * i) / n;
    const pin = getCrankPinPos(a);
    // Шейка: x = C + r·sin a, y = C − r·cos a → a = rω²(−sin a, cos a); v = rω(cos a, sin a).
    const ax = r * omega * omega * -Math.sin(a) * mpp;
    const ay = r * omega * omega * Math.cos(a) * mpp;
    const vpx = r * omega * Math.cos(a);
    const vpy = r * omega * Math.sin(a);
    const dpx = -Math.sin(R.chi);
    const dpy = Math.cos(R.chi);
    const acc = (k / lenM) * ((grav.x - ax) * dpx + (grav.y - ay) * dpy) - FREE_ROD.damp * R.w;
    const prevChi = R.chi;
    const prevW = R.w;
    R.w += acc * h;
    R.chi += R.w * h;
    R.simTime += h;
    let hit = findFreeRodContact(pin, R.chi, R.withPiston, W);
    if (!hit) continue;
    // Удар: скорость точки контакта поперёк шатуна (вращение + движение шейки).
    const vn = Math.abs((vpx * dpx + vpy * dpy) + prevW * hit.l) * mpp;
    R.chi = prevChi;
    R.w = -FREE_ROD.restitution * prevW;
    // Шейка сама вдавила шатун в стенку — отталкиваем в ближайшее свободное положение.
    if (findFreeRodContact(pin, R.chi, R.withPiston, W)) {
      let fixed = false;
      for (let step = 1; step <= 50 && !fixed; step += 1) {
        for (const sgn of [1, -1]) {
          const t = prevChi + sgn * step * 0.012;
          if (!findFreeRodContact(pin, t, R.withPiston, W)) {
            R.w = (t - prevChi) / h * 0.4;
            R.chi = t;
            fixed = true;
            break;
          }
        }
      }
    }
    if (!best || vn > best.vn) best = { vn, x: hit.x, y: hit.y };
    if (vn > FREE_ROD.soundMin && R.simTime - R.lastSoundSim > 0.004) {
      R.lastSoundSim = R.simTime;
      onFreeRodImpact(vn, hit.x, hit.y);
    }
  }
  R.chi = Math.atan2(Math.sin(R.chi), Math.cos(R.chi));
  // Защита от разгона численной схемы.
  if (!Number.isFinite(R.chi) || !Number.isFinite(R.w)) {
    R.chi = -Math.PI / 2;
    R.w = 0;
  }
  R.w = Math.max(-400, Math.min(400, R.w));
  void best;
}

function onFreeRodImpact(vn, x, y) {
  const R = freeRod;
  R.hits += 1;
  // Сталь о литой алюминий: глухой удар по картеру (возбуждает моды конструкции).
  if (typeof engineSound !== "undefined" && engineSound.active) engineSound.impulse(1, Math.min(6, 0.9 * vn * (R.withPiston ? 1.4 : 1)));
  if (R.flashes.length < 12) R.flashes.push({ x, y, life: 0, k: Math.min(1, vn / 6) });
  if (vn > FREE_ROD.chipMin) {
    const mpp = getRenderMPerPx();
    const nChip = Math.min(7, 1 + Math.floor(vn / 2));
    for (let i = 0; i < nChip && R.chips.length < 160; i += 1) {
      const sp = (0.15 + Math.random() * 0.35) * vn / mpp * 0.06;
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6;
      R.chips.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, ttl: 0.6 + Math.random() * 0.8, s: 0.6 + Math.random() * 1.2 });
    }
  }
  if (vn > FREE_ROD.nickMin) {
    const near = R.nicks.find((nk) => Math.hypot(nk.x - x, nk.y - y) < 5);
    if (near) near.d = Math.min(1, near.d + vn * 0.04);
    else {
      R.nicks.push({ x, y, d: Math.min(1, vn * 0.08), a: Math.random() * Math.PI });
      if (R.nicks.length > 40) R.nicks.shift();
    }
  }
  if (!R.warned && vn > 2.5 && typeof REG.showAssemblyMessage === "function") {
    R.warned = true;
    REG.showAssemblyMessage(R.withPiston
      ? "Поршень без цилиндра болтается на шатуне и лупит по шпилькам и кромке картера!"
      : "Шатун без поршня бьёт по горловине картера — на кромке остаются забоины", true);
  }
}

function stepFreeRodFx(realDt) {
  const R = freeRod;
  const mpp = getRenderMPerPx();
  const gpx = 9.81 / mpp * 0.25; // стружка лёгкая, сопротивление воздуха велико
  const W = R.chips.length ? getFreeRodWalls() : null;
  for (let i = R.chips.length - 1; i >= 0; i -= 1) {
    const p = R.chips[i];
    p.life += realDt;
    if (p.life > p.ttl) {
      R.chips.splice(i, 1);
      continue;
    }
    p.vy += gpx * realDt;
    p.vx *= Math.exp(-1.5 * realDt);
    const nx = p.x + p.vx * realDt;
    const ny = p.y + p.vy * realDt;
    if (W && isFreeRodSolidAt(nx, ny, W)) {
      p.vx *= -0.3;
      p.vy *= -0.3;
    } else {
      p.x = nx;
      p.y = ny;
    }
  }
  for (let i = R.flashes.length - 1; i >= 0; i -= 1) {
    R.flashes[i].life += realDt;
    if (R.flashes[i].life > 0.09) R.flashes.splice(i, 1);
  }
}

/** Забоины на кромке горловины картера (видны, пока цилиндр снят). */
function drawFreeRodNicks() {
  for (const nk of freeRod.nicks) {
    const r = 1.2 + 2.2 * nk.d;
    ctx.save();
    ctx.translate(nk.x, nk.y);
    ctx.rotate(nk.a);
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.5, r, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(16, 20, 28, ${0.45 + 0.4 * nk.d})`;
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(-0.6, -0.6, r * 1.1, r * 0.6, 0, Math.PI * 1.05, Math.PI * 1.95);
    ctx.strokeStyle = `rgba(230, 238, 250, ${0.35 + 0.4 * nk.d})`;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }
}

/** Стружка и вспышки ударов — поверх шатуна. */
function drawFreeRodFx() {
  const R = freeRod;
  for (const p of R.chips) {
    const a = Math.max(0, 1 - p.life / p.ttl);
    ctx.fillStyle = `rgba(214, 224, 238, ${0.9 * a})`;
    ctx.fillRect(p.x - p.s * 0.5, p.y - p.s * 0.5, p.s, p.s * 0.7);
  }
  for (const f of R.flashes) {
    const t = f.life / 0.09;
    ctx.beginPath();
    ctx.arc(f.x, f.y, 3 + 10 * t * (0.5 + f.k), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 246, 220, ${(1 - t) * (0.4 + 0.5 * f.k)})`;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

/** Где верхняя головка свободного шатуна и как повёрнут поршень на ней. */
function getFreeRodWrist(crankAngleVis) {
  const pin = getCrankPinPos(crankAngleVis);
  const L = engineGeom.rodLength;
  return { x: pin.x + Math.cos(freeRod.chi) * L, y: pin.y + Math.sin(freeRod.chi) * L, theta: freeRod.chi + Math.PI / 2 };
}

/** Поршень на свободном шатуне: рисуется тем же кодом, повёрнутым вокруг пальца. */
function drawPistonOnFreeRod(crankAngleVis) {
  const yRef = engineGeom.pistonMinY;
  const wr = getWristPinPos(yRef);
  const w = getFreeRodWrist(crankAngleVis);
  ctx.save();
  ctx.translate(w.x, w.y);
  ctx.rotate(w.theta);
  ctx.translate(-wr.x, -wr.y);
  REG.drawPistonPart(yRef);
  ctx.restore();
}

// ───────────────────────────── искра на свече «на массе» ─────────────────────────────

/** Искра между электродами снятой свечи (в координатах детали), если только что был разряд. */
function drawBenchPlugSpark(g) {
  if (typeof engine === "undefined" || !engine.benchSpark) return;
  const age = performance.now() - engine.benchSpark;
  if (age > 70) return;
  const k = 1 - age / 70;
  const x = g.sparkX;
  const y = g.apexY + 1.5;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const grad = ctx.createRadialGradient(x, y, 0, x, y, 14);
  grad.addColorStop(0, `rgba(190, 220, 255, ${0.9 * k})`);
  grad.addColorStop(1, "rgba(120, 160, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(x - 14, y - 14, 28, 28);
  ctx.strokeStyle = `rgba(235, 245, 255, ${k})`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x, y - 2);
  ctx.lineTo(x + 1.5, y);
  ctx.lineTo(x - 1, y + 1);
  ctx.lineTo(x + 0.5, y + 3);
  ctx.stroke();
  ctx.restore();
}

Object.defineProperty(REG, "freeRod", { value: freeRod, writable: false, configurable: true, enumerable: true });

export { FREE_ROD, asmHas, drawBenchPlugSpark, drawFreeRodFx, drawFreeRodNicks, drawPistonOnFreeRod, findFreeRodContact, freeRod, getAssemblyFlowMask, getAssemblyPhysics, getFreeRodProbePoints, getFreeRodWalls, getFreeRodWrist, getGuidedRodChi, getLocalGravity, isFreeRodSolidAt, onFreeRodImpact, stepFreeRodFx, updateFreeRod };
