import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx, getKickStarterPivotPosition } from "../core.js";
import { getReedCageGeometry } from "../geometry/section-geometry.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { getHotMetalColor, rgbCss } from "../../engine-core/two-stroke/thermal.js";
import { getThermalWallZones } from "./thermal-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getTransferWindowBounds } from "../../engine-core/two-stroke/engine-geometry.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "CASTING", { get: () => CASTING, configurable: true, enumerable: true });
REG.buildCastingFins = buildCastingFins;
REG.drawCastingFinGlow = drawCastingFinGlow;
REG.roundRectPath = roundRectPath;
REG.drawEngineCasting = drawEngineCasting;

/**
 * Внешний корпус двигателя (литьё): толстые стенки вокруг газовых полостей, отдельная
 * головка с прокладкой, рёбра охлаждения трапециевидного сечения со скруглёнными кромками,
 * фланцы цилиндра и выпуска со шпильками и гайками, картер с болтами по разъёму и
 * приливами крепления к раме, фланец лепесткового клапана.
 *
 * Всё рисуется ДО заливки газовых полостей (полости перекрывают внутреннюю половину стенок),
 * поэтому геометрия потока и физика не меняются. Цвет металла — по зонам тепловой модели.
 */

const CASTING = {
  wall: 13,          // толщина стенки литья, px (≈6 мм)
  finPitch: 10,
  finRoot: 5.2,      // толщина ребра у основания
  finTip: 2.6,       // у кромки
  headFinPitch: 9,
  headTop: 18,       // запас: верх головки над потолком камеры, если нет геометрии разреза
  gasketBelowBore: 34,
  plugReachMm: 19,   // вылет резьбы свечи (NGK BR9EG): толщина головки над чашей
  plugHexMm: 16      // шестигранник свечи под ключ 16 мм
};

function castingColor(T, k = 1) {
  const rgb = typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized ? getHotMetalColor(T).rgb : [122, 138, 154];
  return rgbCss([rgb[0] * k, rgb[1] * k, rgb[2] * k]);
}

function getCastTemps() {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) {
    const a = 293;
    return { head: a, barrel: a, crank: a, pipe: a };
  }
  return REG.engineThermal.T;
}

/** Самая левая точка полостей (стенка цилиндра или перепускной канал) на высоте y. */
function getLeftCavityX(g, y) {
  let x = g.boreX;
  const tube = g.tube;
  if (!tube) return x;
  for (const side of [tube.left, tube.right]) {
    for (let i = 0; i + 3 < side.length; i += 2) {
      const y0 = side[i + 1];
      const y1 = side[i + 3];
      if ((y - y0) * (y - y1) > 0) continue;
      const t = Math.abs(y1 - y0) < 1e-6 ? 0 : (y - y0) / (y1 - y0);
      x = Math.min(x, side[i] + (side[i + 2] - side[i]) * t);
    }
  }
  return x;
}

function getCastingFrame(g) {
  const w = CASTING.wall;
  // Верх головки — площадка свечи: над вершиной чаши на вылет резьбы. Стык с цилиндром —
  // кромка вытеснителя у зеркала (cylinder-section.js).
  const mmPx = typeof getSectionMmPerPx === "function" ? getSectionMmPerPx() : 0.4467;
  const headTopY = Number.isFinite(g.apexY) ? g.apexY - CASTING.plugReachMm / mmPx : g.boreY - CASTING.headTop;
  const gasketY = Number.isFinite(g.jointY) ? g.jointY : g.boreY + CASTING.gasketBelowBore;
  const headL = g.boreX - w - 5;
  const headR = g.rightWallX + w + 5;
  const baseY = g.cylinderSkirtBottomY;
  return { w, headTopY, gasketY, headL, headR, baseY };
}

// ───────────────────────────── рёбра ─────────────────────────────

/** Список рёбер: { xr — корень, xt — кромка, y, T, root, tip }. */
function buildCastingFins(g) {
  const T = getCastTemps();
  const f = getCastingFrame(g);
  const fins = [];
  // Рёбра головки по бокам: длиннее, головка горячее.
  for (let y = f.headTopY + 4; y < f.gasketY - 3; y += CASTING.headFinPitch) {
    fins.push({ xr: f.headL + 2, xt: f.headL - 40, y, T: T.head, root: CASTING.finRoot, tip: CASTING.finTip });
    fins.push({ xr: f.headR - 2, xt: f.headR + 40, y, T: T.head, root: CASTING.finRoot, tip: CASTING.finTip });
  }
  // Верхние рёбра головки, ступенькой, с колодцем под свечу и карманами под гайки.
  const nutXs = [g.boreX - f.w * 0.5, g.rightWallX + f.w * 0.5];
  for (let k = 0; k < 3; k += 1) {
    const y = f.headTopY - 6 - k * 8;
    const x0 = f.headL + 6 + k * 6;
    const x1 = f.headR - 6 - k * 6;
    const plugCut = 0.5 * CASTING.plugHexMm / (typeof getSectionMmPerPx === "function" ? getSectionMmPerPx() : 0.4467) + 5;
    const cuts = [[g.sparkX - plugCut, g.sparkX + plugCut], ...nutXs.map((x) => [x - 10, x + 10])].sort((a, b) => a[0] - b[0]);
    let cur = x0;
    for (const [c0, c1] of cuts) {
      if (c0 > cur + 4) fins.push({ top: true, x0: cur, x1: Math.min(c0, x1), y, T: T.head });
      cur = Math.max(cur, c1);
    }
    if (x1 > cur + 4) fins.push({ top: true, x0: cur, x1, y, T: T.head });
  }
  // Цилиндр: рёбра в обе стороны, сверху длиннее (там горячее), в обход выпуска и фланца.
  const y0 = f.gasketY + 7;
  const y1 = f.baseY - 20;
  for (let y = y0; y <= y1; y += CASTING.finPitch) {
    const t = (y - y0) / Math.max(1, y1 - y0);
    const len = 40 - 9 * t;
    const Tb = T.barrel;
    const xl = getLeftCavityX(g, y) - f.w + 2;
    fins.push({ xr: xl, xt: xl - len, y, T: Tb, root: CASTING.finRoot, tip: CASTING.finTip });
    // Рёбра не заходят на канал выпуска: он расширяется вверх и вниз на длине ребра.
    const kneeT = Math.min(1, (len + f.w) / Math.max(1, (g.rightSpurKneeX ?? g.rightSpurOuterX) - g.rightWallX));
    const finFloorY = g.rightSpurBottomY + ((g.rightSpurOutBottomY ?? g.rightSpurBottomY) - g.rightSpurBottomY) * kneeT;
    const finCeilY = g.rightSpurTopY - (g.rightSpurTopY - (g.rightSpurOutTopY ?? g.rightSpurTopY)) * kneeT;
    const nearPort = y > finCeilY - f.w - 9 && y < finFloorY + f.w + 9;
    if (!nearPort) {
      const xr = g.rightWallX + f.w - 2;
      fins.push({ xr, xt: xr + len, y, T: Tb, root: CASTING.finRoot, tip: CASTING.finTip });
    }
  }
  return fins;
}

function traceFin(fin) {
  if (fin.top) {
    const h = 2.6;
    const r = h;
    ctx.moveTo(fin.x0 + r, fin.y - h);
    ctx.lineTo(fin.x1 - r, fin.y - h);
    ctx.quadraticCurveTo(fin.x1, fin.y - h, fin.x1, fin.y);
    ctx.quadraticCurveTo(fin.x1, fin.y + h, fin.x1 - r, fin.y + h);
    ctx.lineTo(fin.x0 + r, fin.y + h);
    ctx.quadraticCurveTo(fin.x0, fin.y + h, fin.x0, fin.y);
    ctx.quadraticCurveTo(fin.x0, fin.y - h, fin.x0 + r, fin.y - h);
    return;
  }
  const s = Math.sign(fin.xt - fin.xr) || 1;
  const rt = fin.tip * 0.5;
  const rr = fin.root * 0.5;
  ctx.moveTo(fin.xr, fin.y - rr - 1.5);
  // Галтель у корня, далее сужение к кромке и скругление.
  ctx.quadraticCurveTo(fin.xr + s * 2, fin.y - rr, fin.xr + s * 5, fin.y - rr);
  ctx.lineTo(fin.xt - s * rt, fin.y - rt);
  ctx.quadraticCurveTo(fin.xt, fin.y - rt, fin.xt, fin.y);
  ctx.quadraticCurveTo(fin.xt, fin.y + rt, fin.xt - s * rt, fin.y + rt);
  ctx.lineTo(fin.xr + s * 5, fin.y + rr);
  ctx.quadraticCurveTo(fin.xr + s * 2, fin.y + rr, fin.xr, fin.y + rr + 1.5);
  ctx.closePath();
}

function drawCastingFin(fin) {
  ctx.beginPath();
  traceFin(fin);
  ctx.fillStyle = castingColor(fin.T, 0.86);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.55)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Блик на верхней грани, тень на нижней — литьё освещено сверху.
  const x0 = fin.top ? fin.x0 + 2 : Math.min(fin.xr, fin.xt) + 2;
  const x1 = fin.top ? fin.x1 - 2 : Math.max(fin.xr, fin.xt) - 2;
  const half = fin.top ? 2.6 : fin.tip * 0.5;
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fillRect(x0, fin.y - half - 0.4, x1 - x0, 1);
  ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
  ctx.fillRect(x0, fin.y + half - 0.6, x1 - x0, 1);
}

function drawCastingFinGlow(fin) {
  if (typeof REG.engineThermal === "undefined" || !REG.engineThermal.initialized) return;
  const { rgb, glow } = getHotMetalColor(fin.T);
  if (glow <= 0.01) return;
  ctx.beginPath();
  traceFin(fin);
  ctx.strokeStyle = rgbCss(rgb, 0.35 * glow);
  ctx.lineWidth = 6;
  ctx.stroke();
}

// ───────────────────────────── крепёж ─────────────────────────────

/** Гайка сбоку: шестигранник виден как прямоугольник с двумя гранями и фасками. */
function drawNutSide(cx, yTop, w, h, vertical = true) {
  ctx.save();
  ctx.translate(cx, yTop);
  if (!vertical) ctx.rotate(-Math.PI / 2);
  // Шпилька над гайкой.
  ctx.fillStyle = "#9aa6b8";
  ctx.fillRect(-w * 0.22, -3, w * 0.44, 3.5);
  const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  g.addColorStop(0, "#5e6b80");
  g.addColorStop(0.3, "#c7d1e0");
  g.addColorStop(0.5, "#9ba8bb");
  g.addColorStop(0.72, "#d4dce8");
  g.addColorStop(1, "#5b677b");
  ctx.beginPath();
  ctx.moveTo(-w / 2 + 1.2, 0);
  ctx.lineTo(w / 2 - 1.2, 0);
  ctx.lineTo(w / 2, 1.2);
  ctx.lineTo(w / 2, h);
  ctx.lineTo(-w / 2, h);
  ctx.lineTo(-w / 2, 1.2);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(20, 26, 36, 0.8)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Шайба.
  ctx.fillStyle = "#8793a6";
  ctx.fillRect(-w / 2 - 1.5, h, w + 3, 1.8);
  ctx.restore();
}

/** Болт с шестигранной головкой, вид с торца. */
function drawBoltHead(x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath();
  const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.4, 0.5, x, y, r);
  g.addColorStop(0, "#dfe6f0");
  g.addColorStop(1, "#6f7c90");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(18, 24, 34, 0.85)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Шлиц под шестигранник (как у болтов картера).
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const px = x + Math.cos(a) * r * 0.42;
    const py = y + Math.sin(a) * r * 0.42;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = "#2a3242";
  ctx.fill();
}

// ───────────────────────────── литьё ─────────────────────────────

function roundRectPath(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
}

/** Приливы крепления двигателя к раме: бобышка с отверстием и резиновой втулкой. */
function getCrankcaseLugs(caseOuterR) {
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const lugs = [];
  for (const ang of [Math.PI * 0.5 + 0.28, Math.PI * 0.5 - 0.62]) {
    const d = caseOuterR + 13;
    lugs.push({ ang, x: cx + Math.cos(ang) * d, y: cy + Math.sin(ang) * d, r: 15 });
  }
  return lugs;
}

function getCrankcaseBolts(g, caseOuterR, lugs) {
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const r = caseOuterR - 4;
  const bolts = [];
  const unifiedCase = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const kick = !unifiedCase && typeof getKickStarterPivotPosition === "function" ? getKickStarterPivotPosition() : null;
  for (let i = 0; i < 14; i += 1) {
    const ang = -Math.PI * 0.35 + (i / 13) * Math.PI * 1.85;
    const x = cx + Math.cos(ang) * r;
    const y = cy + Math.sin(ang) * r;
    // Не ставим болты в горловину цилиндра, на впуск, на приливы и под кикстартер.
    if (y < g.cylinderSkirtBottomY + 10) continue;
    if (x < cx && y > engineGeom.intakeTop - 18 && y < engineGeom.intakeBottom + 30) continue;
    if (lugs.some((l) => Math.hypot(l.x - x, l.y - y) < l.r + 12)) continue;
    if (kick && Math.hypot(kick.x - x, kick.y - y) < 22) continue;
    if (bolts.some((b) => Math.hypot(b.x - x, b.y - y) < 26)) continue;
    bolts.push({ x, y });
  }
  return bolts;
}

/**
 * Литой корпус под газовыми полостями. g — геометрия из drawEngine (thermalGeom).
 * fins — список из buildCastingFins (рисуются первыми: корни прячутся под стенкой).
 */
function drawEngineCasting(g, fins) {
  const T = getCastTemps();
  const f = getCastingFrame(g);
  const W = canvas.width;
  const H = canvas.height;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const caseOuterR = engineGeom.crankcaseRx + 6 + f.w;

  for (const fin of fins) drawCastingFin(fin);

  // Приливы крепления — под стенкой картера. В полной модели крепления стоят на общей
  // отливке с коробкой (transmission-render.js).
  const unified = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const lugs = unified ? [] : getCrankcaseLugs(caseOuterR);
  for (const l of lugs) {
    const a0 = l.ang - 0.3;
    const a1 = l.ang + 0.3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a0) * (caseOuterR - 6), cy + Math.sin(a0) * (caseOuterR - 6));
    ctx.lineTo(l.x + Math.cos(l.ang - Math.PI / 2) * l.r, l.y + Math.sin(l.ang - Math.PI / 2) * l.r);
    ctx.arc(l.x, l.y, l.r, l.ang - Math.PI / 2, l.ang + Math.PI / 2);
    ctx.lineTo(cx + Math.cos(a1) * (caseOuterR - 6), cy + Math.sin(a1) * (caseOuterR - 6));
    ctx.closePath();
    ctx.fillStyle = castingColor(T.crank, 0.8);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.7)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // Головка — отдельная отливка поверх верха цилиндра.
  ctx.beginPath();
  roundRectPath(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY, 7);
  ctx.fillStyle = "rgba(14, 19, 28, 0.9)";
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
  ctx.stroke();
  ctx.fillStyle = castingColor(T.head, 0.8);
  ctx.fill();

  // Стенки цилиндра, перепускного канала, картера и патрубков: контур + металл по зонам.
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
  ctx.lineWidth = f.w * 2 + 2.5;
  ctx.beginPath();
  g.strokePath();
  ctx.stroke();
  // Полная модель: картер коленвала и коробка — одна отливка, наружной кромки между ними нет.
  if (unified && typeof REG.drawUnifiedCaseSeam === "function") REG.drawUnifiedCaseSeam();
  const zones = typeof getThermalWallZones === "function" && typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized
    ? getThermalWallZones(g)
    : [{ clip: { x0: -W, y0: -H, x1: 2 * W, y1: 2 * H }, T: 293 }];
  for (const z of zones) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(z.clip.x0, z.clip.y0, z.clip.x1 - z.clip.x0, z.clip.y1 - z.clip.y0);
    ctx.clip();
    ctx.strokeStyle = z.color && z.T === T.pipe ? z.color : castingColor(z.T, 0.8);
    ctx.lineWidth = f.w * 2;
    ctx.beginPath();
    g.strokePath();
    ctx.stroke();
    ctx.restore();
  }
  // Объём литья: свет сверху-слева.
  const shade = ctx.createLinearGradient(f.headL, f.headTopY, cx + caseOuterR, cy + caseOuterR);
  shade.addColorStop(0, "rgba(255, 255, 255, 0.10)");
  shade.addColorStop(0.55, "rgba(0, 0, 0, 0)");
  shade.addColorStop(1, "rgba(0, 0, 0, 0.22)");
  ctx.strokeStyle = shade;
  ctx.lineWidth = f.w * 2;
  ctx.beginPath();
  g.strokePath();
  ctx.stroke();
  ctx.restore();

  // Головку повторно — поверх верхней части стенки цилиндра, чтобы читалась отдельной деталью.
  ctx.save();
  ctx.beginPath();
  roundRectPath(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY, 7);
  ctx.clip();
  ctx.fillStyle = castingColor(T.head, 0.8);
  ctx.fillRect(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY);
  const hs = ctx.createLinearGradient(0, f.headTopY, 0, f.gasketY);
  hs.addColorStop(0, "rgba(255, 255, 255, 0.12)");
  hs.addColorStop(1, "rgba(0, 0, 0, 0.12)");
  ctx.fillStyle = hs;
  ctx.fillRect(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY);
  ctx.restore();
  ctx.beginPath();
  roundRectPath(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY, 7);
  ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // Прокладка головки.
  ctx.fillStyle = "#2c3340";
  ctx.fillRect(f.headL - 1, f.gasketY - 1, f.headR - f.headL + 2, 2.4);
  ctx.fillStyle = "rgba(190, 160, 110, 0.55)";
  ctx.fillRect(f.headL, f.gasketY - 0.4, f.headR - f.headL, 0.9);
  // Площадка под свечу.
  const padHalf = 0.5 * CASTING.plugHexMm / (typeof getSectionMmPerPx === "function" ? getSectionMmPerPx() : 0.4467) + 3;
  ctx.beginPath();
  roundRectPath(g.sparkX - padHalf, f.headTopY - 3, 2 * padHalf, 5, 2);
  ctx.fillStyle = castingColor(T.head, 0.9);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.7)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Гильза цилиндра: чугунная видна тёмной полосой по зеркалу (никасил — покрытие, не видно).
  const iron = typeof REG.engineThermal !== "undefined" && REG.engineThermal.ironLiner;
  if (iron) {
    const linerW = 4.5;
    const top = g.boreY + 10;
    const bot = g.cylinderSkirtBottomY;
    const tr = typeof getTransferWindowBounds === "function" ? getTransferWindowBounds() : null;
    const segs = [
      [g.boreX - linerW, top, tr ? tr.top : bot],
      [g.boreX - linerW, tr ? tr.bottom : bot, bot],
      [g.rightWallX, top, g.rightSpurTopY],
      [g.rightWallX, g.rightSpurBottomY, bot]
    ];
    for (const [x, y0, y1] of segs) {
      if (y1 <= y0) continue;
      ctx.fillStyle = "#4a515c";
      ctx.fillRect(x, y0, linerW, y1 - y0);
      ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
      ctx.fillRect(x + (x < g.boreX ? 0 : linerW - 0.8), y0, 0.8, y1 - y0);
    }
  }

  // Фланец основания цилиндра и прокладка между цилиндром и картером.
  const baseL = getLeftCavityX(g, f.baseY - 4) - f.w - 9;
  const baseR = g.rightWallX + f.w + 9;
  for (const [x0, x1] of [[baseL, baseL + f.w + 12], [baseR - f.w - 12, baseR]]) {
    ctx.beginPath();
    roundRectPath(x0, f.baseY - 8, x1 - x0, 8, 2);
    ctx.fillStyle = castingColor(T.barrel, 0.84);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = "#2c3340";
  ctx.fillRect(baseL, f.baseY - 0.6, baseR - baseL, 1.8);
  // Крепёж снятой (или снимаемой) детали рисует engine-assembly.js — гайки откручиваются.
  const fastenerOn = (id) => typeof REG.isAsmFastenerOn !== "function" || REG.isAsmFastenerOn(id);
  if (fastenerOn("cylinder")) {
    drawNutSide(baseL + 6, f.baseY - 15, 10, 7);
    drawNutSide(baseR - 6, f.baseY - 15, 10, 7);
  }

  // Гайки шпилек головки — в карманах между верхними рёбрами.
  if (fastenerOn("head")) {
    drawNutSide(g.boreX - f.w * 0.5, f.headTopY - 8, 11, 7.5);
    drawNutSide(g.rightWallX + f.w * 0.5, f.headTopY - 8, 11, 7.5);
  }

  // Фланец выпуска со шпильками.
  const exTop = (g.rightSpurOutTopY ?? g.rightSpurTopY) - f.w - 10;
  const exBot = (g.rightSpurOutBottomY ?? g.rightSpurBottomY) + f.w + 10;
  const exX = g.rightSpurOuterX;
  ctx.beginPath();
  roundRectPath(exX - 7, exTop, 9, exBot - exTop, 3);
  ctx.fillStyle = castingColor(T.pipe, 0.82);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.save();
  ctx.translate(exX + 2, exTop + 6);
  ctx.rotate(Math.PI / 2);
  drawNutSide(0, -7, 8, 6);
  ctx.restore();
  ctx.save();
  ctx.translate(exX + 2, exBot - 6);
  ctx.rotate(Math.PI / 2);
  drawNutSide(0, -7, 8, 6);
  ctx.restore();

  // Фланец лепесткового клапана на картере.
  const reed = typeof getReedCageGeometry === "function" ? getReedCageGeometry() : null;
  if (reed) {
    const fx = reed.baseX - 4;
    const reedNuts = fastenerOn("reed");
    for (const [y0, y1] of [[reed.top - f.w - 8, reed.top + 1], [reed.bottom - 1, reed.bottom + f.w + 8]]) {
      ctx.beginPath();
      roundRectPath(fx, y0, 8, y1 - y0, 2);
      ctx.fillStyle = castingColor(T.crank, 0.86);
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    for (const ny of reedNuts ? [reed.top - f.w * 0.5 - 4, reed.bottom + f.w * 0.5 + 4] : []) {
      ctx.save();
      ctx.translate(fx - 1, ny);
      ctx.rotate(-Math.PI / 2);
      drawNutSide(0, -6, 7, 5);
      ctx.restore();
    }
  }

  // Болты по разъёму картера (при раскрытом картере вывернуты — engine-assembly.js).
  const caseBolts = typeof REG.areCaseBoltsVisible === "function" ? REG.areCaseBoltsVisible() : true;
  for (const b of caseBolts ? getCrankcaseBolts(g, caseOuterR, lugs) : []) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = castingColor(T.crank, 0.9);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.6)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    drawBoltHead(b.x, b.y, 4.4);
  }
  // Отверстия приливов с резиновыми втулками.
  for (const l of lugs) {
    ctx.beginPath();
    ctx.arc(l.x, l.y, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1b1f26";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(l.x, l.y, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = "#0a0c10";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(l.x, l.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#8995a8";
    ctx.fill();
  }
}

Object.defineProperty(REG, "CASTING", { value: CASTING, writable: false, configurable: true, enumerable: true });

export { CASTING, buildCastingFins, castingColor, drawBoltHead, drawCastingFin, drawCastingFinGlow, drawEngineCasting, drawNutSide, getCastTemps, getCastingFrame, getCrankcaseBolts, getCrankcaseLugs, getLeftCavityX, roundRectPath, traceFin };
