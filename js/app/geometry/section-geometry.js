import { clamp01, getPassThroughOpenings, getPistonY, getTransferPortLayout, getTransferWindowBounds, initEngineGeometry } from "../../engine-core/two-stroke/engine-geometry.ts";
import { ctx, exhaustBaseGeom, exhaustPort, getCrankcaseGasLeftBoundaryX, setUnifiedGrayPath, staticWalls, unifiedGrayHitCtx, unifiedGrayPath } from "../core.js";
import { CHAMBER_TOP_LEFT_CORNER_RADIUS, CHAMBER_TOP_RIGHT_CORNER_RADIUS, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { REG } from "../../engine-core/registry.ts";
import { getCylinderSectionGeom, getPistonCrownTopY } from "../../engine-core/two-stroke/cylinder-section.js";

/** Полувысота выхода канала выпуска по осям стенок: внутренняя кромка стенки = кромка выхода к трубе. */
function getExhaustDuctOuterHalf() {
  const ex = getPassThroughOpenings().exhaust;
  return (ex.outY2 - ex.outY1) * 0.5 + 4;
}

function applyExhaustDuctGeometry() {
  const y = initEngineGeometry();
  const outerBandHalf = getExhaustDuctOuterHalf();
  const innerStubInset = 8;
  const topWallY = y - outerBandHalf;
  const bottomWallY = y + outerBandHalf;
  exhaustBaseGeom.topWallY = topWallY;
  exhaustPort.y = y;
  staticWalls[0].a.y = topWallY;
  staticWalls[0].b.y = topWallY;
  staticWalls[1].a.y = bottomWallY;
  staticWalls[1].b.y = bottomWallY;
  staticWalls[2].a.y = topWallY;
  staticWalls[2].b.y = topWallY + innerStubInset;
  staticWalls[3].a.y = bottomWallY - innerStubInset;
  staticWalls[3].b.y = bottomWallY;
}

function closestPointOnSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq === 0) return { x: ax, y: ay };
  const apx = px - ax;
  const apy = py - ay;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq));
  return { x: ax + abx * t, y: ay + aby * t };
}

function closestPointOnPolyline(px, py, points) {
  let bestPoint = points[0];
  let bestDist = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const c = closestPointOnSegment(px, py, a.x, a.y, b.x, b.y);
    const d = Math.hypot(px - c.x, py - c.y);
    if (d < bestDist) {
      bestDist = d;
      bestPoint = c;
    }
  }
  return { point: bestPoint, distance: bestDist };
}

function getPistonSolidBounds(pistonY, radiusPad = 0) {
  const pistonInset = Math.max(6, Math.min(42, engineGeom.pistonInset ?? 18));
  const left = engineGeom.cylinderX + pistonInset - radiusPad;
  const right = engineGeom.cylinderX + engineGeom.cylinderW - pistonInset + radiusPad;
  // Днище выпуклое: над кромкой (pistonY) поднимается купол (cylinder-section.js).
  const dome = getCylinderSectionGeom().crownHeightPx;
  const top = pistonY - dome - radiusPad;
  const bottom = pistonY + engineGeom.pistonHeight + radiusPad;
  const width = Math.max(6, right - left);
  const concavity = Math.max(0, Math.min(engineGeom.pistonHeight * 0.42, width * 0.28, 22));
  return { left, right, top, bottom, concavity, crownY: pistonY, pad: radiusPad };
}

/** Верх днища над точкой x для границ поршня (купол), с запасом pad. */
function getPistonSolidTopYAtX(x, pistonSolid) {
  return getPistonCrownTopY(x, pistonSolid.crownY) - pistonSolid.pad;
}

function getPistonBottomYAtX(x, pistonSolid) {
  const { left, right, bottom, concavity } = pistonSolid;
  const t = (x - left) / Math.max(1, right - left);
  return bottom - 4 * concavity * t * (1 - t);
}

function isInsidePistonSolid(x, y, pistonSolid) {
  const { left, right, top, bottom } = pistonSolid;
  if (x < left || x > right || y < top || y > bottom) return false;
  if (y < getPistonSolidTopYAtX(x, pistonSolid)) return false;
  return y <= getPistonBottomYAtX(x, pistonSolid);
}

function isInsideUnifiedGrayPath(x, y) {
  if (!unifiedGrayPath) {
    setUnifiedGrayPath(buildUnifiedGrayPath());
  }
  return Boolean(unifiedGrayHitCtx && unifiedGrayHitCtx.isPointInPath(unifiedGrayPath, x, y));
}

/**
 * Лепестковый клапан (V-образный пакет) в патрубке между карбюратором и картером.
 * Основание пакета прижато фланцем к выходу карбюратора, нос смотрит в картер.
 * На двух наклонных гранях (сёдлах) лежат лепестки, защемлённые у основания;
 * снаружи над каждым лепестком стоит изогнутый ограничитель хода.
 * Внутренность клина — объём впуска, газ уходит в картер только из-под поднятых лепестков.
 */
function getReedCageGeometry() {
  const baseX = engineGeom.intakeRight + 1.5;
  const top = engineGeom.intakeTop;
  const bottom = engineGeom.intakeBottom;
  const midY = (top + bottom) * 0.5;
  const halfH = (bottom - top) * 0.5;
  // Угол раскрытия пакета ≈ 2·25°: длина клина ≈ 2.1 полувысоты.
  const length = halfH * 2.15;
  const noseX = baseX + length;
  const maxLiftPx = Math.max(4, engineGeom.reedMaxLift ?? 10);
  return { baseX, top, bottom, midY, halfH, length, noseX, maxLiftPx };
}

function isInsideReedCage(x, y) {
  const g = getReedCageGeometry();
  if (x < g.baseX || x > g.noseX) return false;
  const hh = g.halfH * (1 - (x - g.baseX) / g.length);
  return Math.abs(y - g.midY) <= hh;
}

/** Прогиб консоли под равномерной нагрузкой, нормированный на прогиб конца: w(ξ) = ξ²(6 − 4ξ + ξ²)/3. */
function reedPetalShape(xi) {
  return (xi * xi * (6 - 4 * xi + xi * xi)) / 3;
}

function getTubeOutline(path, hw) {
  if (!path || path.length < 2 || hw <= 0) return null;
  const left = [];
  const right = [];
  for (let i = 0; i < path.length - 1; i += 1) {
    const a = path[i];
    const b = path[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 0.0001;
    const nx = (-dy / len) * hw;
    const ny = (dx / len) * hw;
    if (i === 0) {
      left.push(a.x + nx, a.y + ny);
      right.push(a.x - nx, a.y - ny);
    }
    left.push(b.x + nx, b.y + ny);
    right.push(b.x - nx, b.y - ny);
  }
  return { left, right };
}

/**
 * Раскладка газовых полостей разреза (цилиндр, канал выпуска, картер, впуск, перепуск):
 * все точки, по которым строится единый контур. Потолок камеры — профиль головки
 * (вытеснитель + чаша, cylinder-section.js), окно и канал выпуска — оттуда же.
 */
function getGrayBodyLayout() {
  const sec = getCylinderSectionGeom();
  const ex = sec.exhaust;
  const cyl = engineGeom.cylinderX;
  const cylW = engineGeom.cylinderW;
  const ccx = engineGeom.crankcaseCx;
  const ccy = engineGeom.crankcaseCy;
  const gasR = engineGeom.crankcaseRx + 6;
  const { boreX, boreY, boreW, boreH, rightWallX } = sec;
  const cylinderSkirtBottomY = sec.baseY;
  const chamberTop = sec.headProfile[0];
  const tr = getTransferWindowBounds();
  const gasJoinAngle = 0.88;
  const intakeTopY = engineGeom.intakeTop;
  const intakeBottomY = engineGeom.intakeBottom;
  const intakeRightX = engineGeom.intakeRight + 1.5;
  const intakeTopLeftX = getCrankcaseGasLeftBoundaryX(intakeTopY - 2, 0);
  const intakeBottomLeftX = getCrankcaseGasLeftBoundaryX(intakeBottomY + 18, 0);
  const hasIntake = Number.isFinite(intakeTopLeftX)
    && Number.isFinite(intakeBottomLeftX)
    && (intakeTopLeftX > intakeRightX + 1 || intakeBottomLeftX > intakeRightX + 1);
  const dyNorm = Math.max(-1, Math.min(1, (intakeBottomY + 18 - ccy) / gasR));
  const purgePath = engineGeom.purgePath || engineGeom.transferPath || [];
  const purgeHalf = Math.max(4, (engineGeom.purgeHalfWidth ?? engineGeom.transferHalfWidth ?? 15));
  return {
    sec, ex, cyl, cylW, ccx, ccy, gasR, boreX, boreY, boreW, boreH, rightWallX, cylinderSkirtBottomY,
    chamberTop, leftSpurUpperY: tr.top, leftSpurLowerY: tr.bottom,
    gasJoinAngle,
    gasRightX: ccx + Math.cos(-gasJoinAngle) * gasR,
    gasRightY: ccy + Math.sin(-gasJoinAngle) * gasR,
    crankcaseArcEndAngle: Math.min(Math.PI + gasJoinAngle, Math.PI - Math.asin(dyNorm)),
    intakeTopY, intakeBottomY, intakeRightX, intakeTopLeftX, hasIntake,
    tube: getTubeOutline(purgePath, purgeHalf)
  };
}

/**
 * Единый контур газовых полостей в target (ctx или Path2D). stroke = true — для обводки стенок:
 * срезы канала выпуска и впуска не замыкаются (там газ уходит в трубу и карбюратор).
 */
function traceEngineGrayBody(target, stroke, L = getGrayBodyLayout()) {
  const t = target;
  const { ex, boreX, boreY, boreH, rightWallX, cyl, cylW, cylinderSkirtBottomY, chamberTop } = L;
  const sleeve = 22;
  t.moveTo(chamberTop.x, chamberTop.y);
  const prof = L.sec.headProfile;
  for (let i = 1; i < prof.length; i += 1) t.lineTo(prof[i].x, prof[i].y);
  t.lineTo(rightWallX, ex.top);
  t.lineTo(ex.kneeX, ex.outTop);
  t.lineTo(ex.outerX, ex.outTop);
  if (stroke) t.moveTo(ex.outerX, ex.outBottom); else t.lineTo(ex.outerX, ex.outBottom);
  t.lineTo(ex.kneeX, ex.outBottom);
  t.lineTo(rightWallX, ex.bottom);
  t.lineTo(rightWallX, boreY + boreH);
  t.lineTo(cyl + cylW - sleeve, cylinderSkirtBottomY);
  t.lineTo(L.gasRightX, L.gasRightY);
  t.arc(L.ccx, L.ccy, L.gasR, -L.gasJoinAngle, L.crankcaseArcEndAngle, false);
  if (L.hasIntake) {
    t.lineTo(L.intakeRightX, L.intakeBottomY);
    if (stroke) t.moveTo(L.intakeRightX, L.intakeTopY); else t.lineTo(L.intakeRightX, L.intakeTopY);
    t.lineTo(L.intakeTopLeftX, L.intakeTopY - 2);
  }
  const tube = L.tube;
  if (tube && tube.right.length >= 2 && tube.left.length >= 2) {
    const { left, right } = tube;
    t.lineTo(right[0], right[1]);
    for (let i = 2; i < right.length; i += 2) t.lineTo(right[i], right[i + 1]);
    const leftExitX = left[left.length - 2];
    const leftExitY = left[left.length - 1];
    const leftPreExitX = left.length >= 4 ? left[left.length - 4] : leftExitX;
    const leftPreExitY = left.length >= 4 ? left[left.length - 3] : leftExitY;
    t.lineTo(boreX, L.leftSpurUpperY);
    t.lineTo(boreX, chamberTop.y);
    if (stroke) t.moveTo(leftPreExitX, leftPreExitY); else t.lineTo(leftPreExitX, leftPreExitY);
    for (let i = left.length - 6; i >= 0; i -= 2) t.lineTo(left[i], left[i + 1]);
    t.lineTo(cyl + sleeve, cylinderSkirtBottomY);
    t.lineTo(boreX, boreY + boreH);
    t.lineTo(boreX, L.leftSpurLowerY);
    t.lineTo(leftExitX, leftExitY);
    t.lineTo(leftPreExitX, leftPreExitY);
  } else {
    t.lineTo(cyl + sleeve, cylinderSkirtBottomY);
    t.lineTo(boreX, boreY + boreH);
    t.lineTo(boreX, L.leftSpurLowerY);
    t.lineTo(boreX, L.leftSpurUpperY);
    t.lineTo(chamberTop.x, chamberTop.y);
  }
  if (!stroke) {
    t.lineTo(chamberTop.x, chamberTop.y);
    t.closePath();
  }
}

function buildUnifiedGrayPath() {
  const path = new Path2D();
  traceEngineGrayBody(path, false);
  return path;
}

function isInsideSolidMechanicsAt(x, y, pistonY) {
  // Разборка (assembly-physics.js): снятого поршня / коленвала в полостях нет.
  const mask = typeof REG.flowField !== "undefined" ? REG.flowField.asmMask : null;
  if ((!mask || mask.pistonGuided) && isInsidePistonSolid(x, y, getPistonSolidBounds(pistonY, 0))) return true;
  if (mask && mask.noCrank) return false;
  const dx = x - engineGeom.crankcaseCx;
  const dy = y - engineGeom.crankcaseCy;
  const crankBarrierR = Math.max(8, engineGeom.crankRadius - 6);
  return (dx * dx + dy * dy) <= (crankBarrierR * crankBarrierR);
}

function isAngleBetween(deg, start, end) {
  if (start <= end) return deg >= start && deg <= end;
  return deg >= start || deg <= end;
}

function isExhaustOpen(angleDeg) {
  void angleDeg;
  // Окно выпуска открыто, пока кромка поршня ниже верхнего края окна (геометрия серого контура).
  return getPortOpenFractions(getPistonY()).exFrac > 0.02;
}

function isTransferOpen(angleDeg) {
  void angleDeg;
  // Port is open while the piston crown is below the top edge of the window.
  return getPortOpenFractions(getPistonY()).trFrac > 0.02;
}

function isInsideTopRoundedChamber(x, y, left, right, top, leftCornerR, rightCornerR) {
  if (x < left || x > right || y < top) return false;
  const leftR = Math.max(0, Math.min(leftCornerR, right - left));
  const rightR = Math.max(0, Math.min(rightCornerR, right - left));
  if (leftR > 0 && x < left + leftR && y < top + leftR) {
    const cx = left + leftR;
    const cy = top + leftR;
    const dx = x - cx;
    const dy = y - cy;
    if ((dx * dx + dy * dy) > leftR * leftR) return false;
  }
  if (rightR > 0 && x > right - rightR && y < top + rightR) {
    const cx = right - rightR;
    const cy = top + rightR;
    const dx = x - cx;
    const dy = y - cy;
    if ((dx * dx + dy * dy) > rightR * rightR) return false;
  }
  return true;
}

function confineToTopRoundedChamberCorners(p, left, right, top, leftCornerR, rightCornerR) {
  const leftR = Math.max(0, Math.min(leftCornerR, right - left));
  const rightR = Math.max(0, Math.min(rightCornerR, right - left));
  if (leftR > 0 && p.x < left + leftR && p.y < top + leftR) {
    const cx = left + leftR;
    const cy = top + leftR;
    const dx = p.x - cx;
    const dy = p.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > leftR) {
      const nx = dx / Math.max(0.0001, dist);
      const ny = dy / Math.max(0.0001, dist);
      p.x = cx + nx * leftR;
      p.y = cy + ny * leftR;
      const vn = p.vx * nx + p.vy * ny;
      if (vn > 0) {
        p.vx -= nx * vn * 1.35;
        p.vy -= ny * vn * 1.35;
      }
    }
  }
  if (rightR > 0 && p.x > right - rightR && p.y < top + rightR) {
    const cx = right - rightR;
    const cy = top + rightR;
    const dx = p.x - cx;
    const dy = p.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > rightR) {
      const nx = dx / Math.max(0.0001, dist);
      const ny = dy / Math.max(0.0001, dist);
      p.x = cx + nx * rightR;
      p.y = cy + ny * rightR;
      const vn = p.vx * nx + p.vy * ny;
      if (vn > 0) {
        p.vx -= nx * vn * 1.35;
        p.vy -= ny * vn * 1.35;
      }
    }
  }
}

function isInsideCombustionChamber(p, pistonY) {
  const left = engineGeom.cylinderX + 20 + p.radius;
  const right = engineGeom.cylinderX + engineGeom.cylinderW - 20 - p.radius;
  const top = engineGeom.cylinderY + 20 + p.radius;
  const bottom = pistonY - p.radius - 1;
  if (p.y > bottom) return false;
  const leftCornerR = Math.max(0, CHAMBER_TOP_LEFT_CORNER_RADIUS - p.radius);
  const rightCornerR = Math.max(0, CHAMBER_TOP_RIGHT_CORNER_RADIUS - p.radius);
  return isInsideTopRoundedChamber(p.x, p.y, left, right, top, leftCornerR, rightCornerR);
}

function getPortOpenFractions(pistonY) {
  const ex = getPassThroughOpenings().exhaust;
  const { bottom: trBottom } = getTransferWindowBounds();
  // Перепуск открыт, как только открылось первое из окон (A, B или бустер).
  const trTop = getTransferPortLayout().topMin;
  const exFrac = clamp01((pistonY - ex.y1) / Math.max(1, ex.y2 - ex.y1));
  const trFrac = clamp01((pistonY - trTop) / Math.max(1, trBottom - trTop));
  return { exFrac, trFrac };
}

/**
 * Геометрия корпуса для отрисовки (литьё, стенки, тепловые зоны): точки разреза и трассировщики
 * единого контура полостей.
 */
function getEngineBodyGeom() {
  const L = getGrayBodyLayout();
  const { sec, ex } = L;
  return {
    boreX: sec.boreX, boreY: sec.boreY, boreW: sec.boreW, boreH: sec.boreH, rightWallX: sec.rightWallX,
    rightSpurTopY: ex.top, rightSpurBottomY: ex.bottom, rightSpurOuterX: ex.outerX,
    rightSpurOutTopY: ex.outTop, rightSpurOutBottomY: ex.outBottom, rightSpurKneeX: ex.kneeX,
    cylinderSkirtBottomY: sec.baseY,
    sparkX: sec.axisX,
    apexY: sec.apexY,
    jointY: sec.jointY,
    sec,
    tube: L.tube,
    strokePath: () => traceEngineGrayBody(ctx, true, L),
    fillPath: () => traceEngineGrayBody(ctx, false, L)
  };
}

export { applyExhaustDuctGeometry, buildUnifiedGrayPath, closestPointOnPolyline, closestPointOnSegment, confineToTopRoundedChamberCorners, getEngineBodyGeom, getExhaustDuctOuterHalf, getGrayBodyLayout, getPistonBottomYAtX, getPistonSolidBounds, getPistonSolidTopYAtX, getPortOpenFractions, getReedCageGeometry, getTubeOutline, isAngleBetween, isExhaustOpen, isInsideCombustionChamber, isInsidePistonSolid, isInsideReedCage, isInsideSolidMechanicsAt, isInsideTopRoundedChamber, isInsideUnifiedGrayPath, isTransferOpen, reedPetalShape, traceEngineGrayBody };
