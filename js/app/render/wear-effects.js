import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { selectSettingsTab, setSettingsMenuOpen } from "../dom/settings-menu.js";
import { getReedCageGeometry } from "../geometry/section-geometry.js";
import { WEAR_REF_RPM, engineWear } from "../../engine-core/two-stroke/wear.js";
import { coolingWindState } from "./thermal-render.js";
import { getCrankPinPos, getWristPinPos } from "./crank-render.js";
import { engine, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";
import { drivetrain } from "../../engine-core/two-stroke/drivetrain.js";
import { engineThermal } from "../../engine-core/two-stroke/thermal.js";
import { gasModel, getTimeScale } from "../../engine-core/two-stroke/gas-model.js";
import { getCylinderSectionGeom } from "../../engine-core/two-stroke/cylinder-section.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.drawWearPistonOverlay = drawWearPistonOverlay;
REG.drawWearEngineOverlay = drawWearEngineOverlay;
REG.getWearReedPetalFraction = getWearReedPetalFraction;

/**
 * Эффекты износа и разрушения (wear.js):
 *   - вспышки, искры (металл по металлу), обломки с отскоками внутри картера, иглы и шарики
 *     подшипников, хлопья никасила, пламя из пробитой прокладки, масляный туман из сальников,
 *     дым, отломанный лепесток, летящий через картер в цилиндр;
 *   - тряска сцены при поломке и вибрация от разбитых подшипников;
 *   - постоянный вид изношенных деталей: трещины и прогар поршня, лопнувшее кольцо,
 *     отслоившийся никасил, нагар на свече, прогоревший стык головки, подтёки масла;
 *   - баннер с названием поломки и кнопкой «Ремонт».
 * Всё рисуется в координатах разреза двигателя (внутри наклона цилиндра).
 * Обломки поломки остаются лежать на дне картера, пока деталь не заменят.
 */

const wearFx = {
  particles: [],
  flashes: [],
  shake: 0,
  shakeX: 0,
  shakeY: 0,
  lastNow: 0,
  bannerTimer: null
};

const WEAR_FX_MAX = 900;

function wearFxRand(a, b) {
  return a + Math.random() * (b - a);
}

function getWearFxGeom() {
  const g = typeof coolingWindState !== "undefined" ? coolingWindState.geom : null;
  if (!g) return null;
  const pistonY = getPistonY();
  const R = engineGeom.crankcaseRx;
  return {
    g,
    pistonY,
    pistonCx: g.boreX + g.boreW * 0.5,
    jointY: getCylinderSectionGeom().jointY,
    leftOuter: g.boreX - 26,
    rightOuter: g.rightWallX + 26,
    crank: { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy, r: R },
    wrist: getWristPinPos(pistonY),
    crankPin: getCrankPinPos(engine.crankAngle + REG.getCrankAngleOffsetRad())
  };
}

/**
 * Частица. type: spark | shard | needle | ball | flake | flame | smoke | mist | petal.
 * inside — сталкивается со стенками картера (окружность) и дном.
 */
function spawnWearParticle(p) {
  if (wearFx.particles.length >= WEAR_FX_MAX) wearFx.particles.shift();
  wearFx.particles.push(Object.assign({
    vx: 0, vy: 0, rot: 0, vr: 0, age: 0, life: 1, size: 3, g: 900, drag: 0.4,
    inside: false, persist: null, settled: false, verts: null, color: null
  }, p));
}

function makeShardVerts(size) {
  const n = 3 + Math.floor(Math.random() * 3);
  const verts = [];
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2 + wearFxRand(-0.4, 0.4);
    const r = size * wearFxRand(0.45, 1);
    verts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return verts;
}

function burstSparks(x, y, count, speed = 600, opts = {}) {
  const sp = opts.spread ?? 0.8;
  for (let i = 0; i < count; i += 1) {
    const a = opts.dir !== undefined ? opts.dir + wearFxRand(-sp, sp) : wearFxRand(0, Math.PI * 2);
    const v = speed * wearFxRand(0.3, 1);
    spawnWearParticle({ type: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: wearFxRand(0.25, 0.8), g: 700, drag: 1.2, inside: opts.inside ?? false });
  }
}

function burstShards(x, y, count, opts = {}) {
  const sp = opts.spread ?? 1;
  for (let i = 0; i < count; i += 1) {
    const a = opts.dir !== undefined ? opts.dir + wearFxRand(-sp, sp) : wearFxRand(0, Math.PI * 2);
    const v = (opts.speed ?? 420) * wearFxRand(0.3, 1);
    const size = (opts.size ?? 4) * wearFxRand(0.5, 1.3);
    spawnWearParticle({
      type: opts.type || "shard", x: x + wearFxRand(-4, 4), y: y + wearFxRand(-3, 3),
      vx: Math.cos(a) * v, vy: Math.sin(a) * v, rot: wearFxRand(0, 6), vr: wearFxRand(-18, 18),
      size, verts: makeShardVerts(size), life: opts.life ?? 9999, g: 900, drag: 0.3,
      inside: true, persist: opts.persist ?? null, color: opts.color || null, shade: Math.random()
    });
  }
}

function burstSmoke(x, y, count, opts = {}) {
  for (let i = 0; i < count; i += 1) {
    const a = opts.dir !== undefined ? opts.dir + wearFxRand(-0.7, 0.7) : wearFxRand(0, Math.PI * 2);
    const v = (opts.speed ?? 60) * wearFxRand(0.2, 1);
    spawnWearParticle({
      type: opts.type || "smoke", x: x + wearFxRand(-6, 6), y: y + wearFxRand(-6, 6),
      vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: (opts.size ?? 8) * wearFxRand(0.6, 1.3),
      life: (opts.life ?? 2.2) * wearFxRand(0.6, 1.2), g: opts.g ?? -40, drag: 1.4, color: opts.color || null
    });
  }
}

function burstFlame(x, y, dir, count, speed = 380) {
  for (let i = 0; i < count; i += 1) {
    const a = dir + wearFxRand(-0.35, 0.35);
    const v = speed * wearFxRand(0.5, 1.1);
    spawnWearParticle({ type: "flame", x, y: y + wearFxRand(-2, 2), vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: wearFxRand(3, 7), life: wearFxRand(0.12, 0.32), g: -250, drag: 3 });
  }
}

function addWearFlash(x, y, radius, strength = 1) {
  wearFx.flashes.push({ x, y, r: radius, age: 0, life: 0.35 * strength + 0.1, s: strength });
}

function addWearShake(px) {
  wearFx.shake = Math.max(wearFx.shake, px);
}

// ───────────────────────────── поломки → эффекты ─────────────────────────────

function spawnWearFailureFx(ev, G) {
  const { g, pistonY, pistonCx, jointY, crank, wrist, crankPin } = G;
  switch (ev.kind) {
    case "piston":
      addWearFlash(pistonCx, pistonY, 120, 1.4);
      burstSparks(pistonCx, pistonY + 4, 70, 900, { inside: true });
      burstShards(pistonCx, pistonY + 10, 26, { size: 6, speed: 520, persist: "piston", color: [205, 212, 224] });
      burstShards(pistonCx, pistonY + 6, 6, { size: 3, speed: 500, persist: "ring", color: [70, 76, 88] });
      burstSmoke(pistonCx, pistonY, 14, { speed: 90, size: 12, color: [60, 60, 66] });
      addWearShake(16);
      break;
    case "pistonHoled":
      addWearFlash(pistonCx, pistonY + 8, 70, 1);
      burstFlame(pistonCx, pistonY + 10, Math.PI / 2, 40, 420);
      burstShards(pistonCx, pistonY + 14, 8, { size: 3, speed: 300, persist: "piston", color: [230, 170, 120] });
      burstSmoke(pistonCx, pistonY + 20, 10, { speed: 50, color: [70, 64, 60] });
      addWearShake(6);
      break;
    case "ring":
      burstSparks(g.rightWallX - 4, pistonY + 7, 40, 700, { dir: Math.PI, spread: 1.2, inside: true });
      burstSparks(g.boreX + 4, pistonY + 7, 20, 600, { dir: 0, spread: 1.2, inside: true });
      burstShards(g.rightWallX - 6, pistonY + 7, 7, { size: 2.6, speed: 300, persist: "ring", color: [70, 76, 88] });
      addWearShake(5);
      break;
    case "cylinder":
      for (let i = 0; i < 26; i += 1) {
        const left = Math.random() < 0.4;
        const x = left ? g.boreX + 2 : g.rightWallX - 2;
        const y = wearFxRand(g.boreY + 40, g.boreY + g.boreH - 10);
        burstShards(x, y, 1, { size: 2.2, speed: 160, dir: left ? 0 : Math.PI, spread: 0.8, persist: "cylinder", color: [200, 205, 190] });
      }
      burstSparks(pistonCx, pistonY + 20, 20, 400, { inside: true });
      addWearShake(4);
      break;
    case "gasket":
      addWearFlash(G.leftOuter, jointY, 50, 0.8);
      addWearFlash(G.rightOuter, jointY, 50, 0.8);
      burstFlame(G.leftOuter, jointY, Math.PI, 50, 520);
      burstFlame(G.rightOuter, jointY, 0, 50, 520);
      burstSmoke(G.rightOuter + 10, jointY, 12, { speed: 80, dir: 0, color: [80, 80, 86] });
      addWearShake(6);
      break;
    case "plug":
      burstSparks(g.sparkX, g.boreY + 18, 25, 300, { inside: true });
      if (ev.cause && ev.cause.includes("изолятор")) {
        burstShards(g.sparkX, g.boreY + 16, 3, { size: 2.4, speed: 200, dir: Math.PI / 2, spread: 0.5, persist: "plug", color: [240, 240, 236] });
      }
      addWearShake(2);
      break;
    case "smallEnd":
      addWearFlash(wrist.x, wrist.y, 100, 1.3);
      for (let i = 0; i < 16; i += 1) burstShards(wrist.x, wrist.y, 1, { type: "needle", size: 5, speed: 600, persist: "smallEnd", color: [190, 196, 210] });
      burstShards(pistonCx, pistonY + 12, 18, { size: 5, speed: 480, persist: "piston", color: [205, 212, 224] });
      burstSparks(wrist.x, wrist.y, 60, 800, { inside: true });
      burstSmoke(pistonCx, pistonY, 10, { speed: 70, color: [60, 60, 66] });
      addWearShake(15);
      break;
    case "bigEnd":
    case "rod":
      addWearFlash(crankPin.x, crankPin.y, 110, 1.3);
      for (let i = 0; i < (ev.kind === "bigEnd" ? 20 : 8); i += 1) burstShards(crankPin.x, crankPin.y, 1, { type: "needle", size: 4.5, speed: 650, persist: ev.kind, color: [190, 196, 210] });
      burstSparks(crankPin.x, crankPin.y, 70, 900, { inside: true });
      burstSmoke(crank.x, crank.y, 10, { speed: 60, color: [60, 60, 66] });
      addWearShake(16);
      break;
    case "main":
      addWearFlash(crank.x, crank.y, 90, 1.1);
      for (let i = 0; i < 14; i += 1) burstShards(crank.x, crank.y, 1, { type: "ball", size: 3.2, speed: 500, persist: "main", color: [210, 216, 228] });
      burstShards(crank.x, crank.y, 6, { size: 3, speed: 400, persist: "main", color: [150, 120, 70] });
      burstSparks(crank.x, crank.y, 50, 700, { inside: true });
      addWearShake(12);
      break;
    case "seals":
      for (const s of [-1, 1]) {
        burstSmoke(crank.x + s * (crank.r + 12), crank.y, 16, { type: "mist", speed: 160, dir: s > 0 ? 0 : Math.PI, size: 6, life: 1.6, g: 120, color: [150, 120, 60] });
      }
      addWearShake(2);
      break;
    case "reed": {
      const rg = getReedCageGeometry();
      const sx = rg.baseX + rg.length * 0.75;
      const sy = rg.midY - rg.halfH * 0.3;
      burstShards(sx, sy, 3, { size: 2, speed: 120, persist: "reed", color: [233, 212, 143] });
      // Кусок лепестка летит к коленвалу и дальше в перепуск — к цилиндру.
      const tx = crank.x;
      const ty = crank.y - crank.r * 0.3;
      const t = 0.18;
      spawnWearParticle({
        type: "petal", x: sx, y: sy, vx: (tx - sx) / t, vy: (ty - sy) / t - 0.5 * -200 * t,
        rot: 0, vr: 30, size: 7, life: 0.4, g: -200, drag: 0, color: [233, 212, 143]
      });
      addWearShake(3);
      break;
    }
    case "shardHit":
      addWearFlash(pistonCx, pistonY, 60, 0.8);
      burstSparks(pistonCx, pistonY - 2, 45, 700, { inside: true });
      burstShards(pistonCx, pistonY - 2, 6, { size: 2.4, speed: 350, persist: "reed", color: [233, 212, 143] });
      addWearShake(6);
      break;
    case "clutch":
      burstSmoke(crank.x - crank.r * 0.2, crank.y + crank.r * 0.4, 30, { speed: 70, size: 14, life: 3.5, color: [120, 112, 100] });
      addWearShake(2);
      break;
    default:
      break;
  }
}

// ───────────────────────────── непрерывные эффекты ─────────────────────────────

function emitContinuousWearFx(G, dt) {
  const W = engineWear;
  const P = W.parts;
  const rpm = Math.max(0, engine.rpm);
  const running = rpm > 60;
  // Пламя и газ из пробитой прокладки: по массе, прошедшей через стык.
  if (W.gasketJet > 0) {
    const n = Math.min(14, W.gasketJet * 2.5e6);
    const whole = Math.floor(n) + (Math.random() < n - Math.floor(n) ? 1 : 0);
    for (let i = 0; i < whole; i += 1) {
      const right = Math.random() < 0.6;
      const hot = gasModel.burn && gasModel.burn.active;
      if (hot) burstFlame(right ? G.rightOuter : G.leftOuter, G.jointY, right ? 0 : Math.PI, 1, 300);
      else burstSmoke(right ? G.rightOuter : G.leftOuter, G.jointY, 1, { speed: 120, dir: right ? 0 : Math.PI, size: 4, life: 0.8, color: [110, 110, 118] });
    }
  }
  W.gasketJet = 0;
  // Масляный туман из сальников при сильном подсосе/выбросе.
  const sealBad = P.seals.broken ? 1 : Math.max(0, Math.max(P.seals.wear, P.seals.damage) - 0.5) * 2;
  if (running && sealBad > 0 && Math.random() < dt * 25 * sealBad) {
    const s = Math.random() < 0.5 ? -1 : 1;
    burstSmoke(G.crank.x + s * (G.crank.r + 12), G.crank.y + wearFxRand(-4, 4), 1, { type: "mist", speed: 90, dir: s > 0 ? 0 : Math.PI, size: 4, life: 1.2, g: 160, color: [150, 120, 60] });
  }
  W.sealFlow = 0;
  // Лопнувшее кольцо скребёт по зеркалу — искры у кольца.
  if (running && P.ring.broken && Math.random() < dt * 30 * Math.min(1.5, rpm / 6000)) {
    const right = Math.random() < 0.6;
    burstSparks(right ? G.g.rightWallX - 3 : G.g.boreX + 3, G.pistonY + 7, 3, 260, { dir: right ? Math.PI : 0, spread: 1, inside: true });
  }
  // Сгоревшее сцепление на пробуксовке — дым из картера.
  if (REG.isFullDrivetrainActive() && (P.clutch.broken || P.clutch.wear > 0.6) && drivetrain.slipPower > 800 && Math.random() < dt * 8) {
    burstSmoke(G.crank.x - G.crank.r * 0.2, G.crank.y + G.crank.r * 0.5, 1, { speed: 40, size: 10, life: 2.5, color: [120, 112, 100] });
  }
  // Вибрация от разбитых подшипников (видна как дрожь всей сцены).
  const n = Math.min(1.6, rpm / WEAR_REF_RPM);
  const vib = running ? n * (2.2 * P.bigEnd.wear ** 2 + 2 * P.main.wear ** 2 + 1 * P.smallEnd.wear ** 2 + 1.5 * P.piston.wear ** 2) : 0;
  if (vib > 0.15) addWearShake(Math.min(3, vib));
}

// ───────────────────────────── шаг частиц ─────────────────────────────

function stepWearParticles(dt, G) {
  const list = wearFx.particles;
  const c = G ? G.crank : null;
  const P = engineWear.parts;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const p = list[i];
    // Деталь заменили — её обломки убрали из картера.
    if (p.persist && P[p.persist] && !P[p.persist].broken && !(p.persist === "piston" && engineThermal.holed > 0)) {
      list.splice(i, 1);
      continue;
    }
    p.age += dt;
    if (p.age > p.life) {
      list.splice(i, 1);
      continue;
    }
    if (p.settled) continue;
    p.vy += p.g * dt;
    const k = Math.exp(-p.drag * dt);
    p.vx *= k;
    p.vy *= k;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
    if (p.inside && c) {
      // Внутри картера: отскок от стенки (окружность), трение, остановка на дне.
      const dx = p.x - c.x;
      const dy = p.y - c.y;
      const d = Math.hypot(dx, dy);
      const lim = c.r - 3;
      // Выше картера (в цилиндре) — стенки цилиндра.
      if (p.y < c.y - c.r * 0.6 && G.g) {
        if (p.x < G.g.boreX + 2) { p.x = G.g.boreX + 2; p.vx = Math.abs(p.vx) * 0.4; }
        if (p.x > G.g.rightWallX - 2) { p.x = G.g.rightWallX - 2; p.vx = -Math.abs(p.vx) * 0.4; }
        if (p.y < G.g.boreY + 2) { p.y = G.g.boreY + 2; p.vy = Math.abs(p.vy) * 0.4; }
      } else if (d > lim) {
        const nx = dx / d;
        const ny = dy / d;
        p.x = c.x + nx * lim;
        p.y = c.y + ny * lim;
        const vn = p.vx * nx + p.vy * ny;
        if (vn > 0) {
          p.vx -= 1.5 * vn * nx;
          p.vy -= 1.5 * vn * ny;
          p.vx *= 0.7;
          p.vy *= 0.7;
          p.vr *= 0.6;
          if (p.type === "spark") p.life = Math.min(p.life, p.age + 0.1);
        }
        const speed = Math.hypot(p.vx, p.vy);
        if (ny > 0.75 && speed < 40 && p.type !== "spark") {
          p.settled = true;
          if (p.type === "ball" || p.type === "needle") p.vr = 0;
        }
      }
    }
    if (p.type === "petal" && p.age >= p.life - 0.02) {
      // Обломок лепестка долетел до цилиндра.
      list.splice(i, 1);
    }
  }
  for (let i = wearFx.flashes.length - 1; i >= 0; i -= 1) {
    const f = wearFx.flashes[i];
    f.age += dt;
    if (f.age > f.life) wearFx.flashes.splice(i, 1);
  }
}

// ───────────────────────────── отрисовка частиц ─────────────────────────────

function drawWearParticles() {
  const list = wearFx.particles;
  if (!list.length && !wearFx.flashes.length) return;
  ctx.save();
  for (const p of list) {
    switch (p.type) {
      case "shard":
      case "flake": {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.beginPath();
        p.verts.forEach((v, j) => (j ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
        ctx.closePath();
        const col = p.color || [190, 196, 210];
        const sh = 0.75 + 0.35 * p.shade;
        ctx.fillStyle = `rgb(${Math.min(255, col[0] * sh) | 0}, ${Math.min(255, col[1] * sh) | 0}, ${Math.min(255, col[2] * sh) | 0})`;
        ctx.fill();
        ctx.strokeStyle = "rgba(20, 24, 32, 0.6)";
        ctx.lineWidth = 0.6;
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "needle": {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.strokeStyle = "rgb(200, 206, 220)";
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-p.size, 0);
        ctx.lineTo(p.size, 0);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "ball": {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        const grad = ctx.createRadialGradient(p.x - p.size * 0.4, p.y - p.size * 0.4, 0.3, p.x, p.y, p.size);
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(1, "#7f8899");
        ctx.fillStyle = grad;
        ctx.fill();
        break;
      }
      case "petal": {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = "rgb(233, 212, 143)";
        ctx.fillRect(-p.size, -1.2, p.size * 2, 2.4);
        ctx.restore();
        break;
      }
      default:
        break;
    }
  }
  // Дым и масляный туман.
  for (const p of list) {
    if (p.type !== "smoke" && p.type !== "mist") continue;
    const u = p.age / p.life;
    const r = p.size * (1 + 2.2 * u);
    const col = p.color || [90, 90, 96];
    const a = (p.type === "mist" ? 0.45 : 0.5) * (1 - u) * Math.min(1, p.age * 8);
    ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Светящееся: искры, пламя, вспышки — аддитивно.
  ctx.globalCompositeOperation = "lighter";
  for (const p of list) {
    const u = p.age / p.life;
    if (p.type === "spark") {
      const a = 1 - u;
      ctx.strokeStyle = `rgba(255, ${(200 + 55 * a) | 0}, ${(120 * a) | 0}, ${a.toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.012, p.y - p.vy * 0.012);
      ctx.stroke();
    } else if (p.type === "flame") {
      const r = p.size * (1 + 1.5 * u);
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      grad.addColorStop(0, `rgba(255, 240, 180, ${(0.9 * (1 - u)).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(255, 140, 40, ${(0.6 * (1 - u)).toFixed(3)})`);
      grad.addColorStop(1, "rgba(200, 40, 0, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  for (const f of wearFx.flashes) {
    const u = f.age / f.life;
    const r = f.r * (0.5 + 0.8 * u);
    const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
    grad.addColorStop(0, `rgba(255, 250, 220, ${(0.95 * (1 - u)).toFixed(3)})`);
    grad.addColorStop(0.35, `rgba(255, 170, 70, ${(0.6 * (1 - u)).toFixed(3)})`);
    grad.addColorStop(1, "rgba(255, 80, 0, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ───────────────────────────── вид изношенных деталей ─────────────────────────────

/** Трещины, прогар, наволакивание алюминия, лопнувшее кольцо. Из drawEngine после поршня. */
function drawWearPistonOverlay(pl, pr, py, pb) {
  if (typeof engineWear === "undefined") return;
  const P = engineWear.parts;
  const th = engineThermal;
  const w = pr - pl;
  const cx = (pl + pr) * 0.5;
  ctx.save();
  // Задиры на юбке: наволакивание алюминия — блестящие вертикальные полосы со стороны выпуска.
  if (P.piston.scuff > 0.05) {
    const n = Math.round(2 + P.piston.scuff * 8);
    ctx.strokeStyle = `rgba(150, 120, 100, ${Math.min(0.85, 0.25 + P.piston.scuff)})`;
    ctx.lineWidth = 1.2;
    for (let i = 0; i < n; i += 1) {
      const x = pr - 3 - ((i * 5) % 11) * 0.7;
      const y0 = py + 12 + ((i * 7) % 9);
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, Math.min(pb - 4, y0 + (pb - py) * (0.3 + 0.5 * (((i * 13) % 7) / 7))));
      ctx.stroke();
    }
  }
  // Трещины днища и юбки (детонация, разбитая юбка).
  const crack = P.piston.broken ? 1 : P.piston.damage;
  if (crack > 0.12) {
    const n = Math.round(1 + crack * 6);
    ctx.strokeStyle = `rgba(20, 22, 30, ${Math.min(0.95, 0.35 + crack * 0.6)})`;
    ctx.lineWidth = 1;
    for (let i = 0; i < n; i += 1) {
      let x = pl + w * (0.15 + 0.7 * (((i * 37) % 13) / 13));
      let y = i % 2 ? py + 1 : pb - 3;
      const dir = i % 2 ? 1 : -1;
      const len = (pb - py) * (0.25 + 0.55 * crack);
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < 4; s += 1) {
        x += (((i * 17 + s * 29) % 9) - 4) * 0.9;
        y += (dir * len) / 4;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  // Прогар днища.
  if (th.holed > 0.15) {
    const hw = w * (0.08 + 0.18 * Math.min(1, th.holed));
    const hh = 3 + 6 * Math.min(1, th.holed);
    ctx.fillStyle = "rgba(10, 8, 10, 0.92)";
    ctx.beginPath();
    ctx.ellipse(cx + w * 0.12, py + hh * 0.5, hw, hh, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 140, 50, ${0.4 + 0.4 * Math.min(1, th.holed)})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  // Расколотый поршень: выбит кусок днища со стороны выпуска.
  if (P.piston.broken && P.piston.lock) {
    ctx.fillStyle = "rgba(14, 18, 26, 0.96)";
    ctx.beginPath();
    ctx.moveTo(cx + w * 0.05, py - 1);
    ctx.lineTo(pr + 1, py - 1);
    ctx.lineTo(pr + 1, py + (pb - py) * 0.55);
    ctx.lineTo(pr - w * 0.12, py + (pb - py) * 0.42);
    ctx.lineTo(cx + w * 0.22, py + (pb - py) * 0.28);
    ctx.lineTo(cx + w * 0.12, py + (pb - py) * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(230, 236, 245, 0.7)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // Лопнувшее кольцо: со стороны выпуска сечения нет (обломки ушли), торчит обломок.
  if (P.ring.broken) {
    const ringY = py + 7;
    ctx.fillStyle = "rgba(14, 18, 26, 0.95)";
    ctx.fillRect(pr - 7, ringY - 2, 9, 4);
    ctx.save();
    ctx.translate(pr - 2, ringY);
    ctx.rotate(0.5);
    ctx.fillStyle = "rgb(80, 86, 98)";
    ctx.fillRect(-3, -1.5, 5, 3);
    ctx.restore();
  } else if (P.ring.wear > 0.4) {
    // Истёртое кольцо: тоньше сечение (видно щель у стенки).
    const ringY = py + 7;
    ctx.fillStyle = `rgba(14, 18, 26, ${Math.min(0.8, (P.ring.wear - 0.4) * 1.5)})`;
    ctx.fillRect(pl - 1, ringY - 1.5, 2, 3);
    ctx.fillRect(pr - 1, ringY - 1.5, 2, 3);
  }
  // Разрушенная верхняя головка: палец перекошен, иглы видны.
  if (P.smallEnd.broken) {
    const wp = getWristPinPos(py);
    ctx.strokeStyle = "rgba(255, 90, 70, 0.8)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(wp.x, wp.y, 9, 0.3, Math.PI * 1.6);
    ctx.stroke();
  }
  ctx.restore();
}

/** Цилиндр, стык головки, свеча, подтёки масла. Из drawEngine после стенок. */
function drawWearEngineOverlay(sparkX, sparkTipY) {
  if (typeof engineWear === "undefined") return;
  const g = typeof coolingWindState !== "undefined" ? coolingWindState.geom : null;
  if (!g) return;
  const P = engineWear.parts;
  const t = performance.now() / 1000;
  ctx.save();
  // Никасил: при износе и после отслоения — пятна голого алюминия на зеркале.
  const plate = P.cylinder.broken ? 1 : Math.max(0, P.cylinder.wear - 0.5) * 2;
  if (plate > 0.02 || P.cylinder.damage > 0.1) {
    const k = Math.max(plate, P.cylinder.damage);
    const n = Math.round(3 + k * 14);
    for (let i = 0; i < n; i += 1) {
      const left = i % 3 === 0;
      const y = g.boreY + 40 + ((i * 47) % Math.max(10, g.boreH - 50));
      const h = 3 + ((i * 13) % 7) * k;
      ctx.fillStyle = `rgba(170, 160, 130, ${0.4 + 0.5 * k})`;
      ctx.fillRect(left ? g.boreX - 1 : g.rightWallX - 2, y, 3, h);
    }
  }
  // Задиры цилиндра — глубокие борозды.
  if (P.cylinder.scuff > 0.5) {
    ctx.strokeStyle = `rgba(255, 110, 60, ${Math.min(0.9, (P.cylinder.scuff - 0.5) * 1.6)})`;
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i += 1) {
      const x = g.rightWallX - 2 - i * 1.5;
      ctx.beginPath();
      ctx.moveTo(x, g.boreY + 44 + i * 9);
      ctx.lineTo(x, g.boreY + g.boreH - 14 - i * 6);
      ctx.stroke();
    }
  }
  // Прокладка головки: прогоревший стык светится, пробитый — пульсирует.
  const jointY = getCylinderSectionGeom().jointY;
  const gk = P.gasket.broken ? 1 : Math.max(0, Math.max(P.gasket.wear, P.gasket.damage) - 0.4) / 0.6;
  if (gk > 0.02) {
    const pulse = P.gasket.broken && engine.rpm > 60 ? 0.6 + 0.4 * Math.sin(t * 40) : 1;
    ctx.strokeStyle = `rgba(255, ${(150 - 80 * gk) | 0}, 40, ${(0.25 + 0.6 * gk) * pulse})`;
    ctx.lineWidth = 1.5 + gk * 1.5;
    ctx.beginPath();
    ctx.moveTo(g.boreX - 24, jointY);
    ctx.lineTo(g.boreX, jointY);
    ctx.moveTo(g.rightWallX, jointY);
    ctx.lineTo(g.rightWallX + 24, jointY);
    ctx.stroke();
  }
  // Свеча: нагар (чёрный налёт) и обгоревшие электроды.
  const plug = P.plug;
  if (plug.damage > 0.08 || plug.broken) {
    const k = plug.broken && plug.damage < 0.5 ? 0.3 : plug.damage;
    ctx.fillStyle = `rgba(16, 14, 12, ${Math.min(0.95, 0.3 + k * 0.7)})`;
    ctx.beginPath();
    ctx.ellipse(sparkX, sparkTipY - 3, 3 + 3 * k, 2 + 3 * k, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (plug.wear > 0.3) {
    ctx.fillStyle = `rgba(255, 120, 60, ${Math.min(0.8, plug.wear)})`;
    ctx.fillRect(sparkX - 1.5, sparkTipY - 1, 3, 1.5);
  }
  if (plug.broken && plug.cause && plug.cause.includes("изолятор")) {
    ctx.strokeStyle = "rgba(20, 20, 26, 0.9)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sparkX - 2, sparkTipY - 16);
    ctx.lineTo(sparkX + 1, sparkTipY - 11);
    ctx.lineTo(sparkX - 1, sparkTipY - 6);
    ctx.stroke();
  }
  // Сальники: подтёки масла под картером.
  const seal = P.seals.broken ? 1 : Math.max(0, Math.max(P.seals.wear, P.seals.damage) - 0.3) / 0.7;
  if (seal > 0.02) {
    const c = { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy, r: engineGeom.crankcaseRx };
    ctx.fillStyle = `rgba(60, 44, 14, ${0.35 + 0.5 * seal})`;
    for (const s of [-1, 1]) {
      const x = c.x + s * (c.r + 10);
      ctx.beginPath();
      ctx.ellipse(x, c.y + 6, 3 + seal * 3, 6 + seal * 10, 0, 0, Math.PI * 2);
      ctx.fill();
      const drip = ((t * 0.6 + (s > 0 ? 0.5 : 0)) % 1);
      ctx.beginPath();
      ctx.arc(x, c.y + 16 + seal * 10 + drip * 30, 1.8 + seal, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** Лепесток: какая доля длины осталась (отломанный кончик). side −1 — верхний лепесток. */
function getWearReedPetalFraction(side) {
  if (typeof engineWear === "undefined") return 1;
  const s = engineWear.parts.reed;
  if (s.broken) return side < 0 ? 0.55 : 0.94;
  const chip = Math.max(s.wear, s.damage);
  return chip > 0.6 ? 1 - 0.08 * (chip - 0.6) / 0.4 : 1;
}

// ───────────────────────────── вход: кадр эффектов ─────────────────────────────

function updateAndDrawWearEffects() {
  if (typeof engineWear === "undefined") return;
  const now = performance.now();
  const dtReal = Math.min(0.05, Math.max(0, (now - (wearFx.lastNow || now)) / 1000));
  wearFx.lastNow = now;
  // В замедлении обломки летят медленнее, но не замирают (как дым выхлопа).
  const ts = getTimeScale();
  const dt = dtReal * Math.min(1, Math.sqrt(Math.max(0.0001, ts)));
  const G = getWearFxGeom();
  if (G) {
    while (engineWear.events.length) {
      const ev = engineWear.events.shift();
      spawnWearFailureFx(ev, G);
      if (ev.title) showWearBanner(ev.title, ev.cause);
    }
    emitContinuousWearFx(G, dt);
  }
  stepWearParticles(dt, G);
  drawWearParticles();
}

/** Тряска сцены: вызывается в начале drawScene, возвращает смещение (px). */
function getWearShakeOffset() {
  const now = performance.now();
  const dt = Math.min(0.05, Math.max(0, (now - (wearFx.lastShakeNow || now)) / 1000));
  wearFx.lastShakeNow = now;
  const a = wearFx.shake;
  wearFx.shake *= Math.exp(-dt * 6);
  if (wearFx.shake < 0.05) wearFx.shake = 0;
  if (a <= 0) return { x: 0, y: 0 };
  return { x: wearFxRand(-a, a), y: wearFxRand(-a, a) };
}

// ───────────────────────────── баннер поломки ─────────────────────────────

function showWearBanner(title, cause) {
  let el = document.getElementById("wearBanner");
  if (!el) {
    el = document.createElement("div");
    el.id = "wearBanner";
    el.className = "wear-banner";
    el.innerHTML = '<div class="wear-banner-title"></div><div class="wear-banner-cause"></div><button type="button" class="wear-banner-btn">🛠 Ремонт</button>';
    el.querySelector(".wear-banner-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      if (typeof setSettingsMenuOpen === "function") setSettingsMenuOpen(true);
      if (typeof selectSettingsTab === "function") selectSettingsTab("repair");
      el.classList.remove("show");
    });
    el.addEventListener("click", () => el.classList.remove("show"));
    document.body.appendChild(el);
  }
  el.querySelector(".wear-banner-title").textContent = `💥 ${title}`;
  el.querySelector(".wear-banner-cause").textContent = cause ? `Причина: ${cause}` : "";
  el.classList.remove("show");
  void el.offsetWidth; // перезапуск анимации
  el.classList.add("show");
  clearTimeout(wearFx.bannerTimer);
  wearFx.bannerTimer = setTimeout(() => el.classList.remove("show"), 7000);
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.wearEffects = { wearFx, updateAndDrawWearEffects, showWearBanner };

export { WEAR_FX_MAX, addWearFlash, addWearShake, burstFlame, burstShards, burstSmoke, burstSparks, drawWearEngineOverlay, drawWearParticles, drawWearPistonOverlay, emitContinuousWearFx, getWearFxGeom, getWearReedPetalFraction, getWearShakeOffset, makeShardVerts, showWearBanner, spawnWearFailureFx, spawnWearParticle, stepWearParticles, updateAndDrawWearEffects, wearFx, wearFxRand };
