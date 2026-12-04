import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx } from "../core.js";
import { getHotMetalColor, kToC, lerpRgb, rgbCss } from "../../engine-core/two-stroke/thermal.js";
import { describeWearNotes, getWearLockLabel } from "../../engine-core/two-stroke/wear.js";
import { engine } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { getThrottle } from "../../engine-core/two-stroke/controls.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.drawScuffAndSeizure = drawScuffAndSeizure;
REG.updateThermalReadout = updateThermalReadout;
REG.describeThermalCondition = describeThermalCondition;
REG.describeEngineCondition = describeEngineCondition;

/**
 * Отрисовка нагрева: толстые металлические стенки вокруг газовых полостей и рёбра охлаждения
 * окрашиваются по температурам тепловой модели (thermal.js); поршень — по днищу и юбке,
 * кольцо — по своей температуре; задиры — риски на зеркале цилиндра.
 */

const THERMAL_WALL_WIDTH = 16;

function getTubeTopY(tube) {
  if (!tube) return Infinity;
  let top = Infinity;
  for (let i = 1; i < tube.left.length; i += 2) top = Math.min(top, tube.left[i]);
  for (let i = 1; i < tube.right.length; i += 2) top = Math.min(top, tube.right[i]);
  return top;
}

function strokeZone(clip, strokePath, color, width) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x0, clip.y0, clip.x1 - clip.x0, clip.y1 - clip.y0);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  strokePath();
  ctx.stroke();
  ctx.restore();
}

function drawFin(x0, y, x1, T, thickness = 4) {
  const { rgb } = getHotMetalColor(T);
  ctx.fillStyle = rgbCss([rgb[0] * 0.82, rgb[1] * 0.82, rgb[2] * 0.82]);
  ctx.fillRect(Math.min(x0, x1), y - thickness * 0.5, Math.abs(x1 - x0), thickness);
}

function drawFinGlow(x0, y, x1, T, thickness = 4) {
  const { rgb, glow } = getHotMetalColor(T);
  if (glow <= 0.01) return;
  ctx.fillStyle = rgbCss(rgb, 0.35 * glow);
  ctx.fillRect(Math.min(x0, x1) - 3, y - thickness * 0.5 - 3, Math.abs(x1 - x0) + 6, thickness + 6);
}

function getThermalWallZones(g) {
  const T = REG.engineThermal.T;
  const W = canvas.width;
  const H = canvas.height;
  const headBottomY = Number.isFinite(g.jointY) ? g.jointY : g.boreY + 34;
  const portX = g.rightWallX + 4;
  const exhaustGrad = ctx.createLinearGradient(portX, 0, g.rightSpurOuterX, 0);
  exhaustGrad.addColorStop(0, rgbCss(getHotMetalColor(T.barrel * 0.6 + T.pipe * 0.4).rgb));
  exhaustGrad.addColorStop(1, rgbCss(getHotMetalColor(T.pipe).rgb));
  return [
    { clip: { x0: -W, y0: -H, x1: portX, y1: headBottomY }, T: T.head },
    { clip: { x0: -W, y0: headBottomY, x1: portX, y1: g.cylinderSkirtBottomY }, T: T.barrel },
    { clip: { x0: -W, y0: g.cylinderSkirtBottomY, x1: 2 * W, y1: 2 * H }, T: T.crank },
    { clip: { x0: portX, y0: -H, x1: 2 * W, y1: g.cylinderSkirtBottomY }, T: T.pipe, color: exhaustGrad }
  ];
}

/**
 * Рёбра охлаждения и ореол накала. Вызывается ДО заливки газовых полостей:
 * ореол виден только снаружи стенок.
 */
function drawThermalBody(g) {
  coolingWindState.geom = g;
  // Литой корпус с рёбрами, фланцами и крепежом (engine-body-render.js).
  const fins = REG.buildCastingFins(g);
  REG.drawEngineCasting(g, fins);
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return;

  const zones = getThermalWallZones(g);
  const prevOp = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = "lighter";
  for (const z of zones) {
    const { rgb, glow } = getHotMetalColor(z.T);
    if (glow <= 0.01) continue;
    strokeZone(z.clip, g.strokePath, rgbCss(rgb, 0.25 * glow), REG.CASTING.wall * 2 + 12);
  }
  for (const fin of fins) REG.drawCastingFinGlow(fin);
  ctx.globalCompositeOperation = prevOp;
}

// ───────────────────────────── обдув ─────────────────────────────

const coolingWindState = { geom: null };

/**
 * Встречный поток воздуха справа на рёбра цилиндра и головки (скорость мотоцикла).
 * Рисуется под корпусом двигателя: штрихи «уходят» в рёбра и прячутся за патрубком.
 * Геометрия берётся из прошлого кадра (drawThermalBody сохраняет её).
 */
function drawCoolingWind() {
  const g = coolingWindState.geom;
  if (!g) return;
  const kmh = Math.max(0, REG.engineThermal.airSpeed || 0) * 3.6;
  if (kmh < 0.5) return;
  const strength = Math.min(1, kmh / 70);
  const speedPx = 60 + kmh * 7;              // px/с, только визуально
  const dashLen = 14 + kmh * 0.45;
  const runLen = 190;                        // длина «разгона» потока перед рёбрами
  const finTipX = g.rightWallX + 34;
  const lanes = [];
  for (let k = 0; k < 4; k += 2) lanes.push({ y: g.boreY - 13 - k * 9 - 4.5, endX: g.rightWallX + 4 });
  let i = 0;
  for (let y = g.boreY + 8; y < g.cylinderSkirtBottomY - 10; y += 10, i += 1) {
    if (i % 2) continue;
    if (y >= (g.rightSpurOutTopY ?? g.rightSpurTopY) - 14 && y <= (g.rightSpurOutBottomY ?? g.rightSpurBottomY) + 9) continue;
    lanes.push({ y: y + 5, endX: g.rightWallX + 4 });  // между рёбрами
  }
  const t = performance.now() / 1000;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = 1.6;
  lanes.forEach((lane, li) => {
    const startX = Math.max(finTipX, lane.endX) + runLen;
    const span = startX - lane.endX;
    const perLane = 2 + Math.round(strength * 2);
    for (let n = 0; n < perLane; n += 1) {
      // Псевдослучайный сдвиг фазы, чтобы штрихи не шли строем.
      const seed = Math.sin(li * 12.9898 + n * 78.233) * 43758.5453;
      const jitter = seed - Math.floor(seed);
      const pos = ((t * speedPx * (0.85 + 0.3 * jitter) + (n / perLane + jitter * 0.3) * span) % span + span) % span;
      const head = startX - pos;
      const tail = Math.min(startX, head + dashLen);
      const u = pos / span;                  // 0 — справа, 1 — у рёбер
      const fade = Math.min(1, u / 0.25) * Math.min(1, (1 - u) / 0.15 + 0.35);
      const alpha = (0.12 + 0.33 * strength) * fade;
      if (alpha <= 0.01) continue;
      const wobble = Math.sin(t * 3 + li + n * 2) * 1.2;
      ctx.strokeStyle = `rgba(185, 220, 255, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(tail, lane.y + wobble);
      ctx.lineTo(head, lane.y + wobble * 0.5);
      ctx.stroke();
    }
  });
  ctx.restore();
}

/** Стенки полостей по зонам (вместо серой обводки корпуса). Вызывается ПОСЛЕ заливки газа. */
function drawThermalWalls(g, width) {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) {
    ctx.strokeStyle = "#7a8a9a";
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    g.strokePath();
    ctx.stroke();
    return;
  }
  for (const z of getThermalWallZones(g)) {
    strokeZone(z.clip, g.strokePath, z.color || rgbCss(getHotMetalColor(z.T).rgb), width);
  }
}

/** Цвет поршня: базовый светлый силумин, нагрев уводит его в бурый, выше ~500 °C — накал. */
function getPistonMetalColor(T) {
  const base = [215, 221, 233];
  const s = clamp01((T - 340) / 420);
  let rgb = lerpRgb(base, [196, 112, 88], s * s * (3 - 2 * s));
  const hot = getHotMetalColor(T);
  if (hot.glow > 0) rgb = lerpRgb(rgb, hot.rgb, clamp01((T - 760) / 120));
  return rgb;
}

function getPistonFillStyle(pistonY, pistonBottom) {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return "#d7dde9";
  const T = REG.engineThermal.T;
  const grad = ctx.createLinearGradient(0, pistonY, 0, pistonBottom);
  grad.addColorStop(0, rgbCss(getPistonMetalColor(T.crown)));
  grad.addColorStop(0.35, rgbCss(getPistonMetalColor(0.5 * (T.crown + T.skirt))));
  grad.addColorStop(1, rgbCss(getPistonMetalColor(T.skirt)));
  return grad;
}

/** Кольцо в канавке: в разрезе видно его сечения у стенок и канавку через поршень. */
function drawPistonRing(pistonLeft, pistonRight, pistonY) {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return;
  const th = REG.engineThermal;
  const ringY = pistonY + 7;
  const ringH = 3;
  // Канавка.
  ctx.fillStyle = "rgba(40, 48, 62, 0.55)";
  ctx.fillRect(pistonLeft + 5, ringY - ringH * 0.5, pistonRight - pistonLeft - 10, ringH);
  // Сечения кольца у стенок; цвет — температура кольца.
  const { rgb, glow } = getHotMetalColor(th.T.ring);
  const ringRgb = lerpRgb([70, 78, 92], rgb, clamp01((th.T.ring - 320) / 300));
  ctx.fillStyle = rgbCss(ringRgb);
  ctx.fillRect(pistonLeft - 1, ringY - ringH * 0.5, 7, ringH);
  ctx.fillRect(pistonRight - 6, ringY - ringH * 0.5, 7, ringH);
  if (glow > 0.01) {
    ctx.fillStyle = rgbCss(rgb, 0.4 * glow);
    ctx.fillRect(pistonLeft - 3, ringY - ringH, 11, ringH * 2);
    ctx.fillRect(pistonRight - 8, ringY - ringH, 11, ringH * 2);
  }
  // Замок сомкнулся — кольцо распирает: красная метка.
  if (th.ringGapM <= 0.01e-3) {
    ctx.fillStyle = "rgba(255, 70, 50, 0.9)";
    ctx.fillRect(pistonLeft - 1, ringY - ringH, 7, ringH * 2);
    ctx.fillRect(pistonRight - 6, ringY - ringH, 7, ringH * 2);
  }
}

/** Задиры — вертикальные риски на зеркале цилиндра; заклинивание — надпись. */
function drawScuffAndSeizure(g) {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return;
  const th = REG.engineThermal;
  const level = Math.max(th.scuff, th.scuffLevel * 0.6);
  if (level > 0.02) {
    const y0 = g.boreY + 40;
    const y1 = g.boreY + g.boreH - 6;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(255, 150, 90, ${Math.min(0.8, 0.15 + level * 0.7)})`;
    // Задир начинается со стороны выпуска (справа): там горячее всего поршень и масляная плёнка.
    // На впускной стороне риски появляются, только когда задир уже серьёзный.
    const n = Math.round(3 + level * 9);
    const nIntake = Math.round(Math.max(0, level - 0.35) * 9);
    for (let i = 0; i < n; i += 1) {
      const off = 1.5 + ((i * 7) % 5);
      const len = (y1 - y0) * (0.4 + 0.6 * (((i * 37) % 11) / 11));
      const ys = y0 + ((i * 53) % 17);
      ctx.beginPath();
      ctx.moveTo(g.rightWallX - off, ys + 6);
      ctx.lineTo(g.rightWallX - off, Math.min(y1, ys + 6 + len));
      if (i < nIntake) {
        ctx.moveTo(g.boreX + off, ys);
        ctx.lineTo(g.boreX + off, Math.min(y1, ys + len * 0.7));
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  if (th.knockLevel > 0.05) {
    ctx.fillStyle = `rgba(255, 250, 210, ${Math.min(0.5, th.knockLevel * 0.6)})`;
    ctx.fillRect(g.boreX + 4, g.boreY + 2, g.boreW - 8, 10);
  }
  const wearLock = typeof getWearLockLabel === "function" ? getWearLockLabel() : "";
  if (th.seized || th.rodBroken || th.holed > 0.3 || wearLock) {
    const cx = g.boreX + g.boreW * 0.5;
    const cy = g.boreY - 70;
    const label = th.rodBroken ? "ОБРЫВ ШАТУНА" : wearLock || (th.seized ? "ЗАКЛИНИЛ" : "ПРОГАР ПОРШНЯ");
    ctx.font = "bold 18px Inter, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(20, 8, 8, 0.8)";
    const w = ctx.measureText(label).width + 20;
    ctx.fillRect(cx - w / 2, cy - 14, w, 28);
    ctx.fillStyle = "#ff6b5a";
    ctx.fillText(label, cx, cy);
    ctx.textAlign = "start";
    ctx.textBaseline = "alphabetic";
  }
}

// ───────────────────────────── панель температур ─────────────────────────────

function formatThermalRow(name, T, maxC) {
  const c = kToC(T);
  const { rgb } = getHotMetalColor(T);
  const pct = Math.max(2, Math.min(100, (c / maxC) * 100));
  const bar = `<span class="t-bar"><i style="width:${pct.toFixed(0)}%;background:${rgbCss(lerpRgb([90, 150, 220], rgb, clamp01(c / 250)))}"></i></span>`;
  return `<span class="t-name">${name}</span><span>${c.toFixed(0)} °C${bar}</span>`;
}

function updateThermalReadout() {
  const el = document.getElementById("thermalReadout");
  if (!el || typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return;
  const th = REG.engineThermal;
  const T = th.T;
  const cMm = th.clearanceM * 1e3;
  const gMm = th.ringGapM * 1e3;
  const clrClass = cMm < 0.006 ? "thermal-danger" : cMm < 0.015 ? "thermal-warn" : "";
  const filmClass = th.filmWeak > 0.6 ? "thermal-danger" : th.filmWeak > 0.05 ? "thermal-warn" : "";
  const gapClass = gMm < 0.02 ? "thermal-danger" : gMm < 0.06 ? "thermal-warn" : "";
  const rows = [
    formatThermalRow("Головка", T.head, 300),
    formatThermalRow("Цилиндр", T.barrel, 300),
    formatThermalRow("Днище поршня", T.crown, 450),
    formatThermalRow("Юбка поршня", T.skirt, 350),
    formatThermalRow("Верх юбки у выпуска", th.upperSkirtK + th.exhaustSideK, 350),
    formatThermalRow("Кольцо", T.ring, 350),
    formatThermalRow("Картер", T.crank, 200),
    formatThermalRow("Выпускная труба", T.pipe, 700),
    `<span class="t-name">Рабочий зазор</span><span class="${clrClass}">${cMm.toFixed(3)} мм</span>`,
    `<span class="t-name">Масляная плёнка</span><span class="${filmClass}">${kToC(th.filmK).toFixed(0)} °C${th.filmWeak > 0.02 ? ` (рвётся ${Math.round(th.filmWeak * 100)}%)` : ""}</span>`,
    `<span class="t-name">Замок кольца</span><span class="${gapClass}">${gMm.toFixed(2)} мм</span>`,
    `<span class="t-name">Масло (с бензином)</span><span class="${th.oilSupply < 0.75 ? "thermal-warn" : ""}">${Math.round(th.oilSupply * 100)}%</span>`,
    `<span class="t-name">Тепло в стенки</span><span>${(th.lastWallHeatW / 1000).toFixed(1)} кВт</span>`
  ];
  el.innerHTML = rows.join("");
}

/**
 * Компрессометр: пик давления в цилиндре (избыточное) на последнем обороте прокрутки
 * без вспышки. Как и настоящий, показывает меньше при вялом кике.
 */
function formatCompressionRow() {
  const g = typeof REG.gasModel !== "undefined" && REG.gasModel.compression ? REG.gasModel.compression.gaugePa : null;
  if (g === null || g === undefined) return `<span class="t-name">Компрессия (прокрутка)</span><span>—</span>`;
  const bar = g / 1e5;
  const cls = bar < 2.5 ? "thermal-danger" : bar < 4 ? "thermal-warn" : "";
  return `<span class="t-name">Компрессия (прокрутка)</span><span class="${cls}">${bar.toFixed(1)} бар</span>`;
}

/** Температурное состояние для блока статистики: прогрев/перегрев и всё, что от него зависит. */
function describeThermalCondition() {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return "-";
  const th = REG.engineThermal;
  const T = th.T;
  const notes = [];
  const coldest = 0.5 * (T.head + T.barrel);
  if (coldest < 310) notes.push("холодный");
  else if (coldest < 370) notes.push("прогревается");
  else if (T.head > 520 || T.barrel > 520 || T.crown > 640) notes.push("перегрев");
  else notes.push("рабочая температура");
  if (!th.seized && !(th.scuffLevel > 0.05) && th.filmWeak > 0.3) notes.push("перегрев масляной плёнки");
  if (th.preIgnition) notes.push("калильное зажигание");
  if (th.filmLostFrac > 0.12 && engine.rpm > 200) notes.push("топливо оседает на холодных стенках");
  if (typeof REG.gasModel !== "undefined" && REG.gasModel.liquid && REG.gasModel.liquid.atSpark > 0.2 && engine.rpm > 50 && engine.rpm < 2500) {
    notes.push("бензин не успевает испариться");
  }
  return notes.join(", ");
}

/** Состояние двигателя для блока статистики: механика, износ, горение. */
function describeEngineCondition() {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return "-";
  const th = REG.engineThermal;
  const notes = [];
  const removed = typeof REG.getRemovedPartNames === "function" ? REG.getRemovedPartNames() : [];
  if (removed.length) notes.push(`разобран (снято: ${removed.join(", ")})`);
  if (th.rodBroken) notes.push("ОБРЫВ ШАТУНА — нужна переборка");
  else if (th.seized) notes.push("ЗАКЛИНИЛ — дайте остыть");
  if (!th.rodBroken && th.rodLoad > 1) notes.push("перекрут!");
  if (!th.rodBroken && th.rodWear > 0.02) notes.push(`износ шатуна ${Math.round(th.rodWear * 100)}%`);
  if (th.holed > 0.3) notes.push("прогар поршня — нужна переборка");
  if (!th.seized && th.scuffLevel > 0.05) {
    notes.push(th.filmWeak > 0.5 && th.clearanceM > 0.01e-3 ? "задир: масляная плёнка сгорела!" : "задир: зазор выбран!");
  }
  if (th.knockLevel > 0.1) notes.push("детонация");
  if (typeof REG.gasModel !== "undefined" && REG.gasModel.combustionStats && engine.rpm > 300) {
    const cs = REG.gasModel.combustionStats;
    if (cs.backfireRate > 0.04) notes.push("чихает в карбюратор (обратные вспышки)");
    if (cs.quenchRate > 0.08) notes.push("пламя гаснет — заряд недогорает");
    if (cs.lateBurn > 0.12) notes.push("поздняя искра: догорает в выпуске");
    // На холостом 2Т всегда «четырёхтактит»: пропуск через цикл — норма.
    const misLimit = getThrottle() > 0.08 ? 0.12 : 0.88;
    if (cs.misRate > misLimit) notes.push(getThrottle() > 0.08 ? "троит (пропуски)" : "пропуски на холостом");
  }
  if (th.scuff > 0.02 && !th.seized) notes.push(`задиры ${Math.round(th.scuff * 100)}%`);
  if (typeof REG.gasModel !== "undefined" && REG.gasModel.compression && REG.gasModel.compression.gaugePa !== null && REG.gasModel.compression.gaugePa < 2.5e5 && engine.rpm > 50 && engine.rpm < 900) {
    notes.push("нет компрессии");
  }
  if (th.oilSupply < 0.7 && engine.rpm > 200) notes.push("мало масла (бедная смесь)");
  if (typeof describeWearNotes === "function") notes.push(...describeWearNotes());
  return notes.length ? notes.join(", ") : "исправен";
}

export { THERMAL_WALL_WIDTH, coolingWindState, describeEngineCondition, describeThermalCondition, drawCoolingWind, drawFin, drawFinGlow, drawPistonRing, drawScuffAndSeizure, drawThermalBody, drawThermalWalls, formatCompressionRow, formatThermalRow, getPistonFillStyle, getPistonMetalColor, getThermalWallZones, getTubeTopY, strokeZone, updateThermalReadout };
