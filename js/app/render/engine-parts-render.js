import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { drawSideTransferPorts } from "./section-render.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { getHotMetalColor, lerpRgb, rgbCss } from "../../engine-core/two-stroke/thermal.js";
import { drawThermalBody, drawThermalWalls, getPistonFillStyle } from "./thermal-render.js";
import { getCastingFrame, getLeftCavityX } from "./engine-body-render.js";
import { getWristPinPos } from "./crank-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.drawEngineBodyStack = drawEngineBodyStack;
REG.drawEngineBodyLayer = drawEngineBodyLayer;
REG.drawSparkPlugPart = drawSparkPlugPart;
REG.drawSparkPlugHole = drawSparkPlugHole;
REG.drawPistonPart = drawPistonPart;

/**
 * Детали двигателя по отдельности (для разборки — engine-assembly.js):
 *
 *  • корпус = три отливки, разрезанные по стыкам: головка (выше прокладки головки), цилиндр
 *    (между прокладкой головки и прокладкой основания) и картер (ниже основания и вся полость
 *    коленвала). Каждая рисуется тем же кодом литья/полостей, но со своей областью отсечения;
 *  • окна выпуска на дальней стенке зеркала (главное ±45° и два дополнительных);
 *  • свеча (вылет 19 мм, шестигранник 16 мм);
 *  • поршень в разрезе: выпуклое днище, полый, стенки юбки по сторонам выпуска и впуска срезаны
 *    плоскостью рисунка, за ними — внутренняя стенка с бобышкой пальца; одно кольцо (как у YZ125);
 *  • шпильки, которые остаются торчать, когда снята головка или цилиндр.
 *
 * Координаты — разрез двигателя до наклона (как у всего drawEngine).
 */

const PISTON_MM = {
  wall: 3.4,         // толщина юбки
  crown: 5.2,        // толщина днища
  ringFromTop: 3.4,  // верх канавки кольца от кромки днища
  ringH: 1.2,        // высота кольца
  ringDepth: 2.4,    // радиальная толщина кольца
  bossR: 12          // бобышка пальца (палец Ø15)
};

// ───────────────────────────── корпус по отливкам ─────────────────────────────

/** Литьё + газовые полости (без поршня и КШМ). */
function drawEngineBodyStack(g) {
  // Рёбра охлаждения, литьё и свечение накала — под газовыми полостями (thermal-render.js).
  drawThermalBody(g);
  ctx.fillStyle = "#5a636f";
  ctx.beginPath();
  g.fillPath();
  ctx.fill();
  const bodyStroke = engineGeom.bodyStroke ?? 2;
  if (bodyStroke > 0) drawThermalWalls(g, bodyStroke);
  // Окна на дальней стенке зеркала (за плоскостью разреза): их закрывает поршень.
  drawExhaustPortWindows(g);
  drawSideTransferPorts(g.cylinderSkirtBottomY);
}

/** Линии стыков отливок: под прокладкой головки и по основанию цилиндра. */
function getCastingSplitLines(g) {
  return { head: g.jointY + 1.4, base: g.cylinderSkirtBottomY + 1 };
}

/** Наружный радиус литья картера коленвала. */
function getCrankcaseOuterR() {
  return engineGeom.crankcaseRx + 6 + REG.CASTING.wall;
}

/** Отсечь область отливки id ∈ {head, cylinder, caseHalf} (нужен ctx.save() снаружи). */
function clipToCastingPart(id, g) {
  const BIG = 1e5;
  const split = getCastingSplitLines(g);
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const R = getCrankcaseOuterR();
  ctx.beginPath();
  if (id === "head") {
    ctx.rect(-BIG, -BIG, 2 * BIG, split.head + BIG);
    ctx.clip();
    return;
  }
  if (id === "cylinder") {
    ctx.rect(-BIG, split.head, 2 * BIG, split.base - split.head);
    ctx.clip();
    // Без полости коленвала: верх картера под основанием цилиндра — это картер.
    ctx.beginPath();
    ctx.rect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    ctx.arc(cx, cy, R, 0, Math.PI * 2, true);
    ctx.clip("evenodd");
    return;
  }
  // Картер: ниже основания цилиндра и вся окружность картера коленвала.
  ctx.rect(-BIG, split.base, 2 * BIG, 2 * BIG);
  ctx.moveTo(cx + R, cy);
  ctx.arc(cx, cy, R, 0, Math.PI * 2, false);
  ctx.clip("nonzero");
}

/**
 * Одна отливка корпуса. inPlace — на своём месте в двигателе: тогда при снятой головке
 * из цилиндра торчат шпильки головки, при снятом цилиндре — шпильки цилиндра из картера.
 */
function drawEngineBodyLayer(id, g, inPlace) {
  ctx.save();
  clipToCastingPart(id, g);
  drawEngineBodyStack(g);
  ctx.restore();
  if (!inPlace || typeof REG.isAssemblyPartInPlace !== "function") return;
  const f = getCastingFrame(g);
  if (id === "cylinder" && !REG.isAssemblyPartInPlace("head")) {
    // Деку цилиндра видно сверху: шпильки головки и чистая плоскость стыка.
    for (const x of [g.boreX - f.w * 0.5, g.rightWallX + f.w * 0.5]) drawStud(x, g.jointY, 26);
  }
  if (id === "caseHalf" && !REG.isAssemblyPartInPlace("cylinder")) {
    const baseL = getLeftCavityX(g, f.baseY - 4) - f.w - 9;
    const baseR = g.rightWallX + f.w + 9;
    for (const x of [baseL + 6, baseR - 6]) drawStud(x, f.baseY, 34);
  }
}

/** Шпилька, торчащая из привалочной плоскости вверх (y0 — плоскость). */
function drawStud(x, y0, len) {
  const w = 4.2;
  const grad = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
  grad.addColorStop(0, "#56627a");
  grad.addColorStop(0.45, "#c9d3e2");
  grad.addColorStop(1, "#5a667c");
  ctx.fillStyle = grad;
  ctx.fillRect(x - w / 2, y0 - len, w, len);
  // Резьба на конце.
  ctx.fillStyle = "rgba(20, 26, 36, 0.45)";
  for (let y = y0 - len + 1.5; y < y0 - len + 12; y += 2) ctx.fillRect(x - w / 2, y, w, 0.7);
  ctx.strokeStyle = "rgba(14, 19, 28, 0.7)";
  ctx.lineWidth = 0.6;
  ctx.strokeRect(x - w / 2, y0 - len, w, len);
}

// ───────────────────────────── окна выпуска ─────────────────────────────

/**
 * Окна выпуска на дальней половине зеркала. Главное окно — вырез ±α по окружности: в проекции
 * его край начинается внутри цилиндра (winX0), дальше за окном видна дальняя стенка канала до
 * фланца. Дополнительные окна — за перемычками, их каналы (пунктир) сливаются с главным.
 */
function drawExhaustPortWindows(g) {
  const sec = g.sec || REG.getCylinderSectionGeom();
  const ex = sec.exhaust;
  const x0 = ex.winX0;
  const x1 = sec.rightWallX;
  const top = ex.top;
  const bot = ex.bottom;
  const rcy = Math.min(ex.cornerPx, 0.45 * (bot - top));
  const rcx = Math.max(1, rcy * Math.sin(ex.alpha));
  ctx.save();
  // Дальняя стенка канала: от кромки окна на зеркале до фланца — в тени.
  ctx.beginPath();
  ctx.moveTo(x0 + rcx, top);
  ctx.lineTo(x1, top);
  ctx.lineTo(ex.kneeX, ex.outTop);
  ctx.lineTo(ex.outerX, ex.outTop);
  ctx.lineTo(ex.outerX, ex.outBottom);
  ctx.lineTo(ex.kneeX, ex.outBottom);
  ctx.lineTo(x1, bot);
  ctx.lineTo(x0 + rcx, bot);
  ctx.quadraticCurveTo(x0, bot, x0, bot - rcy);
  ctx.lineTo(x0, top + rcy);
  ctx.quadraticCurveTo(x0, top, x0 + rcx, top);
  ctx.closePath();
  const shade = ctx.createLinearGradient(x0, 0, ex.outerX, 0);
  shade.addColorStop(0, "rgba(6, 9, 14, 0.62)");
  shade.addColorStop(Math.max(0.05, Math.min(0.6, (x1 - x0) / Math.max(1, ex.outerX - x0))), "rgba(6, 9, 14, 0.34)");
  shade.addColorStop(1, "rgba(6, 9, 14, 0.14)");
  ctx.fillStyle = shade;
  ctx.fill();
  // Кромка окна на зеркале: скруглённые углы по краю дуги, верх — кромка открытия выпуска.
  ctx.beginPath();
  ctx.moveTo(x1, top);
  ctx.lineTo(x0 + rcx, top);
  ctx.quadraticCurveTo(x0, top, x0, top + rcy);
  ctx.lineTo(x0, bot - rcy);
  ctx.quadraticCurveTo(x0, bot, x0 + rcx, bot);
  ctx.lineTo(x1, bot);
  ctx.strokeStyle = "rgba(150, 172, 200, 0.62)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x0 + rcx, top - 0.6);
  ctx.lineTo(x1, top - 0.6);
  ctx.strokeStyle = "rgba(225, 234, 246, 0.45)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Дополнительные окна и их каналы за стенкой.
  const a = ex.aux;
  if (a && a.halfW > 0.8) {
    const ax0 = a.x - a.halfW;
    const ax1 = a.x + a.halfW;
    const r = Math.min(a.cornerPx, 0.45 * (ax1 - ax0), 0.4 * (a.bottom - a.top));
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(170, 196, 226, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ax1, a.top + 1);
    ctx.quadraticCurveTo(x0 + 0.4 * (x1 - x0), top - 4, x1 + 10, top + 2);
    ctx.moveTo(ax1, a.bottom - 1);
    ctx.quadraticCurveTo(x0 + 0.4 * (x1 - x0), bot - 2, x1 + 10, bot - 4);
    ctx.stroke();
    ctx.setLineDash([]);
    const grad = ctx.createLinearGradient(0, a.top, 0, a.bottom);
    grad.addColorStop(0, "#22272f");
    grad.addColorStop(1, "#323a45");
    ctx.fillStyle = grad;
    ctx.beginPath();
    REG.roundRectPath(ax0, a.top, ax1 - ax0, a.bottom - a.top, r);
    ctx.fill();
    ctx.strokeStyle = "rgba(150, 172, 200, 0.55)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  ctx.restore();
}

// ───────────────────────────── свеча ─────────────────────────────

/** Свеча в головке: электрод у вершины чаши, резьба на вылет 19 мм, шестигранник над головкой. */
function drawSparkPlugPart(g) {
  const mm = getSectionMmPerPx();
  const x = g.sparkX;
  const tipY = g.apexY;
  const seatY = getCastingFrame(g).headTopY;
  const px = (v) => v / mm;
  const threadHalf = px(7);
  const hexHalf = px(REG.CASTING.plugHexMm * 0.5);
  const hexH = px(8.5);
  const insTop = seatY - hexH - px(22);
  ctx.save();
  // Колодец под свечу в головке (виден в разрезе над чашей).
  ctx.fillStyle = "#1c222c";
  ctx.fillRect(x - threadHalf - 1, seatY, 2 * threadHalf + 2, tipY - seatY);
  // Резьбовая часть корпуса.
  const tg = ctx.createLinearGradient(x - threadHalf, 0, x + threadHalf, 0);
  tg.addColorStop(0, "#6e7b90");
  tg.addColorStop(0.5, "#c3ccda");
  tg.addColorStop(1, "#6a778c");
  ctx.fillStyle = tg;
  ctx.fillRect(x - threadHalf, seatY + 1, 2 * threadHalf, tipY - seatY - 3);
  ctx.fillStyle = "rgba(30, 38, 50, 0.45)";
  for (let y = seatY + 3; y < tipY - 3; y += px(1.25)) ctx.fillRect(x - threadHalf, y, 2 * threadHalf, 0.7);
  // Уплотнительная шайба.
  ctx.fillStyle = "#b9a37a";
  ctx.fillRect(x - threadHalf - 2, seatY - 1.6, 2 * threadHalf + 4, 2);
  // Шестигранник.
  const hg = ctx.createLinearGradient(x - hexHalf, 0, x + hexHalf, 0);
  hg.addColorStop(0, "#5e6b80");
  hg.addColorStop(0.3, "#d0d9e6");
  hg.addColorStop(0.5, "#98a6ba");
  hg.addColorStop(0.72, "#d8e0eb");
  hg.addColorStop(1, "#5b677b");
  ctx.fillStyle = hg;
  ctx.fillRect(x - hexHalf, seatY - 1.6 - hexH, 2 * hexHalf, hexH);
  ctx.strokeStyle = "rgba(20, 26, 36, 0.8)";
  ctx.lineWidth = 0.8;
  ctx.strokeRect(x - hexHalf, seatY - 1.6 - hexH, 2 * hexHalf, hexH);
  // Изолятор с рёбрами и контакт.
  const insHalf = px(5);
  ctx.fillStyle = "#eef2f7";
  ctx.beginPath();
  ctx.moveTo(x - insHalf, seatY - 1.6 - hexH);
  ctx.lineTo(x - insHalf * 0.7, insTop);
  ctx.lineTo(x + insHalf * 0.7, insTop);
  ctx.lineTo(x + insHalf, seatY - 1.6 - hexH);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(140, 150, 170, 0.5)";
  for (let k = 1; k <= 4; k += 1) ctx.fillRect(x - insHalf * 0.85, insTop + k * px(4), insHalf * 1.7, 0.9);
  ctx.fillStyle = "#cfd6e3";
  ctx.fillRect(x - px(2.2), insTop - px(5), px(4.4), px(5));
  // Юбка изолятора и электроды в камере.
  ctx.fillStyle = "#f2f5fa";
  ctx.fillRect(x - 2, tipY - 6, 4, 5);
  ctx.fillStyle = "#ffd88a";
  ctx.fillRect(x - 1, tipY - 2, 2, 4);
  ctx.strokeStyle = "#c9ced8";
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x + threadHalf - 2, tipY - 2);
  ctx.lineTo(x + threadHalf - 2, tipY + 3);
  ctx.lineTo(x + 1, tipY + 3);
  ctx.stroke();
  ctx.restore();
}

/** Пустое резьбовое отверстие под свечу в головке (свеча выкручена). */
function drawSparkPlugHole(g) {
  const mm = getSectionMmPerPx();
  const x = g.sparkX;
  const seatY = getCastingFrame(g).headTopY;
  const half = 7 / mm;
  ctx.save();
  ctx.fillStyle = "#0e1218";
  ctx.fillRect(x - half, seatY - 1, 2 * half, g.apexY - seatY + 2);
  ctx.fillStyle = "rgba(150, 165, 188, 0.35)";
  for (let y = seatY + 2; y < g.apexY - 1; y += 1.25 / mm) {
    ctx.fillRect(x - half, y, 2, 0.8);
    ctx.fillRect(x + half - 2, y, 2, 0.8);
  }
  // Фаска под уплотнительную шайбу.
  ctx.fillStyle = "rgba(190, 200, 215, 0.55)";
  ctx.fillRect(x - half - 2, seatY - 1.5, 2 * half + 4, 1.5);
  ctx.restore();
}

// ───────────────────────────── поршень ─────────────────────────────

function getPistonPartGeom(pistonY) {
  const sec = REG.getCylinderSectionGeom();
  const mm = sec.mmPx;
  const inset = Math.max(6, Math.min(42, engineGeom.pistonInset ?? 18));
  const left = engineGeom.cylinderX + inset;
  const right = engineGeom.cylinderX + engineGeom.cylinderW - inset;
  const width = Math.max(6, right - left);
  const bottom = pistonY + engineGeom.pistonHeight;
  return {
    left, right, width, bottom,
    cx: 0.5 * (left + right),
    wall: PISTON_MM.wall / mm,
    crown: PISTON_MM.crown / mm,
    ringY: pistonY + PISTON_MM.ringFromTop / mm,
    ringH: Math.max(1.6, PISTON_MM.ringH / mm),
    ringDepth: PISTON_MM.ringDepth / mm,
    bossR: PISTON_MM.bossR / mm,
    concavity: Math.max(0, Math.min(engineGeom.pistonHeight * 0.42, width * 0.28, 22)),
    dome: sec.crownHeightPx
  };
}

/** Сечение поршня (днище + две стенки юбки) как один контур. */
function tracePistonCut(P, pistonY) {
  const n = 14;
  ctx.moveTo(P.left, P.bottom);
  ctx.lineTo(P.left, pistonY);
  for (let i = 1; i <= n; i += 1) {
    const x = P.left + (P.width * i) / n;
    ctx.lineTo(x, REG.getPistonCrownTopY(x, pistonY));
  }
  ctx.lineTo(P.right, P.bottom);
  ctx.lineTo(P.right - P.wall, P.bottom);
  for (let i = n; i >= 0; i -= 1) {
    const x = P.left + P.wall + ((P.width - 2 * P.wall) * i) / n;
    ctx.lineTo(x, REG.getPistonCrownTopY(x, pistonY) + P.crown);
  }
  ctx.lineTo(P.left + P.wall, P.bottom);
  ctx.closePath();
}

function drawPistonPart(pistonY) {
  const P = getPistonPartGeom(pistonY);
  const fill = getPistonFillStyle(pistonY - P.dome, P.bottom);
  const wrist = typeof getWristPinPos === "function" ? getWristPinPos(pistonY) : { x: P.cx, y: pistonY + (engineGeom.pistonPinH ?? 56) };
  ctx.save();

  // 1) Внутренняя стенка юбки за плоскостью разреза. Со стороны пальца юбка короче (вырезы под
  //    щёки коленвала) — нижняя кромка вогнутая.
  const iL = P.left + P.wall;
  const iR = P.right - P.wall;
  ctx.beginPath();
  ctx.moveTo(iL, REG.getPistonCrownTopY(iL, pistonY) + P.crown);
  for (let i = 1; i <= 12; i += 1) {
    const x = iL + ((iR - iL) * i) / 12;
    ctx.lineTo(x, REG.getPistonCrownTopY(x, pistonY) + P.crown);
  }
  ctx.lineTo(iR, P.bottom - 2);
  ctx.quadraticCurveTo(P.cx, P.bottom - 2 - 2 * P.concavity, iL, P.bottom - 2);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  const inner = ctx.createLinearGradient(iL, 0, iR, 0);
  inner.addColorStop(0, "rgba(8, 12, 20, 0.62)");
  inner.addColorStop(0.5, "rgba(8, 12, 20, 0.42)");
  inner.addColorStop(1, "rgba(8, 12, 20, 0.66)");
  ctx.fillStyle = inner;
  ctx.fill();

  // 2) Бобышка пальца на внутренней стенке.
  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, P.bossR, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = "rgba(8, 12, 20, 0.3)";
  ctx.fill();
  ctx.strokeStyle = "rgba(170, 186, 210, 0.55)";
  ctx.lineWidth = 1;
  ctx.stroke();
  // Перемычка бобышки к днищу (ребро жёсткости).
  ctx.fillStyle = "rgba(8, 12, 20, 0.18)";
  const ribTop = REG.getPistonCrownTopY(wrist.x, pistonY) + P.crown;
  ctx.fillRect(wrist.x - P.bossR * 0.55, ribTop, P.bossR * 1.1, Math.max(0, wrist.y - P.bossR - ribTop));

  // 3) Сечение: днище и стенки юбки, со штриховкой разреза.
  ctx.beginPath();
  tracePistonCut(P, pistonY);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = "rgba(40, 52, 70, 0.16)";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  const span = P.width + P.bottom - pistonY + 20;
  for (let d = -span; d < span; d += 5) {
    ctx.moveTo(P.left + d, pistonY - P.dome - 2);
    ctx.lineTo(P.left + d + span, pistonY - P.dome - 2 + span);
  }
  ctx.stroke();
  ctx.restore();

  // 4) Кольцо в канавке (одно, как у YZ125) — сечения у стенок.
  drawPistonRingSections(P);

  // 5) Обводка.
  ctx.beginPath();
  tracePistonCut(P, pistonY);
  ctx.strokeStyle = "#9aa9c0";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Износ и поломки поршня и кольца (wear-effects.js).
  REG.drawWearPistonOverlay(P.left, P.right, pistonY, P.bottom);
}

/** Канавки и сечения кольца в обеих стенках; цвет — температура кольца (thermal.js). */
function drawPistonRingSections(P) {
  const y0 = P.ringY;
  const h = P.ringH;
  const th = typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized ? REG.engineThermal : null;
  let rgb = [70, 78, 92];
  let glow = 0;
  if (th) {
    const hot = getHotMetalColor(th.T.ring);
    rgb = lerpRgb([70, 78, 92], hot.rgb, clamp01((th.T.ring - 320) / 300));
    glow = hot.glow;
  }
  for (const [x, dir] of [[P.left, 1], [P.right, -1]]) {
    const gx = dir > 0 ? x : x - P.ringDepth - 0.6;
    // Канавка (чуть глубже кольца).
    ctx.fillStyle = "#1d2430";
    ctx.fillRect(gx, y0 - 0.3, P.ringDepth + 0.6, h + 0.6);
    // Кольцо выступает до зеркала.
    ctx.fillStyle = rgbCss(rgb);
    ctx.fillRect(dir > 0 ? x - 0.8 : x - P.ringDepth, y0, P.ringDepth + 0.8, h);
    if (glow > 0.01) {
      ctx.fillStyle = rgbCss(rgb, 0.4 * glow);
      ctx.fillRect(gx - 2, y0 - 2, P.ringDepth + 4, h + 4);
    }
    if (th && th.ringGapM <= 0.01e-3) {
      // Замок сомкнулся — кольцо распирает: красная метка.
      ctx.fillStyle = "rgba(255, 70, 50, 0.9)";
      ctx.fillRect(gx - 1, y0 - 1, P.ringDepth + 2, h + 2);
    }
  }
}

export { PISTON_MM, clipToCastingPart, drawEngineBodyLayer, drawEngineBodyStack, drawExhaustPortWindows, drawPistonPart, drawPistonRingSections, drawSparkPlugHole, drawSparkPlugPart, drawStud, getCastingSplitLines, getCrankcaseOuterR, getPistonPartGeom, tracePistonCut };
