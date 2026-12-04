import { ctx } from "../core.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { getCrankcaseOuterR } from "./engine-parts-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getSlotPart } from "../../engine-core/parts/engine-build.ts";

/**
 * Детали картера по оси коленвала (разборка, engine-assembly.js): коренные подшипники,
 * сальники, прокладка разъёма и гнёзда под них в половине картера.
 *
 * Разрез двигателя идёт по плоскости разъёма картера (поперёк оси коленвала), поэтому
 * подшипник и сальник видны с торца — кольцами вокруг оси вала. В левой половине, если
 * смотреть изнутри картера, сальник стоит за подшипником (снаружи), прокладка — на
 * привалочной плоскости вокруг камеры коленвала.
 */

/** Размеры по деталям из каталога, мм. */
function getCaseAxisDims() {
  const b = getSlotPart("bearingL");
  const s = getSlotPart("sealL");
  const bearing = b && b.kind === "mainBearing" ? b.phys : { innerMm: 25, outerMm: 52 };
  const shaft = s && s.kind === "crankSeal" ? s.phys.shaftMm : 25;
  return {
    bearingIn: bearing.innerMm,
    bearingOut: bearing.outerMm,
    sealIn: shaft,
    sealOut: 40,
    throughHole: 30
  };
}

/** Радиусы в px рисунка разреза. */
function getCaseAxisRadiiPx() {
  const mm = getSectionMmPerPx();
  const d = getCaseAxisDims();
  return {
    bearingIn: (0.5 * d.bearingIn) / mm,
    bearingOut: (0.5 * d.bearingOut) / mm,
    sealIn: (0.5 * d.sealIn) / mm,
    sealOut: (0.5 * d.sealOut) / mm,
    hole: (0.5 * d.throughHole) / mm
  };
}

function ring(cx, cy, r0, r1) {
  ctx.beginPath();
  ctx.arc(cx, cy, r1, 0, Math.PI * 2);
  ctx.arc(cx, cy, r0, 0, Math.PI * 2, true);
}

function steelGradient(cx, cy, r) {
  const gr = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  gr.addColorStop(0, "#e4eaf2");
  gr.addColorStop(0.45, "#9aa6b6");
  gr.addColorStop(1, "#5d6878");
  return gr;
}

/** Шариковый подшипник с торца: наружное и внутреннее кольца, шарики в сепараторе. */
function drawMainBearing(cx, cy) {
  const r = getCaseAxisRadiiPx();
  const mm = getSectionMmPerPx();
  const raceW = 4.2 / mm;
  const outline = "rgba(14, 19, 28, 0.85)";
  ctx.save();
  ctx.lineWidth = 0.8;
  // Наружное кольцо.
  ring(cx, cy, r.bearingOut - raceW, r.bearingOut);
  ctx.fillStyle = steelGradient(cx, cy, r.bearingOut);
  ctx.fill("evenodd");
  ctx.strokeStyle = outline;
  ctx.stroke();
  // Щель между кольцами — тень, в ней шарики.
  ring(cx, cy, r.bearingIn + raceW, r.bearingOut - raceW);
  ctx.fillStyle = "#1a2029";
  ctx.fill("evenodd");
  const pitch = 0.5 * (r.bearingIn + r.bearingOut);
  const ballR = 0.5 * (r.bearingOut - r.bearingIn - 2 * raceW) * 0.92;
  // Сепаратор — латунное кольцо по делительной окружности.
  ctx.beginPath();
  ctx.arc(cx, cy, pitch, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(196, 160, 82, 0.85)";
  ctx.lineWidth = Math.max(1, ballR * 0.5);
  ctx.stroke();
  const n = 9;
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2 + 0.2;
    const bx = cx + Math.cos(a) * pitch;
    const by = cy + Math.sin(a) * pitch;
    const gb = ctx.createRadialGradient(bx - ballR * 0.35, by - ballR * 0.35, ballR * 0.1, bx, by, ballR);
    gb.addColorStop(0, "#ffffff");
    gb.addColorStop(0.4, "#c3ccd8");
    gb.addColorStop(1, "#4f5a6a");
    ctx.beginPath();
    ctx.arc(bx, by, ballR, 0, Math.PI * 2);
    ctx.fillStyle = gb;
    ctx.fill();
  }
  // Внутреннее кольцо (сидит на шейке вала).
  ring(cx, cy, r.bearingIn, r.bearingIn + raceW);
  ctx.fillStyle = steelGradient(cx, cy, r.bearingIn + raceW);
  ctx.fill("evenodd");
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = outline;
  ctx.stroke();
  ctx.restore();
}

/** Сальник с торца: металлическая обойма в резине, рабочая кромка с пружиной. */
function drawCrankSeal(cx, cy) {
  const r = getCaseAxisRadiiPx();
  const mm = getSectionMmPerPx();
  ctx.save();
  ring(cx, cy, r.sealIn, r.sealOut);
  const gr = ctx.createRadialGradient(cx, cy, r.sealIn, cx, cy, r.sealOut);
  gr.addColorStop(0, "#2b2f36");
  gr.addColorStop(0.55, "#16191e");
  gr.addColorStop(1, "#30353d");
  ctx.fillStyle = gr;
  ctx.fill("evenodd");
  ctx.strokeStyle = "rgba(8, 10, 14, 0.9)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Обойма по наружному диаметру.
  ctx.beginPath();
  ctx.arc(cx, cy, r.sealOut - 1.2 / mm, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(170, 180, 196, 0.55)";
  ctx.lineWidth = 1.1 / mm;
  ctx.stroke();
  // Браслетная пружина у рабочей кромки.
  ctx.beginPath();
  ctx.arc(cx, cy, r.sealIn + 2 / mm, 0, Math.PI * 2);
  ctx.setLineDash([1.2, 1.2]);
  ctx.strokeStyle = "rgba(205, 180, 120, 0.85)";
  ctx.lineWidth = 0.9 / mm;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

/** Гнёзда в половине картера по оси вала: посадка подшипника, сальника, отверстие наружу. */
function drawCaseAxisSeats(cx, cy, { bearing, seal }) {
  const r = getCaseAxisRadiiPx();
  ctx.save();
  if (bearing) {
    // Сальник (если есть) стоит за подшипником — его не видно; в отверстии вала темно.
    ctx.beginPath();
    ctx.arc(cx, cy, r.bearingIn, 0, Math.PI * 2);
    ctx.fillStyle = "#07090d";
    ctx.fill();
    drawMainBearing(cx, cy);
    ctx.restore();
    return;
  }
  // Расточка под подшипник: чистый алюминий, ступенька к гнезду сальника.
  ring(cx, cy, r.sealOut, r.bearingOut);
  ctx.fillStyle = "#8d96a3";
  ctx.fill("evenodd");
  ctx.beginPath();
  ctx.arc(cx, cy, r.bearingOut, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(225, 232, 242, 0.6)";
  ctx.lineWidth = 1;
  ctx.stroke();
  if (seal) {
    ctx.beginPath();
    ctx.arc(cx, cy, r.sealIn, 0, Math.PI * 2);
    ctx.fillStyle = "#07090d";
    ctx.fill();
    drawCrankSeal(cx, cy);
  } else {
    // Гнездо сальника и сквозное отверстие наружу (к статору магнето).
    ring(cx, cy, r.hole, r.sealOut);
    ctx.fillStyle = "#6f7885";
    ctx.fill("evenodd");
    ctx.beginPath();
    ctx.arc(cx, cy, r.sealOut, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(225, 232, 242, 0.45)";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r.hole, 0, Math.PI * 2);
    ctx.fillStyle = "#07090d";
    ctx.fill();
  }
  ctx.restore();
}

/** Кольцо прокладки разъёма: внутренняя кромка — по камере коленвала, наружная — по литью. */
function getCaseGasketRadii() {
  return { r0: engineGeom.crankcaseRx + 6, r1: getCrankcaseOuterR() - 1 };
}

/**
 * Прокладка разъёма картера (бумага с пропиткой). В горловине цилиндра и во впускном окне
 * у неё вырезы.
 */
function drawCaseGasket(g, bolts) {
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const { r0, r1 } = getCaseGasketRadii();
  ctx.save();
  // Вырезы: горловина цилиндра и впуск.
  ctx.beginPath();
  ctx.rect(-1e5, -1e5, 2e5, 2e5);
  ctx.rect(g.boreX - 2, cy - r1 - 40, g.rightWallX - g.boreX + 4, g.cylinderSkirtBottomY + 6 - (cy - r1 - 40));
  ctx.rect(cx - r1 - 30, engineGeom.intakeTop - 4, r1 - 10, engineGeom.intakeBottom - engineGeom.intakeTop + 26);
  ctx.clip("evenodd");
  ring(cx, cy, r0, r1);
  for (const b of bolts || []) {
    ctx.moveTo(b.x + 2.6, b.y);
    ctx.arc(b.x, b.y, 2.6, 0, Math.PI * 2, true);
  }
  ctx.fillStyle = "rgba(170, 158, 104, 0.92)";
  ctx.fill("evenodd");
  ctx.strokeStyle = "rgba(70, 60, 30, 0.85)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Волокна бумаги.
  ctx.clip("evenodd");
  ctx.strokeStyle = "rgba(255, 245, 200, 0.12)";
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (let a = 0; a < Math.PI * 2; a += 0.07) {
    const rr = r0 + (r1 - r0) * (0.3 + 0.4 * Math.abs(Math.sin(a * 7)));
    ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    ctx.lineTo(cx + Math.cos(a + 0.05) * rr, cy + Math.sin(a + 0.05) * rr);
  }
  ctx.stroke();
  ctx.restore();
}

export { drawCaseAxisSeats, drawCaseGasket, drawCrankSeal, drawMainBearing, getCaseAxisDims, getCaseAxisRadiiPx, getCaseGasketRadii };
