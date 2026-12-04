import "./geometry-shared-config.js";
/**
 * Модель двигателя — геометрия и данные для отрисовки.
 * Упрощённая система: только серая зона (газовый объём).
 */
(function () {
  "use strict";

  // Запас слева: коробка передач и кикстартер полной модели, резонатор (уходит под
  // двигатель и назад, ≈0.5 м за осью коленвала) и место под шлейф выхлопа.
  const ENGINE_SHIFT_X = 1500;
  // Запас сверху: головка с вылетом свечи 19 мм и изолятором выше потолка камеры (cylinder-section.js).
  const ENGINE_SHIFT_Y = 40;
  const sharedGeometry = globalThis.GeometrySharedConfig.getGeometryConfig();
  const DEFAULT_GEOMETRY = globalThis.GeometrySharedConfig.DEFAULT_GEOMETRY;
  // Ключи "сырой" геометрии (без сдвига ENGINE_SHIFT_X), которые копируются в engineGeom.
  const RAW_KEYS = [
    "cylinderX", "cylinderY", "cylinderW", "cylinderH", "pistonHeight", "pistonPinH", "pistonInset", "pistonCrownR",
    "crankRadius", "rodLength", "rodXOffset", "crankPinAngleOffsetDeg", "crankcaseCx", "crankcaseCy",
    "crankcaseRx", "crankcaseRy", "bodyStroke", "chamberLeftR", "chamberRightR", "spurGapY", "spurOffsetY",
    "purgeHeadLen", "purgeRightHeadLen", "rightSpurW", "rightSpurH", "rightSpurOffsetY", "exhaustFlare", "intakeW", "intakeH",
    "intakeOffsetY", "reedRootOffsetFromPortX", "reedTipInsetX", "reedMaxLift", "reedClosePressure",
    "reedOpenVacuum", "purgeHalfWidth",
    "trADropPx", "trAWidthMm", "trAAimDeg", "trAUpDeg", "trBDropPx", "trBWidthMm", "trBAimDeg", "trBUpDeg",
    "trCWidthMm", "trCUpDeg"
  ];

  function buildPurgePath(g) {
    const e = g.purgeEntryX;
    const ey = g.purgeEntryY;
    const b = g.purgeBendX;
    const by = g.purgeBendY;
    const baseDx = g.purgeHeadX - b;
    const baseDy = g.purgeHeadY - by;
    const baseLen = Math.hypot(baseDx, baseDy) || 1;
    const headLen = Math.max(1, g.purgeHeadLen ?? baseLen);
    const h = b + (baseDx / baseLen) * headLen;
    const hy = by + (baseDy / baseLen) * headLen;
    return [
      { x: e, y: ey },
      { x: (e + b) / 2, y: (ey + by) / 2 },
      { x: b, y: by },
      { x: (b + h) / 2, y: (by + hy) / 2 },
      { x: h, y: hy }
    ];
  }

  function getKinematicsAtPhaseDeg(s, phaseDeg) {
    const phaseRad = (phaseDeg * Math.PI) / 180;
    const crankOffsetRad = ((s.crankPinAngleOffsetDeg ?? 0) * Math.PI) / 180;
    const crankAngle = phaseRad + crankOffsetRad;
    const rodX = s.cylinderX + s.cylinderW * 0.5 + (s.rodXOffset ?? 0);
    const pinX = s.crankcaseCx + Math.sin(crankAngle) * s.crankRadius;
    const pinY = s.crankcaseCy - Math.cos(crankAngle) * s.crankRadius;
    const dx = rodX - pinX;
    const reach = Math.sqrt(Math.max(1, s.rodLength * s.rodLength - dx * dx));
    // reach — длина шатуна между центрами по вертикали: от шатунной шейки до поршневого пальца.
    const wristY = pinY - reach;
    const pistonY = wristY - (s.pistonPinH ?? s.pistonHeight);
    return { pistonY };
  }

  function getPistonStrokeBounds(s) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (let deg = 0; deg < 360; deg += 1) {
      const k = getKinematicsAtPhaseDeg(s, deg);
      minY = Math.min(minY, k.pistonY);
      maxY = Math.max(maxY, k.pistonY);
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
      minY = s.cylinderY + 52;
      maxY = minY + Math.max(120, s.cylinderH - 94);
    }
    if (maxY <= minY + 1) maxY = minY + Math.max(2, s.crankRadius * 2);
    return { minY, maxY };
  }

  const engineGeom = {
    purgePath: [],
    transferPath: [],
    transferHalfWidth: 15,
    intakePath: [],
    intakeHalfWidth: 18,
    intakeTop: 0,
    intakeBottom: 0,
    intakeLeft: 0,
    intakeRight: 0,
    exhaustPath: [],
    exhaustHalfWidth: 18,
    pistonMinY: 0,
    pistonTravel: 0
  };

  const intakeMouth = { x: -84, y: 536 };
  const intakePort = { x: 66, y: 536 };
  const exhaustPort = { x: 0, y: 0 };
  const exhaustBaseGeom = { topWallY: 0 };
  const staticWalls = [
    { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, thickness: 8 },
    { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, thickness: 8 },
    { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, thickness: 8 },
    { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, thickness: 8 }
  ];

  function rebuildExhaustGeometry() {
    // Те же формулы, что у серого контура и окна выпуска в main.js (getPassThroughOpenings),
    // иначе канал выпуска съезжает относительно окна.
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
    // Выход канала к трубе: канал расширяется вверх и вниз от окна (EXHAUST_DUCT).
    const flare = globalThis.GeometrySharedConfig.getExhaustDuctFlareSplitPx(Math.round(rightSpurCenterY + rightSpurHalfH) - Math.round(rightSpurCenterY - rightSpurHalfH), engineGeom.exhaustFlare);
    const outCenterY = rightSpurCenterY + 0.5 * (flare.down - flare.up);
    const outHalfH = rightSpurHalfH + 0.5 * flare.total;

    exhaustPort.x = rightWallX;
    exhaustPort.y = outCenterY;
    // Канал выпуска заканчивается там же, где нарисованный серый патрубок.
    const exhaustExitX = rightWallX + rightSpurW;
    engineGeom.exhaustPath = [
      { x: rightWallX, y: outCenterY },
      { x: exhaustExitX, y: outCenterY }
    ];

    // Внутренняя граница стенок (толщина 8) совпадает с кромками выхода канала к трубе.
    const outerBandHalf = outHalfH + 4;
    const topWallY = outCenterY - outerBandHalf;
    const bottomWallY = outCenterY + outerBandHalf;
    exhaustBaseGeom.topWallY = topWallY;
    staticWalls[0].a.x = rightWallX;
    staticWalls[0].a.y = topWallY;
    staticWalls[0].b.x = exhaustExitX;
    staticWalls[0].b.y = topWallY;
    staticWalls[1].a.x = rightWallX;
    staticWalls[1].a.y = bottomWallY;
    staticWalls[1].b.x = exhaustExitX;
    staticWalls[1].b.y = bottomWallY;
    staticWalls[2].a.x = rightWallX;
    staticWalls[2].a.y = topWallY;
    staticWalls[2].b.x = rightWallX;
    staticWalls[2].b.y = topWallY + 8;
    staticWalls[3].a.x = rightWallX;
    staticWalls[3].a.y = bottomWallY - 8;
    staticWalls[3].b.x = rightWallX;
    staticWalls[3].b.y = bottomWallY;
  }


  const REED_START_SHIFT_MUL = -2;
  const REED_START_SHIFT_STEP_PX = 18;
  const REED_START_BASE_OFFSET_FROM_PORT_X = -84;

  function updateIntakeGeometry() {
    const gasR = engineGeom.crankcaseRx + 6;
    const bridgeRadius = gasR - 6;
    const centerY = engineGeom.crankcaseCy + engineGeom.intakeOffsetY;
    const topY = centerY - engineGeom.intakeH * 0.5;
    const bottomY = centerY + engineGeom.intakeH * 0.5;
    const topLeftX = getCrankcaseGasLeftBoundaryX(topY, gasR - bridgeRadius);
    const bottomLeftX = getCrankcaseGasLeftBoundaryX(bottomY, gasR - bridgeRadius);
    const leftLimit = Math.min(topLeftX ?? engineGeom.crankcaseCx, bottomLeftX ?? engineGeom.crankcaseCx);
    const rightX = leftLimit - engineGeom.intakeW;
    engineGeom.intakeTop = topY + 2;
    engineGeom.intakeBottom = bottomY - 18;
    engineGeom.intakeRight = rightX - 1.5;
    engineGeom.intakeLeft = rightX - engineGeom.intakeW;
    const intakeMidY = centerY;
    engineGeom.intakePath = [
      { x: engineGeom.intakeLeft, y: intakeMidY },
      { x: engineGeom.intakeRight - 2, y: intakeMidY }
    ];
    intakePort.x = engineGeom.intakeRight - 2;
    intakePort.y = intakeMidY;
    intakeMouth.x = engineGeom.intakeLeft - 2;
    intakeMouth.y = intakeMidY;
  }

  function shiftAllY(dy) {
    if (!dy) return;
    exhaustPort.y += dy;
    intakeMouth.y += dy;
    intakePort.y += dy;
    engineGeom.cylinderY += dy;
    engineGeom.crankcaseCy += dy;
    engineGeom.pistonMinY += dy;
    engineGeom.intakeTop += dy;
    engineGeom.intakeBottom += dy;
    for (const pt of engineGeom.transferPath) pt.y += dy;
    for (const pt of engineGeom.purgePath) pt.y += dy;
    for (const pt of engineGeom.intakePath) pt.y += dy;
    for (const pt of engineGeom.exhaustPath) pt.y += dy;
    exhaustBaseGeom.topWallY += dy;
    for (const wall of staticWalls) {
      wall.a.y += dy;
      wall.b.y += dy;
    }
  }

  function shiftAll(shiftX) {
    if (!shiftX) return;
    exhaustPort.x += shiftX;
    intakeMouth.x += shiftX;
    intakePort.x += shiftX;
    engineGeom.cylinderX += shiftX;
    engineGeom.crankcaseCx += shiftX;
    for (const pt of engineGeom.transferPath) pt.x += shiftX;
    for (const pt of engineGeom.purgePath) pt.x += shiftX;
    for (const pt of engineGeom.intakePath) pt.x += shiftX;
    for (const pt of engineGeom.exhaustPath) pt.x += shiftX;
    engineGeom.intakeLeft += shiftX;
    engineGeom.intakeRight += shiftX;
    for (const wall of staticWalls) {
      wall.a.x += shiftX;
      wall.b.x += shiftX;
    }
  }

  function getCrankcaseGasLeftBoundaryX(y, radiusAdjust) {
    radiusAdjust = radiusAdjust ?? 0;
    const gasR = Math.max(6, engineGeom.crankcaseRx + 6 - radiusAdjust);
    const dy = y - engineGeom.crankcaseCy;
    if (Math.abs(dy) > gasR) return null;
    const span = Math.sqrt(Math.max(0, gasR * gasR - dy * dy));
    return engineGeom.crankcaseCx - span;
  }

  /**
   * Пересобирает engineGeom (и все производные: ход поршня, впуск, выпуск, перепуск) из
   * "сырой" геометрии. Объекты мутируются на месте — на них держат ссылки остальные модули.
   */
  function rebuildEngineGeometry(raw) {
    const g = globalThis.GeometrySharedConfig.normalizeGeometry(raw);
    for (const key of RAW_KEYS) engineGeom[key] = g[key];
    engineGeom.purgePath = buildPurgePath(g);
    engineGeom.transferPath = engineGeom.purgePath.map(pt => ({ x: pt.x, y: pt.y }));
    engineGeom.transferHalfWidth = engineGeom.purgeHalfWidth;
    const stroke = getPistonStrokeBounds(engineGeom);
    engineGeom.pistonMinY = stroke.minY;
    engineGeom.pistonTravel = Math.max(1, stroke.maxY - stroke.minY);
    updateIntakeGeometry();
    rebuildExhaustGeometry();
    shiftAll(ENGINE_SHIFT_X);
    shiftAllY(ENGINE_SHIFT_Y);
  }

  rebuildEngineGeometry(sharedGeometry);

  // Масштаб px → м фиксирован по геометрии по умолчанию (ход 54.5 мм у мотора 125 см³),
  // поэтому кубатура и степень сжатия меняются вместе с нарисованной геометрией.
  const DEFAULT_STROKE_PX = (() => {
    const d = globalThis.GeometrySharedConfig.normalizeGeometry(DEFAULT_GEOMETRY);
    const b = getPistonStrokeBounds(d);
    return Math.max(1, b.maxY - b.minY);
  })();

  globalThis.EngineModel = {
    engineGeom,
    exhaustPort,
    intakeMouth,
    intakePort,
    staticWalls,
    exhaustBaseGeom,
    ENGINE_SHIFT_X,
    ENGINE_SHIFT_Y,
    DEFAULT_STROKE_PX,
    rebuildEngineGeometry,
    getPistonStrokeBounds,
    REED_START_SHIFT_MUL,
    REED_START_SHIFT_STEP_PX,
    REED_START_BASE_OFFSET_FROM_PORT_X,
    getCrankcaseGasLeftBoundaryX,
    shiftAll
  };
})();

export const EngineModel = globalThis.EngineModel;
