import { REG } from "./registry.ts";
import { AUDIO_RPM_SHIFT, MASTER_VOLUME_BASE_GAIN, PARTICLE_SPECIES, PRESSURE_VISUAL_GAIN, applyDesktopViewTransform, applyMobileViewTransform, canvas, canvasWrap, closeMobileMenu, ctx, desktopView, engineAudio, exhaustBaseGeom, exhaustPort, getCrankcaseGasLeftBoundaryX, getKickStarterPivotPosition, getWorldFromClient, isMobileDevice, kickStarterBaseGeom, masterVolumeInput, mixtureParticles, mobileView, newRoarModeInput, normalizeParticleSpecies, rpmValueLabel, staticWalls, throttleBaseGeom, unifiedGrayHitCtx } from "./core.js";
import { EXHAUST_PORT_HALF_WIDTH, TRANSFER_BRIDGE_MM, TRANSFER_SIDE_DUCT_DEPTH_MM, angleToDegrees, clamp01, getGeometryMmPerPx, getPassThroughOpenings, getPistonY, getTransferPortLayout, getTransferWindowBounds, initEngineGeometry } from "./physics/engine-geometry.ts";
import { IDLE_SCREW_PERCENT_PER_TURN, KICK_LEG_GAIN, KICK_LEG_TORQUE_MAX, getIdleScrewTurns, getIdleThrottleBase, getThrottle, getThrottleHandleSpeed, kickDrive, kickStarterTorque, recordChamberRatioSample, updateKickStarter, updateThrottleHandle } from "./physics/controls.ts";
import { CHAMBER_RATIO_AVG_WINDOW_MS, CHAMBER_TOP_LEFT_CORNER_RADIUS, CHAMBER_TOP_RIGHT_CORNER_RADIUS, engine, engineGeom, kickStarter, throttleHandle } from "./physics/engine-state.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.getKickGeom = getKickGeom;
REG.getMasterVolumeGain = getMasterVolumeGain;
REG.getSceneWorldBounds = getSceneWorldBounds;
REG.fitMobileViewToScene = fitMobileViewToScene;

REG.updateStats = updateStats;

function getCanvasPos(event) {
  return getWorldFromClient(event.clientX, event.clientY);
}

/**
 * Геометрия кикстартера: в упрощённой модели — прежний рычаг у картера, в полной — вал
 * кикстартера YZ125 за сцеплением (transmission-render.js), рычаг назад-вверх.
 */
function getKickGeom() {
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return REG.getFullKickGeom();
  return {
    pivot: getKickStarterPivotPosition(),
    length: kickStarter.length,
    rest: kickStarter.restAngle,
    down: kickStarter.downAngle,
    hitR: 16
  };
}

function getKickLeverAngle() {
  const kg = REG.getKickGeom();
  return kg.rest + (kg.down - kg.rest) * kickStarter.press;
}

function getKickHandlePosition() {
  // Полная модель: педаль там, где она нарисована (рычаг складной).
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return REG.getYzKickPoints().pedal;
  const kg = REG.getKickGeom();
  const angle = getKickLeverAngle();
  return {
    x: kg.pivot.x + Math.cos(angle) * kg.length,
    y: kg.pivot.y + Math.sin(angle) * kg.length
  };
}

function isKickStarterHandleHit(x, y) {
  const h = getKickHandlePosition();
  return Math.hypot(x - h.x, y - h.y) <= REG.getKickGeom().hitR;
}


function getMasterVolumeGain() {
  const volumePercent = Math.max(0, Math.min(120, Number(masterVolumeInput.value)));
  return MASTER_VOLUME_BASE_GAIN * (volumePercent / 100);
}

function applyMasterVolume() {
  if (!engineAudio.masterGain || !engineAudio.ctx) return;
  const now = engineAudio.ctx.currentTime;
  engineAudio.masterGain.gain.setTargetAtTime(getMasterVolumeGain(), now, 0.03);
}

function applyParticleRadius() {
  REG.mixtureParticleRadius = 2.0;
  for (const p of mixtureParticles) p.radius = REG.mixtureParticleRadius;
}

 // ширина основного выпускного окна ≈0.71 диаметра (YZ125 ≈38 мм)

function isNewRoarModeEnabled() {
  return Boolean(newRoarModeInput && newRoarModeInput.checked);
}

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

function applyDeviceLayout() {
  document.body.classList.toggle("mobile-device", isMobileDevice);
  if (isMobileDevice) {
    const portrait = window.innerHeight >= window.innerWidth;
    // Руль и кнопки — отдельный слой внизу экрана (mobile-controls.js).
    if (typeof REG.layoutMobileControls === "function") REG.layoutMobileControls();
    // Large world map on mobile; user navigates it with pan + pinch zoom.
    canvas.width = 2400;
    canvas.height = portrait ? 1850 : 1300;
    kickStarter.length = portrait ? 98 : 92;
    kickStarter.pivotX = engineGeom.crankcaseCx + engineGeom.crankcaseRx + (portrait ? 8 : 12);
    kickStarter.pivotY = engineGeom.crankcaseCy + (portrait ? 14 : 16);
    throttleHandle.radius = throttleBaseGeom.radius;
    throttleHandle.pivotX = throttleBaseGeom.pivotX;
    throttleHandle.pivotY = throttleBaseGeom.pivotY;
    const focusX = engineGeom.crankcaseCx + 40;
    const focusY = engineGeom.crankcaseCy - 110;
    mobileView.scale = portrait ? 1.15 : 0.95;
    mobileView.tx = window.innerWidth * 0.48 - focusX * mobileView.scale;
    mobileView.ty = window.innerHeight * 0.58 - focusY * mobileView.scale;
    REG.fitMobileViewToScene();
    applyMobileViewTransform();
    return;
  }
  const wrapRect = canvasWrap.getBoundingClientRect();
  // Desktop uses a larger world map than the viewport so zoom/pan navigates inside it.
  // Мир: слева — коробка и резонатор, снизу — труба под днищем.
  canvas.width = Math.max(2400, Math.floor((wrapRect.width || 980) * 1.6));
  canvas.height = Math.max(1200, Math.floor((wrapRect.height || 620) * 1.6));
  const minScaleCover = Math.max(
    wrapRect.width / Math.max(1, canvas.width),
    wrapRect.height / Math.max(1, canvas.height)
  );
  desktopView.minScale = minScaleCover;
  desktopView.scale = Math.max(desktopView.minScale, 1.12);
  // Полная модель шире: коробка и кикстартер позади коленвала.
  const fullModel = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const focusX = engineGeom.crankcaseCx + (fullModel ? -90 : 20);
  const focusY = engineGeom.crankcaseCy - (fullModel ? 60 : 120);
  desktopView.tx = wrapRect.width * 0.5 - focusX * desktopView.scale;
  desktopView.ty = wrapRect.height * 0.58 - focusY * desktopView.scale;
  fitDesktopViewToScene();
  applyDesktopViewTransform();
  kickStarter.length = kickStarterBaseGeom.length;
  kickStarter.pivotX = kickStarterBaseGeom.pivotX;
  kickStarter.pivotY = kickStarterBaseGeom.pivotY;
  throttleHandle.radius = throttleBaseGeom.radius;
  throttleHandle.pivotX = throttleBaseGeom.pivotX;
  throttleHandle.pivotY = throttleBaseGeom.pivotY;
  closeMobileMenu();
}

/**
 * Габариты сцены в координатах мира: цилиндр с головкой, картеры с коробкой, карбюратор с баком,
 * резонатор. Заднюю звезду (цепь уходит далеко назад) не учитываем.
 */
function getSceneWorldBounds() {
  const pts = [];
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const c = Math.cos(tilt);
  const sn = Math.sin(tilt);
  const addLocal = (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    pts.push({ x: cx + dx * c - dy * sn, y: cy + dx * sn + dy * c });
  };
  const gx = engineGeom.cylinderX;
  const gy = engineGeom.cylinderY;
  // Цилиндр с рёбрами и головкой (рёбра выступают по бокам, головка — над зеркалом).
  addLocal(gx - 40, gy - 50);
  addLocal(gx + engineGeom.cylinderW + 40, gy - 50);
  addLocal(gx - 40, gy + engineGeom.cylinderH);
  addLocal(gx + engineGeom.cylinderW + 40, gy + engineGeom.cylinderH);
  const rCase = engineGeom.crankcaseRx + 30;
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    addLocal(cx + Math.cos(a) * rCase, cy + Math.sin(a) * rCase);
  }
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive() && typeof REG.getCasePieces === "function") {
    const pieces = REG.getCasePieces(REG.getTransmissionLayout());
    for (const poly of pieces.gearbox) for (const p of poly) addLocal(p.x, p.y);
  }
  if (typeof REG.getCarbLayout === "function") {
    const lay = REG.getCarbLayout();
    // Бак с карбюратором рисуются без наклона.
    pts.push({ x: lay.tank.x0 - 10, y: lay.tank.y0 - 10 }, { x: lay.bowl.x1, y: lay.bowl.y1 + 10 });
  }
  if (typeof REG.buildExhaustPipeRoute === "function") {
    const R = REG.buildExhaustPipeRoute();
    const pad = 0.5 * 75 * (typeof REG.getExhaustPxPerMm === "function" ? REG.getExhaustPxPerMm() : 2);
    for (let i = 0; i < R.n; i += 4) {
      addLocal(R.x[i] - pad, R.y[i] - pad);
      addLocal(R.x[i] + pad, R.y[i] + pad);
    }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/**
 * Телефон: стартовый вид — двигатель целиком между кнопкой меню и рулём внизу.
 * Резонатор и коробка могут уйти за край — сцену листают пальцем и зумят щипком.
 */
function fitMobileViewToScene() {
  let b = null;
  try {
    b = REG.getSceneWorldBounds();
  } catch {
    b = null;
  }
  if (!b) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const landscape = W > H;
  // Сверху — счётчик оборотов и кнопки; в альбомной они по углам, мотор встаёт между ними.
  const topReserve = landscape ? 6 : 64;
  const bottomReserve = (typeof REG.getMobileControlsHeight === "function" ? REG.getMobileControlsHeight() : 0) + (landscape ? 2 : 8);
  const margin = landscape ? 120 : 8;
  const availW = Math.max(120, W - 2 * margin);
  const availH = Math.max(120, H - topReserve - bottomReserve);
  // Главное — сам мотор (цилиндр, картер, карбюратор); резонатор — сколько влезет.
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const full = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const core = {
    x0: Math.max(b.x0, cx - (full ? 420 : 300)),
    x1: Math.min(b.x1, cx + 330),
    y0: b.y0,
    y1: Math.min(b.y1, cy + engineGeom.crankcaseRx + (full ? 140 : 60))
  };
  const fit = Math.min(availW / Math.max(1, core.x1 - core.x0), availH / Math.max(1, core.y1 - core.y0));
  // Холст с запасом: вся сцена плюс поля, чтобы её можно было долистать до края и из-под руля.
  const fitScale = Math.max(0.15, fit);
  canvas.width = Math.max(canvas.width, Math.ceil(b.x1 + 300), Math.ceil(0.5 * (core.x0 + core.x1) + (W * 0.5 + 40) / fitScale));
  canvas.height = Math.max(canvas.height, Math.ceil(b.y1 + 300 + bottomReserve / fitScale));
  const cover = Math.max(W / canvas.width, H / canvas.height);
  mobileView.minScale = Math.max(cover, Math.min(0.45, fit * 0.6));
  mobileView.maxScale = Math.max(1.8, fit * 3);
  mobileView.scale = Math.max(mobileView.minScale, Math.min(mobileView.maxScale, fit));
  mobileView.tx = W * 0.5 - 0.5 * (core.x0 + core.x1) * mobileView.scale;
  mobileView.ty = topReserve + availH * 0.5 - 0.5 * (core.y0 + core.y1) * mobileView.scale;
}

/** Стартовый вид: вся сцена помещается в окно (сверху — место под руль). */
function fitDesktopViewToScene() {
  if (isMobileDevice) return;
  let b = null;
  try {
    b = REG.getSceneWorldBounds();
  } catch {
    b = null;
  }
  if (!b) return;
  const wrapRect = canvasWrap.getBoundingClientRect();
  const W = wrapRect.width || 980;
  const H = wrapRect.height || 620;
  const topReserve = 96;   // руль в левом верхнем углу
  const margin = 18;
  const availW = Math.max(200, W - 2 * margin);
  const availH = Math.max(200, H - topReserve - margin);
  const bw = Math.max(1, b.x1 - b.x0);
  const bh = Math.max(1, b.y1 - b.y0);
  const fit = Math.min(availW / bw, availH / bh);
  // Сцена должна поместиться и при минимальном зуме: если мир мал — увеличиваем холст.
  if (fit < desktopView.minScale) {
    const need = W / fit;
    canvas.width = Math.max(canvas.width, Math.ceil(need * 1.05));
    canvas.height = Math.max(canvas.height, Math.ceil((H / fit) * 1.05));
    desktopView.minScale = Math.max(W / canvas.width, H / canvas.height);
  }
  desktopView.scale = Math.max(desktopView.minScale, Math.min(desktopView.maxScale, fit));
  const midX = 0.5 * (b.x0 + b.x1);
  const midY = 0.5 * (b.y0 + b.y1);
  desktopView.tx = W * 0.5 - midX * desktopView.scale;
  desktopView.ty = topReserve + availH * 0.5 - midY * desktopView.scale;
}

// Звук двигателя — js/app/audio/engine-sound.js (синтез из физической модели).

function getThrottleHandlePosition() {
  const rect = canvasWrap.getBoundingClientRect();
  const screenX = rect.left + 40;     // левый верхний угол экрана
  const screenY = rect.top + 42;
  return getWorldFromClient(screenX, screenY);
}

function isThrottleHandleHit(x, y) {
  return REG.getHandlebarHit(x, y) === "throttle";
}


function getKickPressFromPointer(x, y) {
  const kg = REG.getKickGeom();
  let angle = Math.atan2(y - kg.pivot.y, x - kg.pivot.x);
  // Угол относительно положения покоя в (−π, π]: рычаг YZ проходит через «назад» (±180°).
  let rel = angle - kg.rest;
  rel = rel - Math.PI * 2 * Math.round(rel / (Math.PI * 2));
  return clamp01(rel / (kg.down - kg.rest));
}

function updateKickStarterDrag(x, y, nowMs) {
  const press = getKickPressFromPointer(x, y);
  // Полная модель (YZ): пока складная педаль не откинута, рычаг не толкнуть — нога соскальзывает.
  if (isKickPedalFolded()) {
    kickStarter.press = 0;
    kickStarter.lastPress = press;
    kickStarter.lastMoveTime = nowMs;
    return;
  }
  const dt = Math.max(0.001, (nowMs - kickStarter.lastMoveTime) / 1000);
  const deltaPress = press - kickStarter.lastPress;
  const pressSpeed = deltaPress / dt;
  kickStarter.press = press;
  if (deltaPress > 0.002) {
    // Нога толкает педаль: ход педали и её скорость передаются валу через храповик (kickDrive).
    const speedNorm = clamp01((pressSpeed - 1.3) / 6.8);
    addKickStroke(deltaPress * KICK_PEDAL_SWING_RAD, pressSpeed * KICK_PEDAL_SWING_RAD);
    kickStarter.flash = Math.max(kickStarter.flash, 0.16 + speedNorm * 0.65);
  }
  kickStarter.lastPress = press;
  kickStarter.lastMoveTime = nowMs;
}

/*
 * Кикстартер как механизм: педаль через сектор и шестерни (≈1 : 10.6) и храповик крутит
 * коленвал. Полный ход педали ≈1.6 рад (≈92°) — это ≈2.7 оборота вала. Нога давит до ~1000 Н
 * на плече 0.25 м (≈21 Н·м на валу с КПД 0.9) и не быстрее ~9 рад/с: сильный удар крутит вал
 * до 700–900 об/мин, а компрессия и трение тормозят — всё это в моменте на валу (gas-model.js).
 * Храповик передаёт момент только вперёд: завёлся мотор и обогнал педаль — нога «проваливается».
 */
const KICK_PEDAL_SWING_RAD = 1.6;
const KICK_GEAR_RATIO = 10.6;
     // Н·м на коленвале
const KICK_PEDAL_SPEED_MAX = 9;               // Н·м на рад/с недогона: нога «держит» скорость педали
const KICK_STROKE_MAX_S = 0.7;      
/** Добавить ход педали pedalRad (рад) при её скорости pedalSpeed (рад/с). */
function addKickStroke(pedalRad, pedalSpeed) {
  const full = KICK_PEDAL_SWING_RAD * KICK_GEAR_RATIO;
  kickDrive.budget = Math.min(full, kickDrive.budget + Math.max(0, pedalRad) * KICK_GEAR_RATIO);
  kickDrive.omegaT = Math.min(KICK_PEDAL_SPEED_MAX, Math.max(0, pedalSpeed)) * KICK_GEAR_RATIO;
  kickDrive.tLeft = KICK_STROKE_MAX_S;
}


function releaseKickStarterHold() {
  kickStarter.isHolding = false;
}


/** true — в полной модели педаль ещё сложена (кикнуть нельзя). */
function isKickPedalFolded() {
  if (typeof REG.isFullDrivetrainActive !== "function" || !REG.isFullDrivetrainActive()) return false;
  return (kickStarter.unfold || 0) < 0.7;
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
  const dome = REG.getCylinderSectionGeom().crownHeightPx;
  const top = pistonY - dome - radiusPad;
  const bottom = pistonY + engineGeom.pistonHeight + radiusPad;
  const width = Math.max(6, right - left);
  const concavity = Math.max(0, Math.min(engineGeom.pistonHeight * 0.42, width * 0.28, 22));
  return { left, right, top, bottom, concavity, crownY: pistonY, pad: radiusPad };
}

/** Верх днища над точкой x для границ поршня (купол), с запасом pad. */
function getPistonSolidTopYAtX(x, pistonSolid) {
  return REG.getPistonCrownTopY(x, pistonSolid.crownY) - pistonSolid.pad;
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
  if (!REG.unifiedGrayPath) {
    REG.unifiedGrayPath = buildUnifiedGrayPath();
  }
  return Boolean(unifiedGrayHitCtx && unifiedGrayHitCtx.isPointInPath(REG.unifiedGrayPath, x, y));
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

function drawReedValve() {
  const g = getReedCageGeometry();
  const lift = Math.max(0, Math.min(1, REG.gasModel.reed.x)) * g.maxLiftPx;
  const seatLen = Math.hypot(g.length, g.halfH);
  // Лепесток короче седла: конец не доходит до носа, чтобы было куда открываться.
  const petalLen = seatLen * 0.9;
  const N = 18;
  for (const side of [-1, 1]) {
    // side −1 — верхняя грань, +1 — нижняя.
    const rootX = g.baseX;
    const rootY = g.midY + side * g.halfH;
    const ux = g.length / seatLen;
    const uy = (-side * g.halfH) / seatLen;
    // Наружная нормаль к грани (от оси пакета).
    let nx = -uy;
    let ny = ux;
    if (ny * side < 0) { nx = -nx; ny = -ny; }

    // Ограничитель хода: стальная пластина над лепестком, изогнута с запасом над крайним положением.
    ctx.beginPath();
    for (let i = 0; i <= N; i += 1) {
      const xi = i / N;
      const s = xi * petalLen * 0.97;
      const w = reedPetalShape(xi) * (g.maxLiftPx + 2.5) + 2.5;
      const x = rootX + ux * s + nx * w;
      const y = rootY + uy * s + ny * w;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#8fa3bf";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.stroke();

    // Седло пакета (каркас с резиновым покрытием).
    ctx.beginPath();
    ctx.moveTo(rootX, rootY);
    ctx.lineTo(g.noseX, g.midY);
    ctx.strokeStyle = "#3a4250";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.stroke();

    // Лепесток (стеклотекстолит): прижат у основания, конец поднимается на lift.
    // Сколотый/отломанный лепесток короче (wear.js).
    const petalFrac = typeof REG.getWearReedPetalFraction === "function" ? REG.getWearReedPetalFraction(side) : 1;
    ctx.beginPath();
    for (let i = 0; i <= N; i += 1) {
      const xi = (i / N) * petalFrac;
      const s = xi * petalLen;
      const w = reedPetalShape(xi) * lift + 2.2;
      const x = rootX + ux * s + nx * w;
      const y = rootY + uy * s + ny * w;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#e9d48f";
    ctx.lineWidth = 1.8;
    ctx.lineCap = "butt";
    ctx.stroke();

    // Винт, прижимающий лепесток и ограничитель к пакету.
    ctx.beginPath();
    ctx.arc(rootX + ux * 4 + nx * 3, rootY + uy * 4 + ny * 3, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = "#c3cfdf";
    ctx.fill();
  }
  // Нос пакета.
  ctx.beginPath();
  ctx.arc(g.noseX, g.midY, 2.6, 0, Math.PI * 2);
  ctx.fillStyle = "#3a4250";
  ctx.fill();
  // Фланец с прокладкой между карбюратором и пакетом.
  ctx.fillStyle = "#4b5566";
  ctx.fillRect(g.baseX - 1.5, g.top - 4, 3, g.bottom - g.top + 8);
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
  const sec = REG.getCylinderSectionGeom();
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

/**
 * Карта давления: каждая область газа (впуск, картер, цилиндр, выпуск) залита сплошным цветом
 * по своему давлению из 0D-модели — по настоящим контурам полостей, без клеток сетки.
 * Границы областей те же, что у поля течения (classifyFlowRegionAt): зеркало цилиндра, кромка поршня,
 * лепестковый пакет; поршень и щёки коленвала вырезаются. Рисуется в отдельный слой, чтобы
 * области не накладывались друг на друга полупрозрачностью.
 */
let pressureLayer = null;
function drawPressureField() {
  if (!REG.gasModel.initialized || !REG.gasModel.vol) return;
  if (!REG.unifiedGrayPath) REG.unifiedGrayPath = buildUnifiedGrayPath();
  const vol = REG.gasModel.vol;
  const colorOf = (p) => {
    const g = p / REG.P_AMB - 1;
    if (Math.abs(g) < 0.006) return null;
    const alpha = Math.min(0.88, 0.08 + Math.abs(g) * 0.46 * PRESSURE_VISUAL_GAIN);
    return g > 0 ? `rgba(255, 72, 58, ${alpha})` : `rgba(58, 132, 255, ${alpha})`;
  };
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  if (!pressureLayer || pressureLayer.width !== W || pressureLayer.height !== H) {
    pressureLayer = document.createElement("canvas");
    pressureLayer.width = W;
    pressureLayer.height = H;
  }
  const g = pressureLayer.getContext("2d");
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, W, H);
  g.setTransform(ctx.getTransform());
  const BIG = 1e5;
  // Область = пересечение клипов; закрашенное раньше под ней стирается (последняя область главнее).
  const paint = (clips, color) => {
    g.save();
    for (const clip of clips) {
      g.beginPath();
      clip();
      g.clip();
    }
    g.clearRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    if (color) {
      g.fillStyle = color;
      g.fillRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    }
    g.restore();
  };
  const rect = (x0, y0, x1, y1) => () => g.rect(x0, y0, x1 - x0, y1 - y0);
  const clipGray = (extra) => {
    g.save();
    g.clip(REG.unifiedGrayPath);
    if (extra) {
      g.beginPath();
      extra();
      g.clip();
    }
    g.clearRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
  };
  const fillHere = (color) => {
    if (color) {
      g.fillStyle = color;
      g.fillRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    }
    g.restore();
  };
  const cIntake = colorOf(vol.intake.p);
  const cCrank = colorOf(vol.crank.p);
  const cCyl = colorOf(vol.cyl.p);
  const cExhaust = colorOf(vol.exhaust.p);
  const runner = REG.getIntakeRunnerBounds();
  const pipe = REG.getExhaustPipeBounds();
  const pistonY = getPistonY();
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = engineGeom.cylinderX + engineGeom.cylinderW - 16;
  const boreBottom = engineGeom.cylinderY + 18 + engineGeom.cylinderH - 56;

  // Патрубок впуска за золотником и выпускной канал до трубы (вне серого контура).
  paint([rect(runner.left, runner.top, runner.right, runner.bottom)], cIntake);
  paint([rect(pipe.startX, pipe.top, pipe.exitX, pipe.bottom)], cExhaust);
  // Внутри серого контура: картер → цилиндр над поршнем → выпускной патрубок → лепестковый пакет.
  clipGray(null);
  fillHere(cCrank);
  clipGray(rect(boreLeft, -BIG, BIG, pistonY));
  fillHere(cCyl);
  clipGray(rect(boreRight, -BIG, BIG, boreBottom));
  fillHere(cExhaust);
  // Окно выпуска занимает дугу зеркала: в проекции оно начинается внутри цилиндра (x = ось + R·cos α).
  {
    const exw = REG.getCylinderSectionGeom().exhaust;
    clipGray(rect(exw.winX0, exw.top, boreRight, exw.bottom));
    fillHere(cExhaust);
  }
  {
    const rg = getReedCageGeometry();
    clipGray(() => {
      g.moveTo(rg.baseX, rg.midY - rg.halfH);
      g.lineTo(rg.noseX, rg.midY);
      g.lineTo(rg.baseX, rg.midY + rg.halfH);
      g.closePath();
    });
    fillHere(cIntake);
  }
  // Твёрдые детали: поршень (с вогнутой юбкой) и щёки коленвала.
  g.save();
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = "#000";
  const ps = getPistonSolidBounds(pistonY, 0);
  g.beginPath();
  g.moveTo(ps.left, pistonY);
  for (let i = 1; i <= 12; i += 1) {
    const x = ps.left + ((ps.right - ps.left) * i) / 12;
    g.lineTo(x, REG.getPistonCrownTopY(x, pistonY));
  }
  g.lineTo(ps.right, ps.bottom);
  g.quadraticCurveTo((ps.left + ps.right) * 0.5, ps.bottom - 2 * ps.concavity, ps.left, ps.bottom);
  g.closePath();
  const asmMask = typeof REG.flowField !== "undefined" ? REG.flowField.asmMask : null;
  if (!asmMask || asmMask.pistonGuided) g.fill();
  if (!asmMask || !asmMask.noCrank) {
    g.beginPath();
    g.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, Math.max(8, engineGeom.crankRadius - 6), 0, Math.PI * 2);
    g.fill();
  }
  // Снятые головка / цилиндр: там, где они были, газа больше нет — атмосфера.
  if (asmMask && (asmMask.noHead || asmMask.noCylinder)) {
    const r = REG.getIntakeRunnerBounds();
    g.beginPath();
    g.rect(-BIG, -BIG, 2 * BIG, BIG + (asmMask.noCylinder ? asmMask.deckY : asmMask.jointY));
    if (asmMask.noCylinder) g.rect(r.left - 40, r.top - 4, r.right - r.left + 80, r.bottom - r.top + 8);
    g.fill("evenodd");
  }
  g.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(pressureLayer, 0, 0);
  ctx.restore();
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

function currentPhaseName(angleDeg) {
  const exOpen = isExhaustOpen(angleDeg);
  const trOpen = isTransferOpen(angleDeg);
  if (exOpen && trOpen) return "Продувка";
  if (exOpen) return angleDeg < 180 ? "Выпуск (свободный выхлоп)" : "Дозарядка / выброс";
  if (REG.gasModel.burn.active) return "Горение";
  if (angleDeg < 180) return "Рабочий ход";
  return "Сжатие";
}


function getAirFuelRatioFromCounts(airCount, fuelCount) {
  if (fuelCount <= 0) return Infinity;
  return airCount / fuelCount;
}


function getAverageChamberAirFuelRatio(currentTimeMs) {
  const minTimeMs = currentTimeMs - CHAMBER_RATIO_AVG_WINDOW_MS;
  while (engine.chamberRatioSamples.length > 0 && engine.chamberRatioSamples[0].timeMs < minTimeMs) {
    engine.chamberRatioSamples.shift();
  }
  if (engine.chamberRatioSamples.length === 0) return null;
  const sum = engine.chamberRatioSamples.reduce((acc, sample) => acc + sample.ratio, 0);
  return sum / engine.chamberRatioSamples.length;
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

function getShiftedAudioRpm(rpm) {
  return Math.max(0, Math.min(11000, rpm + AUDIO_RPM_SHIFT));
}

/** Фон (градиент и сетка) статичен: рисуем его один раз в отдельный холст и потом только копируем. */
const backgroundCache = { canvas: null, w: 0, h: 0 };

function renderBackgroundCache() {
  const w = canvas.width;
  const h = canvas.height;
  const bg = backgroundCache.canvas || (backgroundCache.canvas = document.createElement("canvas"));
  bg.width = w;
  bg.height = h;
  const c = bg.getContext("2d");
  const grad = c.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, "#121b2a");
  grad.addColorStop(1, "#0b1321");
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);
  c.strokeStyle = "rgba(111, 154, 210, 0.12)";
  c.lineWidth = 1;
  for (let x = 0; x <= w; x += 40) {
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x, h);
    c.stroke();
  }
  for (let y = 0; y <= h; y += 40) {
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
  backgroundCache.w = w;
  backgroundCache.h = h;
}

function drawBackground() {
  if (!backgroundCache.canvas || backgroundCache.w !== canvas.width || backgroundCache.h !== canvas.height) {
    renderBackgroundCache();
  }
  // Фон непрозрачный — очищать холст под ним не нужно.
  ctx.drawImage(backgroundCache.canvas, 0, 0);
}

/**
 * Боковые перепускные окна (A — главные, B — вспомогательные) на задней половине зеркала,
 * видимой в разрезе. Канал за стенкой — пунктиром (скрытые линии). Пока окно открыто и газ идёт
 * в цилиндр, из окна видна стрелка струи в проекции на плоскость рисунка.
 */
function drawSideTransferPorts(skirtBottomY) {
  const layout = getTransferPortLayout();
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = boreLeft + engineGeom.cylinderW - 32;
  const ducts = REG.gasModel.initialized ? REG.gasModel.trDucts : [];
  const pistonY = getPistonY();
  ctx.save();
  for (let i = 0; i < layout.ports.length; i += 1) {
    const p = layout.ports[i];
    if (p.inPlane || p.halfWPx < 1) continue;
    const x0 = Math.max(boreLeft + 1, p.x - p.halfWPx);
    const x1 = Math.min(boreRight - 1, p.x + p.halfWPx);
    if (x1 - x0 < 1) continue;
    const h = p.bottom - p.top;
    // Канал за стенкой: от окна вниз к картеру.
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(170, 196, 226, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, p.top);
    ctx.lineTo(x0 - 3, skirtBottomY + 14);
    ctx.moveTo(x1, p.top);
    ctx.lineTo(x1 + 3, skirtBottomY + 14);
    ctx.stroke();
    ctx.setLineDash([]);
    // Окно — углубление в стенке: тёмное, со светлой нижней кромкой (свет сверху).
    const grad = ctx.createLinearGradient(0, p.top, 0, p.bottom);
    grad.addColorStop(0, "#262c35");
    grad.addColorStop(1, "#353d48");
    ctx.fillStyle = grad;
    ctx.beginPath();
    REG.roundRectPath(x0, p.top, x1 - x0, h, Math.min(3, 0.25 * (x1 - x0)));
    ctx.fill();
    ctx.strokeStyle = "rgba(150, 170, 196, 0.55)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // Подпись окна мелко, у верхней кромки.
    ctx.fillStyle = "rgba(200, 214, 232, 0.55)";
    ctx.font = "8px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(p.key, 0.5 * (x0 + x1), p.top - 1);
    // Струя: только пока окно открыто поршнем и газ идёт в цилиндр.
    const d = ducts[i];
    const open = pistonY > p.top + 0.5;
    const flow = d && open ? d.mdot : 0;
    if (flow > 1e-4) {
      const k = Math.min(1, flow / 0.06);
      const theta = ((p.azDeg + 180 - p.aimDeg) * Math.PI) / 180;
      const up = (p.upDeg * Math.PI) / 180;
      const jx = Math.cos(theta) * Math.cos(up);
      const jy = -Math.sin(up);
      const n = Math.hypot(jx, jy) || 1;
      const len = 10 + 26 * k;
      const ax = 0.5 * (x0 + x1);
      const ay = Math.min(pistonY - 3, 0.5 * (p.top + Math.min(p.bottom, pistonY)));
      const bx = ax + (jx / n) * len;
      const by = ay + (jy / n) * len;
      ctx.strokeStyle = `rgba(120, 236, 170, ${0.25 + 0.55 * k})`;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      const ang = Math.atan2(by - ay, bx - ax);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - 5 * Math.cos(ang - 0.45), by - 5 * Math.sin(ang - 0.45));
      ctx.lineTo(bx - 5 * Math.cos(ang + 0.45), by - 5 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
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

/**
 * Двигатель в разрезе. Корпус — три отливки (картер, цилиндр, головка), поверх — свеча, поршень,
 * коленвал и шатун. Собранный мотор рисуется одним проходом; при разборке (engine-assembly.js)
 * каждая отливка рисуется отдельно по своему стыку, снятые детали — на верстаке.
 */
function drawEngine(angleDeg) {
  void angleDeg;
  const pistonY = getPistonY();
  const g = getEngineBodyGeom();
  const asm = typeof REG.isAssemblyPartInPlace === "function";
  const placed = (id) => !asm || REG.isAssemblyPartInPlace(id);
  const intact = !asm || REG.isEngineAssemblyIntact();
  // Снимаемая деталь, пока она у мотора, рисуется в своём слое (engine-assembly.js).
  const moving = (id) => asm && REG.drawAsmPartInEngine(id);

  if (intact) {
    REG.drawEngineBodyStack(g);
  } else {
    // Левая половина картера — основа: в ней лежит вал. Отливка картера в разрезе — она;
    // без правой половины видно её изнутри (прокладка, подшипник, сальник).
    if (placed("caseLeft")) {
      REG.drawEngineBodyLayer("caseHalf", g, true);
      REG.drawOpenCaseOverlay(g);
    } else moving("caseLeft");
    for (const id of ["cylinder", "head"]) {
      if (placed(id)) REG.drawEngineBodyLayer(id, g, true);
      else moving(id);
    }
  }
  // Свеча стоит в головке.
  if (placed("head") && placed("plug")) REG.drawSparkPlugPart(g);
  else if (placed("head")) {
    REG.drawSparkPlugHole(g);
    moving("plug");
  }
  // Износ цилиндра, прокладки, свечи, сальников (wear-effects.js).
  if (placed("head") && placed("cylinder")) REG.drawWearEngineOverlay(g.sparkX, g.apexY);
  if (asm) {
    // Гайки, болты, пружины, стопор поршня — в движении; забоины от шатуна на кромке картера.
    REG.drawAssemblyFasteners();
    if (!placed("cylinder")) REG.drawFreeRodNicks();
  }

  // Шатун без поршня/цилиндра болтается на шейке (assembly-physics.js).
  const aVis = engine.crankAngle + REG.getCrankAngleOffsetRad();
  const rodFree = asm && placed("crank") && placed("rod");
  if (rodFree) REG.updateFreeRod(aVis);
  const guided = !rodFree || REG.freeRod.mode === "guided";
  if (placed("piston")) {
    if (guided) REG.drawPistonPart(pistonY);
    else REG.drawPistonOnFreeRod(aVis);
    if (placed("cylinder")) REG.drawScuffAndSeizure(g);
  } else moving("piston");
  // Коленвал, шатун, пальцы; при обрыве — обломки и осколки (crank-render.js).
  if (placed("crank")) REG.drawCrankAndRod(pistonY, { rod: placed("rod"), piston: placed("piston"), rodChi: guided ? undefined : REG.freeRod.chi });
  else moving("crank");
  if (asm) REG.drawFreeRodFx();

  // Вспышка искры — перед зеркалом и поршнем.
  if (engine.sparkFlash > 0.01 && placed("head") && placed("plug")) {
    const flash = Math.max(0, Math.min(2.0, engine.sparkFlash));
    const radius = 4 + flash * 10;
    const alpha = Math.min(0.95, 0.16 + flash * 0.5);
    const fy = g.apexY + 4;
    ctx.beginPath();
    ctx.arc(g.sparkX, fy, radius, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 190, 95, ${alpha})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(g.sparkX, fy, radius * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 242, 186, ${Math.min(0.9, alpha + 0.2)})`;
    ctx.fill();
  }
}

function drawStaticExhaust() {
  const heat = Math.max(0, Math.min(1, (engine.portWavePressure + 0.2) / 2.2));
  const r = Math.round(95 + 120 * heat);
  const g = Math.round(126 - 54 * heat);
  const b = Math.round(168 - 78 * heat);
  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.72)`;
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  for (const wall of staticWalls) {
    ctx.beginPath();
    ctx.moveTo(wall.a.x, wall.a.y);
    ctx.lineTo(wall.b.x, wall.b.y);
    ctx.stroke();
  }
}

// Коэффициент избытка топлива φ = 14.7·f/a по областям (1 — стехиометрия).
// Пределы воспламенения те же, что в gas-model: 0.55 < φ < 1.9.
function getRegionMixturePhi() {
  const phis = [1, 1, 1, 1, 1];
  const keys = REG.flowField && REG.flowField.regionVolumeKey;
  if (!keys || !REG.gasModel || !REG.gasModel.vol) return phis;
  for (let r = 1; r <= 4; r += 1) {
    const v = REG.gasModel.vol[keys[r]];
    if (!v || v.a <= 1e-12) continue;
    phis[r] = Math.max(0, (REG.AFR_STOICH * v.f) / v.a);
  }
  return phis;
}

// Цвет свежего заряда по φ: голубой (не горит, бедно) → зелёный (норма) →
// жёлтый (богато) → оливково-бурый (перелив, не горит). Оранжевый занят выхлопом.
const MIXTURE_COLOR_STOPS = [
  { phi: 0.0, c: [185, 205, 230] },
  { phi: 0.55, c: [150, 222, 220] },
  { phi: 1.0, c: [105, 245, 160] },
  { phi: 1.9, c: [240, 232, 90] },
  { phi: 3.0, c: [150, 135, 55] }
];

function getMixtureColor(phi) {
  const stops = MIXTURE_COLOR_STOPS;
  if (phi <= stops[0].phi) return stops[0].c;
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    if (phi <= b.phi) {
      const t = (phi - a.phi) / (b.phi - a.phi);
      return [0, 1, 2].map((k) => Math.round(a.c[k] + (b.c[k] - a.c[k]) * t));
    }
  }
  return stops[stops.length - 1].c;
}

// Цвет выхлопа по температуре, К: бело-жёлтое пламя → оранжевое → тёмно-красное →
// дым (тёмно-серый горячий → светло-серый остывший). Ниже EXHAUST_GLOW_T газ не светится.
const EXHAUST_GLOW_T = 900;
const EXHAUST_COLOR_STOPS = [
  { T: 350, c: [170, 172, 178] },
  { T: 650, c: [118, 112, 110] },
  { T: 900, c: [150, 62, 40] },
  { T: 1200, c: [240, 105, 35] },
  { T: 1700, c: [255, 175, 70] },
  { T: 2400, c: [255, 240, 190] }
];

function getExhaustColor(T) {
  const stops = EXHAUST_COLOR_STOPS;
  if (T <= stops[0].T) return stops[0].c;
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    if (T <= b.T) {
      const t = (T - a.T) / (b.T - a.T);
      return [0, 1, 2].map((k) => Math.round(a.c[k] + (b.c[k] - a.c[k]) * t));
    }
  }
  return stops[stops.length - 1].c;
}

function drawMixtureParticles() {
  const pistonY = getPistonY();
  const mixturePhi = getRegionMixturePhi();
  // Вид «целиком»: внутренности закрыты, видно только выхлоп в атмосфере.
  const exterior = typeof REG.isExteriorView === "function" && REG.isExteriorView();
  for (const p of mixtureParticles) {
    // Снаружи свежий заряд (воздух, пары бензина) не виден — только дым выхлопа в атмосфере.
    // Исключение — смесь, бьющая из отверстия свечи / раскрытого мотора (разборка).
    if (exterior && (!p.free || (p.species !== PARTICLE_SPECIES.EXHAUST && !p.vent))) continue;
    normalizeParticleSpecies(p);
    const alpha = Math.max(0.16, 1 - p.life / p.ttl);
    const hasBurnFlash = p.burnFlashTtl > 0 && p.burnFlashLife < p.burnFlashTtl;
    const burnFlashNorm = hasBurnFlash
      ? Math.max(0, Math.min(1, p.burnFlashLife / Math.max(0.0001, p.burnFlashTtl)))
      : 1;
    if (p.species !== PARTICLE_SPECIES.EXHAUST) {
      // Свежий заряд окрашен по составу (см. getMixtureColor).
      // Улетевшие в атмосферу хранят последний цвет.
      if (!p.free && p.flowRegion) {
        const target = mixturePhi[p.flowRegion];
        p.mixPhi = p.mixPhi === undefined ? target : p.mixPhi + (target - p.mixPhi) * 0.25;
      }
      const phi = p.mixPhi === undefined ? 1 : p.mixPhi;
      const [cr, cg, cb] = getMixtureColor(phi);
      // Воздух без топлива — бледнее; всё, что содержит топливо, — полной яркости.
      const fuelVis = Math.max(0, Math.min(1, phi / 0.55));
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha * (0.5 + 0.22 * fuelVis)})`;
    } else {
      // Выхлоп: цвет по температуре газа частицы — огонь (раскалённый газ светится) → дым.
      const T = p.gasT === undefined ? 1000 : p.gasT;
      const [er, eg, eb] = getExhaustColor(T);
      const glow = Math.max(0, Math.min(1, (T - EXHAUST_GLOW_T) / 900));
      const flash = hasBurnFlash ? 1 - burnFlashNorm : 0;
      if (glow > 0 || flash > 0) {
        // Пламя: аддитивный ореол + яркое ядро.
        const k = Math.max(glow, flash);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * (1.4 + 1.1 * k), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${er}, ${Math.round(eg * 0.7)}, ${Math.round(eb * 0.5)}, ${alpha * 0.28 * k})`;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * (1 + 0.25 * k), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${er}, ${eg}, ${eb}, ${Math.min(1, alpha * (0.75 + 0.25 * k))})`;
        ctx.fill();
        continue;
      }
      // Дым: в атмосфере расплывается и тает.
      const spread = p.free ? 1 + 1.3 * Math.min(1, p.life / Math.max(0.001, p.ttl)) : 1.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius * spread, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${er}, ${eg}, ${eb}, ${alpha * (p.free ? 0.45 : 0.62)})`;
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
    ctx.fill();
  }

  if (exterior) return;
  const asmMask = typeof REG.flowField !== "undefined" ? REG.flowField.asmMask : null;
  if (asmMask && (asmMask.noCylinder || asmMask.noHead || !asmMask.pistonGuided)) return;
  // Light highlight shows what portion is trapped above piston before spark.
  ctx.fillStyle = "rgba(140, 255, 190, 0.06)";
  const boreTop = engineGeom.cylinderY + 50;
  ctx.fillRect(
    engineGeom.cylinderX + 16,
    boreTop,
    engineGeom.cylinderW - 32,
    Math.max(0, pistonY - boreTop)
  );
}


function drawKickStarter() {
  // Электростартер включён — кикстартера нет, на его месте мотор стартера.
  if (typeof REG.isElectricStarterEnabled === "function" && REG.isElectricStarterEnabled()) {
    REG.drawElectricStarterMotor();
    return;
  }
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) {
    REG.drawYzKickStarter();
    return;
  }
  const pivot = getKickStarterPivotPosition();
  const h = getKickHandlePosition();
  const glow = kickStarter.flash;
  const leverWidth = 7;

  ctx.strokeStyle = "#9fb3ce";
  ctx.lineWidth = leverWidth;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(h.x, h.y);
  ctx.stroke();

  if (glow > 0.01) {
    ctx.beginPath();
    ctx.arc(h.x, h.y, 13 + glow * 8, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 201, 128, ${0.12 + glow * 0.24})`;
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 8, 0, Math.PI * 2);
  ctx.fillStyle = "#586a84";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(h.x, h.y, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#d7e4f6";
  ctx.fill();
  ctx.strokeStyle = "#8da4c1";
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Руль с ручкой газа (и в полной модели — рычагами сцепления и тормоза): transmission-render.js. */
function drawThrottleHandle() {
  if (isMobileDevice) {
    if (typeof REG.drawMobileHandlebar === "function") REG.drawMobileHandlebar();
    return;
  }
  REG.drawHandlebar();
}

function setStatText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/** Словесная оценка состава заряда по коэффициенту избытка воздуха λ = AFR / 14.7. */
function describeMixture(afr) {
  const lambda = afr / REG.AFR_STOICH;
  if (lambda < 0.72) return "очень богатая";
  if (lambda < 0.9) return "богатая";
  if (lambda <= 1.1) return "норма";
  if (lambda <= 1.3) return "бедная";
  return "очень бедная";
}

function updateStats(angleDeg) {
  void angleDeg;
  if (rpmValueLabel) rpmValueLabel.textContent = `${Math.round(engine.rpm)}`;
  const rpmBar = document.getElementById("hudRpmBar");
  if (rpmBar) {
    const frac = clamp01(engine.rpm / 15000);
    rpmBar.style.width = `${(frac * 100).toFixed(1)}%`;
    // Красная зона — выше предела выносливости шатуна (зависит от хода поршня).
    rpmBar.classList.toggle("hot", typeof REG.engineThermal !== "undefined" && REG.engineThermal.rodLoad > 0.9);
  }
  const powerKw = Math.max(0, REG.gasModel.avgPower) / 1000;
  setStatText("enginePower", `${powerKw.toFixed(1)} кВт (${(powerKw * 1.36).toFixed(1)} л.с.)`);
  const dims = REG.getEngineDimensions();
  setStatText("displacementValue", `${(dims.displacement * 1e6).toFixed(1)} см³ (Ø${(dims.boreM * 1000).toFixed(1)} × ${(dims.strokeM * 1000).toFixed(1)} мм)`);
  setStatText("compressionRatioValue", `${dims.geometricCompressionRatio.toFixed(1)} геом. / ${dims.trappedCompressionRatio.toFixed(1)} эфф.`);
  if (REG.gasModel.initialized && typeof REG.exhaustPipe !== "undefined" && REG.exhaustPipe.initialized) {
    const w = REG.gasModel.portWave;
    const kind = "резонатор";
    setStatText("exhaustPipeValue", engine.rpm > 300
      ? `${kind}; у окна ${(w.min / 1e5).toFixed(2)}…${(w.max / 1e5).toFixed(2)} бар, возврат выброшенного топлива ${Math.round(engine.uiReturnedFuel * 100)}%, потери ${Math.round(engine.uiLostFuel * 100)}%`
      : `${kind}, ${(REG.exhaustPipe.length * 1000).toFixed(0)} мм от фланца`);
  }
  if (REG.gasModel.initialized) {
    setStatText("crankcaseRatioValue", `${REG.gasModel.primaryCompressionRatio.toFixed(2)} (картер в НМТ ${(REG.gasModel.crankcaseMinVolume * 1e6).toFixed(0)} см³)`);
  }
  // Состав реально запертого в цилиндре заряда на момент искры (из термодинамической модели).
  const avgAfr = getAverageChamberAirFuelRatio(performance.now());
  let quality = "-";
  // Единичный пропуск — не повод: на холостом 2Т вспыхивает через цикл («четырёхтактит»).
  // Пропуски показываем только при устойчиво высокой их доле, с теми же порогами, что и «Состояние».
  const cs = REG.gasModel.combustionStats;
  const misLimit = getThrottle() > 0.08 ? 0.12 : 0.88;
  const misfiring = engine.rpm > 300 && cs && cs.misRate > misLimit;
  if (Number.isFinite(avgAfr)) quality = `${avgAfr.toFixed(1)}:1 — ${describeMixture(avgAfr)}${misfiring ? ", пропуски" : ""}`;
  else if (misfiring) quality = "пропуски зажигания";
  setStatText("mixtureQuality", quality);
  const dtNotes = REG.isFullDrivetrainActive() ? REG.describeDrivetrain() : "";
  const cond = REG.describeEngineCondition();
  setStatText("thermalCondition", REG.describeThermalCondition());
  setStatText("engineCondition", dtNotes ? (cond === "исправен" ? dtNotes : `${cond}; ${dtNotes}`) : cond);
  if (REG.isFullDrivetrainActive()) {
    const d = REG.drivetrain;
    setStatText("hudGear", d.shiftTimer > 0 ? `${REG.getGearLabel(d.targetGear)}…` : REG.getGearLabel(d.gear));
    setStatText("hudSpeed", `${(d.v * 3.6).toFixed(0)} км/ч`);
    const ratio = REG.getTotalDriveRatio();
    const wheelRpm = (d.omegaW * 60) / (2 * Math.PI);
    setStatText("transmissionReadout", [
      `Передача: ${REG.getGearLabel(d.gear)}${ratio > 0 ? ` (общее ${ratio.toFixed(2)})` : ""}, рычаг ${Math.round(d.lever * 100)}%`,
      `Сцепление: ${d.locked ? "сцеплено" : "проскальзывает"}, запас ${(d.clutchCap * REG.drivetrainSpec.primary).toFixed(0)} Н·м на валу КПП, диски ${Math.round(d.clutchT - 273.15)} °C, пробуксовка ${(d.slipPower / 1000).toFixed(2)} кВт`,
      `Колесо: ${wheelRpm.toFixed(0)} об/мин, момент ${d.wheelTorque.toFixed(0)} Н·м, тяга ${d.tireForce.toFixed(0)} Н`,
      `Скорость ${(d.v * 3.6).toFixed(1)} км/ч, пройдено ${(d.distanceM / 1000).toFixed(2)} км`
    ].join("\n"));
  }
  REG.updateThermalReadout();
  if (typeof REG.updateCarbReadout === "function") REG.updateCarbReadout();
  if (typeof REG.updateElectricStarterReadout === "function") REG.updateElectricStarterReadout();
}

export { EXHAUST_COLOR_STOPS, EXHAUST_GLOW_T, EXHAUST_PORT_HALF_WIDTH, IDLE_SCREW_PERCENT_PER_TURN, KICK_GEAR_RATIO, KICK_LEG_GAIN, KICK_LEG_TORQUE_MAX, KICK_PEDAL_SPEED_MAX, KICK_PEDAL_SWING_RAD, KICK_STROKE_MAX_S, MIXTURE_COLOR_STOPS, TRANSFER_BRIDGE_MM, TRANSFER_SIDE_DUCT_DEPTH_MM, addKickStroke, angleToDegrees, applyDeviceLayout, applyExhaustDuctGeometry, applyMasterVolume, applyParticleRadius, backgroundCache, buildUnifiedGrayPath, clamp01, closestPointOnPolyline, closestPointOnSegment, confineToTopRoundedChamberCorners, currentPhaseName, describeMixture, drawBackground, drawEngine, drawKickStarter, drawMixtureParticles, drawPressureField, drawReedValve, drawSideTransferPorts, drawStaticExhaust, drawThrottleHandle, fitDesktopViewToScene, fitMobileViewToScene, getAirFuelRatioFromCounts, getAverageChamberAirFuelRatio, getCanvasPos, getEngineBodyGeom, getExhaustColor, getExhaustDuctOuterHalf, getGeometryMmPerPx, getGrayBodyLayout, getIdleScrewTurns, getIdleThrottleBase, getKickGeom, getKickHandlePosition, getKickLeverAngle, getKickPressFromPointer, getMasterVolumeGain, getMixtureColor, getPassThroughOpenings, getPistonBottomYAtX, getPistonSolidBounds, getPistonSolidTopYAtX, getPistonY, getPortOpenFractions, getReedCageGeometry, getRegionMixturePhi, getSceneWorldBounds, getShiftedAudioRpm, getThrottle, getThrottleHandlePosition, getThrottleHandleSpeed, getTransferPortLayout, getTransferWindowBounds, getTubeOutline, isAngleBetween, isExhaustOpen, isInsideCombustionChamber, isInsidePistonSolid, isInsideReedCage, isInsideSolidMechanicsAt, isInsideTopRoundedChamber, isInsideUnifiedGrayPath, isKickPedalFolded, isKickStarterHandleHit, isNewRoarModeEnabled, isThrottleHandleHit, isTransferOpen, kickDrive, kickStarterTorque, pressureLayer, recordChamberRatioSample, reedPetalShape, releaseKickStarterHold, renderBackgroundCache, setStatText, traceEngineGrayBody, updateKickStarter, updateKickStarterDrag, updateStats, updateThrottleHandle };
