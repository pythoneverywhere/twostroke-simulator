import { CHAMBER_TOP_LEFT_CORNER_RADIUS, engine, engineGeom } from "./engine-state.ts";
import { GeometrySharedConfig } from "../geometry/geometry-shared-config.js";
import { EngineModel } from "../geometry/engine-model.js";
import { getCylinderSectionGeom } from "./cylinder-section.js";

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// Ширина выпускного окна по хорде цилиндра (третье измерение рисунка) — фиксированная.
const EXHAUST_PORT_HALF_WIDTH = 29;

function getPassThroughOpenings() {
  const boreY = engineGeom.cylinderY + 18;
  const boreH = engineGeom.cylinderH - 56;
  const rightWallX = engineGeom.cylinderX + 16 + (engineGeom.cylinderW - 32);
  const rightSpurW = Math.max(0, engineGeom.rightSpurW ?? 80);
  const rightSpurH = Math.max(6, Math.min(boreH - 8, engineGeom.rightSpurH ?? 32));
  const rightSpurHalfH = rightSpurH * 0.5;
  const minRightSpurOffsetY = rightSpurHalfH + 2;
  const maxRightSpurOffsetY = Math.max(minRightSpurOffsetY, boreH - rightSpurHalfH - 2);
  const rightSpurOffsetY = Math.min(
    maxRightSpurOffsetY,
    Math.max(minRightSpurOffsetY, engineGeom.rightSpurOffsetY ?? 72)
  );
  const rightSpurCenterY = boreY + rightSpurOffsetY;
  // Округление как в drawEngine(): окно в физике совпадает с нарисованным пикселем в пиксель.
  const rightSpurTopY = Math.round(rightSpurCenterY - rightSpurHalfH);
  const rightSpurBottomY = Math.round(rightSpurCenterY + rightSpurHalfH);
  const exhaustGapX = rightWallX + rightSpurW;
  const exFlare = GeometrySharedConfig.getExhaustDuctFlareSplitPx(rightSpurBottomY - rightSpurTopY, engineGeom.exhaustFlare);

  const intakeGapX = engineGeom.intakeRight + 1.5;
  const intakeGapTopY = engineGeom.intakeTop;
  const intakeGapBottomY = engineGeom.intakeBottom;

  return {
    // y1/y2 — кромки окна в зеркале цилиндра; outY1/outY2 — выход канала к трубе (канал
    // расширяется вверх и вниз, см. EXHAUST_DUCT).
    exhaust: {
      x: exhaustGapX,
      y1: rightSpurTopY,
      y2: rightSpurBottomY,
      outY1: rightSpurTopY - exFlare.up,
      outY2: rightSpurBottomY + exFlare.down
    },
    intake: { x: intakeGapX, y1: intakeGapTopY, y2: intakeGapBottomY }
  };
}

function angleToDegrees(angle: number): number {
  return (angle * 180 / Math.PI + 360) % 360;
}

// Real transfer window in the bore wall — same formulas as the left spur in buildUnifiedGrayPath().
// (Previously the purge-path head Y was used, which lies below the piston crown at BDC,
// so the transfer port never opened.)
function getTransferWindowBounds() {
  const boreY = engineGeom.cylinderY + 18;
  const boreH = engineGeom.cylinderH - 56;
  const chamberLeftY = boreY + CHAMBER_TOP_LEFT_CORNER_RADIUS;
  const cylinderBottomLeftY = boreY + boreH;
  const minSpurGap = 6;
  const maxSpurGap = Math.max(minSpurGap, Math.round(cylinderBottomLeftY - chamberLeftY - 4));
  const spurGapY = Math.min(maxSpurGap, Math.max(minSpurGap, engineGeom.spurGapY ?? 34));
  const baseSpurCenterY = (chamberLeftY + cylinderBottomLeftY) * 0.5;
  const minSpurCenterY = chamberLeftY + spurGapY * 0.5 + 2;
  const maxSpurCenterY = cylinderBottomLeftY - spurGapY * 0.5 - 2;
  const spurCenterY = Math.min(maxSpurCenterY, Math.max(minSpurCenterY, baseSpurCenterY + (engineGeom.spurOffsetY ?? 2)));
  return {
    top: spurCenterY - spurGapY * 0.5,
    bottom: spurCenterY + spurGapY * 0.5
  };
}

// Перегородки между окнами (по дуге зеркала), мм: тоньше 3–4 мм кольцо начинает цепляться.
const TRANSFER_BRIDGE_MM = 4;

// Радиальная глубина боковых каналов A и B в отливке цилиндра, мм.
const TRANSFER_SIDE_DUCT_DEPTH_MM = 8;

function getGeometryMmPerPx() {
  return 1000 * (0.0545 / EngineModel.DEFAULT_STROKE_PX);
}

/**
 * Перепускные окна как у YZ125: две пары боковых (A — главные, у выпуска; B — вспомогательные)
 * и бустер C напротив выпуска. Бустер и его канал — в плоскости разреза (левое окно на рисунке).
 * Боковые окна стоят по окружности зеркала: выпуск по центру (азимут 0°), за ним перегородка,
 * A, перегородка, B; бустер на 180°. На рисунке видна задняя половина зеркала — по одному окну
 * A и B, в проекции: x = центр + R·cos(азимут), ширина сжата в sin(азимут) раз.
 * Верх бокового окна задаётся смещением от верха окна бустера, низ общий.
 * aimDeg — разворот струи от радиального направления к задней стенке, upDeg — подъём к головке.
 */
function getTransferPortLayout() {
  const tr = getTransferWindowBounds();
  const mmPx = getGeometryMmPerPx();
  const boreX = engineGeom.cylinderX + 16;
  const boreW = engineGeom.cylinderW - 32;
  const R = 0.5 * boreW;
  const cx = boreX + R;
  const Rmm = R * mmPx;
  // Выпуск: главное окно ±45° по окружности и дополнительные окна за перемычками
  // (cylinder-section.js) — перепускные окна A начинаются за ними.
  const exHalfDeg = getCylinderSectionGeom().exhaust.endAzDeg;
  const bridgeDeg = (TRANSFER_BRIDGE_MM / Rmm) * (180 / Math.PI);
  const g = engineGeom;
  const arcDeg = (w: number): number => (Math.max(0, w) / Rmm) * (180 / Math.PI);
  const wA = Math.max(0, g.trAWidthMm ?? 16);
  const wB = Math.max(0, g.trBWidthMm ?? 13);
  const wC = Math.max(0, g.trCWidthMm ?? 17);
  const aStart = exHalfDeg + bridgeDeg;
  const azA = aStart + 0.5 * arcDeg(wA);
  const bStart = aStart + arcDeg(wA) + bridgeDeg;
  const azB = bStart + 0.5 * arcDeg(wB);
  const side = (key: string, w: number, az: number, dropPx: number, aimDeg: number, upDeg: number) => {
    const top = Math.min(tr.bottom - 1, tr.top + (dropPx || 0));
    const azR = (az * Math.PI) / 180;
    return {
      key, count: 2, inPlane: false, top, bottom: tr.bottom, widthMm: w, azDeg: az,
      aimDeg: aimDeg ?? 0, upDeg: upDeg ?? 0,
      x: cx + R * Math.cos(azR),
      halfWPx: 0.5 * (w / mmPx) * Math.abs(Math.sin(azR))
    };
  };
  const ports = [
    side("A", wA, azA, g.trADropPx, g.trAAimDeg ?? 50, g.trAUpDeg ?? 12),
    side("B", wB, azB, g.trBDropPx, g.trBAimDeg ?? 45, g.trBUpDeg ?? 18),
    { key: "C", count: 1, inPlane: true, top: tr.top, bottom: tr.bottom, widthMm: wC, azDeg: 180, aimDeg: 0, upDeg: g.trCUpDeg ?? 55, x: boreX, halfWPx: 0 }
  ];
  // Сколько дуги осталось между B и бустером: если окна не помещаются, это ошибка геометрии.
  const bEnd = bStart + arcDeg(wB);
  const cStart = 180 - 0.5 * arcDeg(wC);
  return { ports, R, cx, mmPx, gapDeg: cStart - bridgeDeg - bEnd, topMin: Math.min(...ports.map(p => p.top)) };
}

function getPistonY() {
  const crankOffsetRad = ((engineGeom.crankPinAngleOffsetDeg ?? 0) * Math.PI) / 180;
  const crankAngle = engine.crankAngle + crankOffsetRad;
  const rodX = engineGeom.cylinderX + engineGeom.cylinderW * 0.5 + (engineGeom.rodXOffset ?? 0);
  const pinX = engineGeom.crankcaseCx + Math.sin(crankAngle) * engineGeom.crankRadius;
  const pinY = engineGeom.crankcaseCy - Math.cos(crankAngle) * engineGeom.crankRadius;
  const dx = rodX - pinX;
  const reach = Math.sqrt(Math.max(1, engineGeom.rodLength * engineGeom.rodLength - dx * dx));
  const wristY = pinY - reach;
  return wristY - (engineGeom.pistonPinH ?? engineGeom.pistonHeight);
}

// Стенки выпускного патрубка по выходу нарисованного канала выпуска. Ширина окна по хорде зеркала
// цилиндра (третье измерение) фиксирована — см. getExhaustPortWidthM в gas-model.js.
/** Физическая часть: ширина и ось окна выпуска в геометрии двигателя (её читает и физика). */
function initEngineGeometry() {
  engineGeom.exhaustHalfWidth = EXHAUST_PORT_HALF_WIDTH;
  const ex = getPassThroughOpenings().exhaust;
  const y = (ex.outY1 + ex.outY2) * 0.5;
  engineGeom.exhaustPath[0].y = y;
  engineGeom.exhaustPath[1].y = y;
  return y;
}

export { EXHAUST_PORT_HALF_WIDTH, TRANSFER_BRIDGE_MM, TRANSFER_SIDE_DUCT_DEPTH_MM, angleToDegrees, clamp01, getGeometryMmPerPx, getPassThroughOpenings, getPistonY, getTransferPortLayout, getTransferWindowBounds, initEngineGeometry };
