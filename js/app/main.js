function getCanvasPos(event) {
  return getWorldFromClient(event.clientX, event.clientY);
}

/**
 * Геометрия кикстартера: в упрощённой модели — прежний рычаг у картера, в полной — вал
 * кикстартера YZ125 за сцеплением (transmission-render.js), рычаг назад-вверх.
 */
function getKickGeom() {
  if (typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive()) return getFullKickGeom();
  return {
    pivot: getKickStarterPivotPosition(),
    length: kickStarter.length,
    rest: kickStarter.restAngle,
    down: kickStarter.downAngle,
    hitR: 16
  };
}

function getKickLeverAngle() {
  const kg = getKickGeom();
  return kg.rest + (kg.down - kg.rest) * kickStarter.press;
}

function getKickHandlePosition() {
  // Полная модель: педаль там, где она нарисована (рычаг складной).
  if (typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive()) return getYzKickPoints().pedal;
  const kg = getKickGeom();
  const angle = getKickLeverAngle();
  return {
    x: kg.pivot.x + Math.cos(angle) * kg.length,
    y: kg.pivot.y + Math.sin(angle) * kg.length
  };
}

function isKickStarterHandleHit(x, y) {
  const h = getKickHandlePosition();
  return Math.hypot(x - h.x, y - h.y) <= getKickGeom().hitR;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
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
  mixtureParticleRadius = 2.0;
  for (const p of mixtureParticles) p.radius = mixtureParticleRadius;
}

// Ширина выпускного окна по хорде цилиндра (третье измерение рисунка) — фиксированная.
const EXHAUST_PORT_HALF_WIDTH = 29; // ширина основного выпускного окна ≈0.71 диаметра (YZ125 ≈38 мм)

function isNewRoarModeEnabled() {
  return Boolean(newRoarModeInput && newRoarModeInput.checked);
}

/** Полувысота выхода канала выпуска по осям стенок: внутренняя кромка стенки = кромка выхода к трубе. */
function getExhaustDuctOuterHalf() {
  const ex = getPassThroughOpenings().exhaust;
  return (ex.outY2 - ex.outY1) * 0.5 + 4;
}

// Стенки выпускного патрубка по выходу нарисованного канала выпуска. Ширина окна по хорде зеркала
// цилиндра (третье измерение) фиксирована — см. getExhaustPortWidthM в gas-model.js.
function applyExhaustDuctGeometry() {
  engineGeom.exhaustHalfWidth = EXHAUST_PORT_HALF_WIDTH;
  const ex = getPassThroughOpenings().exhaust;
  const outerBandHalf = getExhaustDuctOuterHalf();
  const innerStubInset = 8;
  const y = (ex.outY1 + ex.outY2) * 0.5;
  const topWallY = y - outerBandHalf;
  const bottomWallY = y + outerBandHalf;
  exhaustBaseGeom.topWallY = topWallY;
  exhaustPort.y = y;
  engineGeom.exhaustPath[0].y = y;
  engineGeom.exhaustPath[1].y = y;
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
    if (typeof layoutMobileControls === "function") layoutMobileControls();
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
    fitMobileViewToScene();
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
  const fullModel = typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive();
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
  const tilt = typeof getCylinderTiltRad === "function" ? getCylinderTiltRad() : 0;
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
  if (typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive() && typeof getCasePieces === "function") {
    const pieces = getCasePieces(getTransmissionLayout());
    for (const poly of pieces.gearbox) for (const p of poly) addLocal(p.x, p.y);
  }
  if (typeof getCarbLayout === "function") {
    const lay = getCarbLayout();
    // Бак с карбюратором рисуются без наклона.
    pts.push({ x: lay.tank.x0 - 10, y: lay.tank.y0 - 10 }, { x: lay.bowl.x1, y: lay.bowl.y1 + 10 });
  }
  if (typeof buildExhaustPipeRoute === "function") {
    const R = buildExhaustPipeRoute();
    const pad = 0.5 * 75 * (typeof getExhaustPxPerMm === "function" ? getExhaustPxPerMm() : 2);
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
    b = getSceneWorldBounds();
  } catch {
    b = null;
  }
  if (!b) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const landscape = W > H;
  // Сверху — счётчик оборотов и кнопки; в альбомной они по углам, мотор встаёт между ними.
  const topReserve = landscape ? 6 : 64;
  const bottomReserve = (typeof getMobileControlsHeight === "function" ? getMobileControlsHeight() : 0) + (landscape ? 2 : 8);
  const margin = landscape ? 120 : 8;
  const availW = Math.max(120, W - 2 * margin);
  const availH = Math.max(120, H - topReserve - bottomReserve);
  // Главное — сам мотор (цилиндр, картер, карбюратор); резонатор — сколько влезет.
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const full = typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive();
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
    b = getSceneWorldBounds();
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
  return getHandlebarHit(x, y) === "throttle";
}

function getThrottleHandleSpeed() {
  const slider = Math.max(0, Math.min(100, Number(throttleSpeedInput.value)));
  return 0.35 + (slider / 100) * 8.75;
}

// Винт холостого хода — упор золотника: 1 оборот ≈ 0.5% подъёма (≈0.2 мм у диффузора 38 мм;
// винт упирается в косой срез золотника, поэтому подъём меньше шага резьбы). Сечение под
// плоским золотником — сегмент круга (getThrottleArea), на штатных 0.8 оборота ≈1.4 мм² щели
// плюс подсос мимо золотника.
const IDLE_SCREW_PERCENT_PER_TURN = 0.5;

function getIdleScrewTurns() {
  const v = Number(idleScrewInput?.value);
  return Number.isFinite(v) ? Math.max(0, Math.min(5, v)) : CARB_DEFAULTS.idleScrewTurns;
}

function getIdleThrottleBase() {
  return (getIdleScrewTurns() * IDLE_SCREW_PERCENT_PER_TURN) / 100;
}

function getKickPressFromPointer(x, y) {
  const kg = getKickGeom();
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
const KICK_LEG_TORQUE_MAX = 21;     // Н·м на коленвале
const KICK_PEDAL_SPEED_MAX = 9;     // рад/с педали
const KICK_LEG_GAIN = 2.0;          // Н·м на рад/с недогона: нога «держит» скорость педали
const KICK_STROKE_MAX_S = 0.7;      // дольше нога педаль не давит
const kickDrive = { budget: 0, omegaT: 0, tLeft: 0 };

/** Добавить ход педали pedalRad (рад) при её скорости pedalSpeed (рад/с). */
function addKickStroke(pedalRad, pedalSpeed) {
  const full = KICK_PEDAL_SWING_RAD * KICK_GEAR_RATIO;
  kickDrive.budget = Math.min(full, kickDrive.budget + Math.max(0, pedalRad) * KICK_GEAR_RATIO);
  kickDrive.omegaT = Math.min(KICK_PEDAL_SPEED_MAX, Math.max(0, pedalSpeed)) * KICK_GEAR_RATIO;
  kickDrive.tLeft = KICK_STROKE_MAX_S;
}

/** Момент ноги на коленвале за физический подшаг, Н·м (omega — рад/с вала). */
function kickStarterTorque(dt, omega) {
  if (!(kickDrive.budget > 0) || !(kickDrive.tLeft > 0)) {
    kickDrive.budget = 0;
    return 0;
  }
  kickDrive.tLeft -= dt;
  const wT = kickDrive.omegaT;
  const engaged = omega < wT;
  // Педаль идёт вместе с валом, пока храповик зацеплен, иначе — со скоростью ноги.
  kickDrive.budget -= (engaged ? Math.max(0, omega) : wT) * dt;
  if (!engaged) return 0;
  return Math.min(KICK_LEG_TORQUE_MAX, KICK_LEG_GAIN * (wT - omega));
}

function releaseKickStarterHold() {
  kickStarter.isHolding = false;
}

function updateKickStarter(dt) {
  if (!kickStarter.isHolding) {
    kickStarter.press = Math.max(0, kickStarter.press - dt * 9.5);
  }
  kickStarter.flash = Math.max(0, kickStarter.flash - dt * 2.4);
  // Складная педаль кикстартера YZ: откидывается, когда за рычаг берутся (мышь / K),
  // и складывается обратно, когда рычаг вернулся вверх и его отпустили.
  kickStarter.unfoldHoldT = Math.max(0, (kickStarter.unfoldHoldT || 0) - dt);
  const want = kickStarter.isHolding || kickStarter.press > 0.03 || kickStarter.unfoldHoldT > 0;
  const u = kickStarter.unfold || 0;
  kickStarter.unfold = want ? Math.min(1, u + dt * 4.5) : Math.max(0, u - dt * 2.2);
}

/** true — в полной модели педаль ещё сложена (кикнуть нельзя). */
function isKickPedalFolded() {
  if (typeof isFullDrivetrainActive !== "function" || !isFullDrivetrainActive()) return false;
  return (kickStarter.unfold || 0) < 0.7;
}

function updateThrottleHandle(dt) {
  const speed = getThrottleHandleSpeed();
  const idle = getIdleThrottleBase();
  let target = idle;
  if (throttleHandle.isKeyHolding) target = 1;
  else if (throttleHandle.isHolding) {
    const p = throttleHandle.pointerTarget;
    target = Number.isFinite(p) ? Math.max(idle, p) : 1;
  }
  const dir = target > throttleHandle.position ? 1 : -1;
  const delta = speed * dt * dir;
  if (dir > 0) throttleHandle.position = Math.min(target, throttleHandle.position + delta);
  else throttleHandle.position = Math.max(target, throttleHandle.position + delta);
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
  const top = pistonY - radiusPad;
  const bottom = pistonY + engineGeom.pistonHeight + radiusPad;
  const width = Math.max(6, right - left);
  const concavity = Math.max(0, Math.min(engineGeom.pistonHeight * 0.42, width * 0.28, 22));
  return { left, right, top, bottom, concavity };
}

function getPistonBottomYAtX(x, pistonSolid) {
  const { left, right, bottom, concavity } = pistonSolid;
  const t = (x - left) / Math.max(1, right - left);
  return bottom - 4 * concavity * t * (1 - t);
}

function isInsidePistonSolid(x, y, pistonSolid) {
  const { left, right, top, bottom } = pistonSolid;
  if (x < left || x > right || y < top || y > bottom) return false;
  return y <= getPistonBottomYAtX(x, pistonSolid);
}

function isInsideUnifiedGrayPath(x, y) {
  if (!unifiedGrayPath) {
    unifiedGrayPath = buildUnifiedGrayPath();
  }
  return Boolean(unifiedGrayHitCtx && unifiedGrayHitCtx.isPointInPath(unifiedGrayPath, x, y));
}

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
  const lift = Math.max(0, Math.min(1, gasModel.reed.x)) * g.maxLiftPx;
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
    const petalFrac = typeof getWearReedPetalFraction === "function" ? getWearReedPetalFraction(side) : 1;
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

function buildUnifiedGrayPath() {
  const path = new Path2D();
  const cyl = engineGeom.cylinderX;
  const cyt = engineGeom.cylinderY;
  const cylW = engineGeom.cylinderW;
  const cylH = engineGeom.cylinderH;
  const ccx = engineGeom.crankcaseCx;
  const ccy = engineGeom.crankcaseCy;
  const gasR = engineGeom.crankcaseRx + 6;
  const boreX = cyl + 16;
  const boreY = cyt + 18;
  const boreW = cylW - 32;
  const boreH = cylH - 56;
  const chamberLeftR = CHAMBER_TOP_LEFT_CORNER_RADIUS;
  const chamberRightR = CHAMBER_TOP_RIGHT_CORNER_RADIUS;
  const chamberLeftY = boreY + chamberLeftR;
  const rightWallX = boreX + boreW;
  const cylinderSkirtBottomY = cyt + cylH - 22;
  const cylinderBottomLeftY = boreY + boreH;
  const leftSpurUpperX = boreX;
  const leftSpurLowerX = boreX;

  const minSpurGap = 6;
  const maxSpurGap = Math.max(minSpurGap, Math.round(cylinderBottomLeftY - chamberLeftY - 4));
  const spurGapY = Math.min(maxSpurGap, Math.max(minSpurGap, engineGeom.spurGapY ?? 34));
  const baseSpurCenterY = (chamberLeftY + cylinderBottomLeftY) * 0.5;
  const minSpurCenterY = chamberLeftY + spurGapY * 0.5 + 2;
  const maxSpurCenterY = cylinderBottomLeftY - spurGapY * 0.5 - 2;
  const spurCenterY = Math.min(maxSpurCenterY, Math.max(minSpurCenterY, baseSpurCenterY + (engineGeom.spurOffsetY ?? 2)));
  const leftSpurUpperY = Math.round(spurCenterY - spurGapY * 0.5);
  const leftSpurLowerY = Math.round(spurCenterY + spurGapY * 0.5);

  const rightSpurW = Math.max(0, engineGeom.rightSpurW ?? 80);
  const rightSpurH = Math.max(6, Math.min(boreH - 8, engineGeom.rightSpurH ?? 32));
  const rightSpurHalfH = rightSpurH * 0.5;
  const minRightSpurOffsetY = rightSpurHalfH + 2;
  const maxRightSpurOffsetY = Math.max(minRightSpurOffsetY, boreH - rightSpurHalfH - 2);
  const rightSpurOffsetY = Math.min(maxRightSpurOffsetY, Math.max(minRightSpurOffsetY, engineGeom.rightSpurOffsetY ?? 72));
  const rightSpurCenterY = boreY + rightSpurOffsetY;
  const rightSpurTopY = Math.round(rightSpurCenterY - rightSpurHalfH);
  const rightSpurBottomY = Math.round(rightSpurCenterY + rightSpurHalfH);
  const rightSpurOuterX = rightWallX + rightSpurW;
  // Канал расширяется от окна к фланцу вверх и вниз (EXHAUST_DUCT в geometry-shared-config.js).
  const exFlare = GeometrySharedConfig.getExhaustDuctFlareSplitPx(rightSpurBottomY - rightSpurTopY, engineGeom.exhaustFlare);
  const rightSpurOutTopY = rightSpurTopY - exFlare.up;
  const rightSpurOutBottomY = rightSpurBottomY + exFlare.down;
  const rightSpurKneeX = rightWallX + rightSpurW * GeometrySharedConfig.EXHAUST_DUCT.kneeFrac;

  const gasJoinAngle = 0.88;
  const gasRightX = ccx + Math.cos(-gasJoinAngle) * gasR;
  const gasRightY = ccy + Math.sin(-gasJoinAngle) * gasR;
  const intakeTopY = engineGeom.intakeTop;
  const intakeBottomY = engineGeom.intakeBottom;
  const intakeRightX = engineGeom.intakeRight + 1.5;
  const intakeTopLeftX = getCrankcaseGasLeftBoundaryX(intakeTopY - 2, 0);
  const dyNorm = Math.max(-1, Math.min(1, ((intakeBottomY + 18) - ccy) / gasR));
  const crankcaseArcEndAngle = Math.min(Math.PI + gasJoinAngle, Math.PI - Math.asin(dyNorm));

  const purgePath = engineGeom.purgePath || engineGeom.transferPath || [];
  const purgeHalf = Math.max(4, (engineGeom.purgeHalfWidth ?? engineGeom.transferHalfWidth ?? 15));
  const tube = getTubeOutline(purgePath, purgeHalf);

  path.moveTo(boreX, chamberLeftY);
  path.quadraticCurveTo(boreX, boreY, boreX + chamberLeftR, boreY);
  path.lineTo(boreX + boreW - chamberRightR, boreY);
  path.quadraticCurveTo(rightWallX, boreY, rightWallX, boreY + chamberRightR);
  path.lineTo(rightWallX, rightSpurTopY);
  path.lineTo(rightSpurKneeX, rightSpurOutTopY);
  path.lineTo(rightSpurOuterX, rightSpurOutTopY);
  path.lineTo(rightSpurOuterX, rightSpurOutBottomY);
  path.lineTo(rightSpurKneeX, rightSpurOutBottomY);
  path.lineTo(rightWallX, rightSpurBottomY);
  path.lineTo(rightWallX, boreY + boreH);
  path.lineTo(cyl + cylW - 22, cylinderSkirtBottomY);
  path.lineTo(gasRightX, gasRightY);
  path.arc(ccx, ccy, gasR, -gasJoinAngle, crankcaseArcEndAngle, false);
  if (Number.isFinite(intakeTopLeftX)) {
    path.lineTo(intakeRightX, intakeBottomY);
    path.lineTo(intakeRightX, intakeTopY);
    path.lineTo(intakeTopLeftX, intakeTopY - 2);
  }
  if (tube) {
    const { left, right } = tube;
    path.lineTo(right[0], right[1]);
    for (let i = 2; i < right.length; i += 2) path.lineTo(right[i], right[i + 1]);
    if (right.length >= 2 && left.length >= 2) {
      const leftExitX = left[left.length - 2];
      const leftExitY = left[left.length - 1];
      const leftPreExitX = left.length >= 4 ? left[left.length - 4] : leftExitX;
      const leftPreExitY = left.length >= 4 ? left[left.length - 3] : leftExitY;
      path.lineTo(leftSpurUpperX, leftSpurUpperY);
      path.lineTo(boreX, chamberLeftY);
      path.lineTo(leftPreExitX, leftPreExitY);
      for (let i = left.length - 6; i >= 0; i -= 2) path.lineTo(left[i], left[i + 1]);
      path.lineTo(cyl + 22, cylinderSkirtBottomY);
      path.lineTo(boreX, boreY + boreH);
      path.lineTo(leftSpurLowerX, leftSpurLowerY);
      path.lineTo(leftExitX, leftExitY);
      path.lineTo(leftPreExitX, leftPreExitY);
    }
  } else {
    path.lineTo(cyl + 22, cylinderSkirtBottomY);
    path.lineTo(boreX, boreY + boreH);
    path.lineTo(leftSpurLowerX, leftSpurLowerY);
    path.lineTo(leftSpurUpperX, leftSpurUpperY);
  }
  path.lineTo(boreX, chamberLeftY);
  path.closePath();
  return path;
}

function isInsideSolidMechanicsAt(x, y, pistonY) {
  if (isInsidePistonSolid(x, y, getPistonSolidBounds(pistonY, 0))) return true;
  const dx = x - engineGeom.crankcaseCx;
  const dy = y - engineGeom.crankcaseCy;
  const crankBarrierR = Math.max(8, engineGeom.crankRadius - 6);
  return (dx * dx + dy * dy) <= (crankBarrierR * crankBarrierR);
}

function drawPressureField() {
  const { cols, rows, cell, values, mask } = pressureField;
  if (!values || !mask) return;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const idx = y * cols + x;
      if (!mask[idx]) continue;
      const p = values[idx];
      if (Math.abs(p) < 0.006) continue;
      const alpha = Math.min(0.88, 0.08 + Math.abs(p) * 0.46 * PRESSURE_VISUAL_GAIN);
      ctx.fillStyle = p > 0 ? `rgba(255, 72, 58, ${alpha})` : `rgba(58, 132, 255, ${alpha})`;
      ctx.fillRect(x * cell + 1, y * cell + 1, Math.max(1, cell - 2), Math.max(1, cell - 2));
    }
  }
}

function angleToDegrees(angle) {
  return (angle * 180 / Math.PI + 360) % 360;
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
    top: Math.round(spurCenterY - spurGapY * 0.5),
    bottom: Math.round(spurCenterY + spurGapY * 0.5)
  };
}

function isTransferOpen(angleDeg) {
  void angleDeg;
  // Port is open while the piston crown is below the top edge of the window.
  return getPortOpenFractions(getPistonY()).trFrac > 0.02;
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
  if (gasModel.burn.active) return "Горение";
  if (angleDeg < 180) return "Рабочий ход";
  return "Сжатие";
}

function getThrottle() {
  return throttleHandle.position;
}

function getAirFuelRatioFromCounts(airCount, fuelCount) {
  if (fuelCount <= 0) return Infinity;
  return airCount / fuelCount;
}

function recordChamberRatioSample(airFuelRatio, sampleTimeMs) {
  if (!Number.isFinite(airFuelRatio) || airFuelRatio <= 0) return;
  engine.chamberRatioSamples.push({ timeMs: sampleTimeMs, ratio: airFuelRatio });
  const minTimeMs = sampleTimeMs - CHAMBER_RATIO_AVG_WINDOW_MS;
  while (engine.chamberRatioSamples.length > 0 && engine.chamberRatioSamples[0].timeMs < minTimeMs) {
    engine.chamberRatioSamples.shift();
  }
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
  const { top: trTop, bottom: trBottom } = getTransferWindowBounds();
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

function drawEngine(angleDeg) {
  const { cylinderX, cylinderY, cylinderW, cylinderH } = engineGeom;
  const pistonY = getPistonY();
  const exOpen = isExhaustOpen(angleDeg);
  const trOpen = isTransferOpen(angleDeg);
  const cylHeadShoulderY = cylinderY + 40;
  const cylHeadTopY = cylinderY + 12;

  // Unified engine body: one shape visually (cylinder + neck + crankcase)
  const neckTop = cylinderY + cylinderH - 22;
  const neckBottom = engineGeom.crankcaseCy - engineGeom.crankcaseRy - 10;
  const neckLeft = engineGeom.crankcaseCx - 82;
  const neckRight = engineGeom.crankcaseCx + 82;
  const outerR = engineGeom.crankcaseRx + 10;
  const boreX = cylinderX + 16;
  const boreY = cylinderY + 18;
  const boreW = cylinderW - 32;
  const boreH = cylinderH - 56;
  const chamberLeftCornerR = CHAMBER_TOP_LEFT_CORNER_RADIUS;
  const chamberRightCornerR = CHAMBER_TOP_RIGHT_CORNER_RADIUS;

  // Только серая зона (газовый объем), контур синхронизирован с geometry-editor.
  const chamberLeftY = boreY + chamberLeftCornerR;
  const cylinderBottomLeftY = boreY + boreH;
  const leftSpurUpperX = boreX;
  const leftSpurLowerX = boreX;
  const minSpurGap = 6;
  const maxSpurGap = Math.max(minSpurGap, Math.round(cylinderBottomLeftY - chamberLeftY - 4));
  const requestedSpurGap = engineGeom.spurGapY ?? 34;
  const spurGapY = Math.min(maxSpurGap, Math.max(minSpurGap, requestedSpurGap));
  const baseSpurCenterY = (chamberLeftY + cylinderBottomLeftY) * 0.5;
  const requestedSpurOffsetY = engineGeom.spurOffsetY ?? 2;
  const minSpurCenterY = chamberLeftY + spurGapY * 0.5 + 2;
  const maxSpurCenterY = cylinderBottomLeftY - spurGapY * 0.5 - 2;
  const spurCenterY = Math.min(maxSpurCenterY, Math.max(minSpurCenterY, baseSpurCenterY + requestedSpurOffsetY));
  const leftSpurUpperY = Math.round(spurCenterY - spurGapY * 0.5);
  const leftSpurLowerY = Math.round(spurCenterY + spurGapY * 0.5);

  const gasJoinAngle = 0.88;
  const gasR = engineGeom.crankcaseRx + 6;
  const gasRightJoinX = engineGeom.crankcaseCx + Math.cos(-gasJoinAngle) * gasR;
  const gasRightJoinY = engineGeom.crankcaseCy + Math.sin(-gasJoinAngle) * gasR;
  const rightWallX = boreX + boreW;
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
  const rightSpurTopY = Math.round(rightSpurCenterY - rightSpurHalfH);
  const rightSpurBottomY = Math.round(rightSpurCenterY + rightSpurHalfH);
  const rightSpurOuterX = rightWallX + rightSpurW;
  // Канал расширяется от окна к фланцу вверх и вниз (EXHAUST_DUCT в geometry-shared-config.js).
  const exFlare = GeometrySharedConfig.getExhaustDuctFlareSplitPx(rightSpurBottomY - rightSpurTopY, engineGeom.exhaustFlare);
  const rightSpurOutTopY = rightSpurTopY - exFlare.up;
  const rightSpurOutBottomY = rightSpurBottomY + exFlare.down;
  const rightSpurKneeX = rightWallX + rightSpurW * GeometrySharedConfig.EXHAUST_DUCT.kneeFrac;
  const cylinderSkirtBottomY = cylinderY + cylinderH - 22;
  const intakeRightX = engineGeom.intakeRight + 1.5;
  const intakeTopY = engineGeom.intakeTop;
  const intakeBottomY = engineGeom.intakeBottom;
  const intakeTopLeftX = getCrankcaseGasLeftBoundaryX(intakeTopY - 2, 0);
  const intakeBottomLeftX = getCrankcaseGasLeftBoundaryX(intakeBottomY + 18, 0);
  const hasIntake = Number.isFinite(intakeTopLeftX)
    && Number.isFinite(intakeBottomLeftX)
    && (intakeTopLeftX > intakeRightX + 1 || intakeBottomLeftX > intakeRightX + 1);

  const sleeveL = 22;
  const sleeveR = 22;

  const getTransferTubeOutline = () => {
    const path = engineGeom.purgePath || engineGeom.transferPath;
    const hw = engineGeom.purgeHalfWidth ?? engineGeom.transferHalfWidth ?? 15;
    if (!path || path.length < 2 || hw <= 0) return null;
    const left = [], right = [];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 0.0001;
      const nx = -dy / len * hw, ny = dx / len * hw;
      if (i === 0) {
        left.push(a.x + nx, a.y + ny);
        right.push(a.x - nx, a.y - ny);
      }
      left.push(b.x + nx, b.y + ny);
      right.push(b.x - nx, b.y - ny);
    }
    return { left, right };
  };

  const drawGrayFillPath = () => {
    ctx.moveTo(boreX, boreY + chamberLeftCornerR);
    ctx.quadraticCurveTo(boreX, boreY, boreX + chamberLeftCornerR, boreY);
    ctx.lineTo(boreX + boreW - chamberRightCornerR, boreY);
    ctx.quadraticCurveTo(rightWallX, boreY, rightWallX, boreY + chamberRightCornerR);
    ctx.lineTo(rightWallX, rightSpurTopY);
    ctx.lineTo(rightSpurKneeX, rightSpurOutTopY);
    ctx.lineTo(rightSpurOuterX, rightSpurOutTopY);
    ctx.lineTo(rightSpurOuterX, rightSpurOutBottomY);
    ctx.lineTo(rightSpurKneeX, rightSpurOutBottomY);
    ctx.lineTo(rightWallX, rightSpurBottomY);
    ctx.lineTo(rightWallX, boreY + boreH);
    ctx.lineTo(cylinderX + cylinderW - sleeveR, cylinderSkirtBottomY);
    ctx.lineTo(gasRightJoinX, gasRightJoinY);
    const dyNorm = Math.max(-1, Math.min(1, (intakeBottomY + 18 - engineGeom.crankcaseCy) / gasR));
    const crankcaseArcEndAngle = Math.min(Math.PI + gasJoinAngle, Math.PI - Math.asin(dyNorm));
    ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, gasR, -gasJoinAngle, crankcaseArcEndAngle, false);
    if (hasIntake) {
      ctx.lineTo(intakeRightX, intakeBottomY);
      ctx.lineTo(intakeRightX, intakeTopY);
      ctx.lineTo(intakeTopLeftX, intakeTopY - 2);
    }
    const tube = getTransferTubeOutline();
    if (tube) {
      const { left, right } = tube;
      ctx.lineTo(right[0], right[1]);
      for (let i = 2; i < right.length; i += 2) ctx.lineTo(right[i], right[i + 1]);
      if (right.length >= 2 && left.length >= 2) {
        const leftExitX = left[left.length - 2];
        const leftExitY = left[left.length - 1];
        const leftPreExitX = left.length >= 4 ? left[left.length - 4] : leftExitX;
        const leftPreExitY = left.length >= 4 ? left[left.length - 3] : leftExitY;

        ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
        ctx.lineTo(boreX, chamberLeftY);
        ctx.lineTo(leftPreExitX, leftPreExitY);
        for (let i = left.length - 6; i >= 0; i -= 2) ctx.lineTo(left[i], left[i + 1]);
        ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
        ctx.lineTo(boreX, boreY + boreH);
        ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
        ctx.lineTo(leftExitX, leftExitY);
        ctx.lineTo(leftPreExitX, leftPreExitY);
      } else {
        ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
        ctx.lineTo(boreX, boreY + boreH);
        ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
        ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
      }
    } else {
      ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
      ctx.lineTo(boreX, boreY + boreH);
      ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
      ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
    }
    ctx.lineTo(boreX, chamberLeftY);
    ctx.closePath();
  };

  const drawGrayStrokePath = () => {
    ctx.moveTo(boreX, chamberLeftY);
    ctx.quadraticCurveTo(boreX, boreY, boreX + chamberLeftCornerR, boreY);
    ctx.lineTo(boreX + boreW - chamberRightCornerR, boreY);
    ctx.quadraticCurveTo(rightWallX, boreY, rightWallX, boreY + chamberRightCornerR);
    ctx.lineTo(rightWallX, rightSpurTopY);
    ctx.lineTo(rightSpurKneeX, rightSpurOutTopY);
    ctx.lineTo(rightSpurOuterX, rightSpurOutTopY);
    // Сквозной внешний край Выпуска: без замыкающей вертикали.
    ctx.moveTo(rightSpurOuterX, rightSpurOutBottomY);
    ctx.lineTo(rightSpurKneeX, rightSpurOutBottomY);
    ctx.lineTo(rightWallX, rightSpurBottomY);
    ctx.lineTo(rightWallX, boreY + boreH);
    ctx.lineTo(cylinderX + cylinderW - sleeveR, cylinderSkirtBottomY);
    ctx.lineTo(gasRightJoinX, gasRightJoinY);
    const dyNorm = Math.max(-1, Math.min(1, (intakeBottomY + 18 - engineGeom.crankcaseCy) / gasR));
    const crankcaseArcEndAngle = Math.min(Math.PI + gasJoinAngle, Math.PI - Math.asin(dyNorm));
    ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, gasR, -gasJoinAngle, crankcaseArcEndAngle, false);
    if (hasIntake) {
      ctx.lineTo(intakeRightX, intakeBottomY);
      // Сквозной правый край Впуска: без замыкающей вертикали.
      ctx.moveTo(intakeRightX, intakeTopY);
      ctx.lineTo(intakeTopLeftX, intakeTopY - 2);
    }
    const tube = getTransferTubeOutline();
    if (tube) {
      const { left, right } = tube;
      ctx.lineTo(right[0], right[1]);
      for (let i = 2; i < right.length; i += 2) ctx.lineTo(right[i], right[i + 1]);
      if (right.length >= 2 && left.length >= 2) {
        const leftExitX = left[left.length - 2];
        const leftExitY = left[left.length - 1];
        const leftPreExitX = left.length >= 4 ? left[left.length - 4] : leftExitX;
        const leftPreExitY = left.length >= 4 ? left[left.length - 3] : leftExitY;
        ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
        ctx.lineTo(boreX, chamberLeftY);
        ctx.moveTo(leftPreExitX, leftPreExitY);
        for (let i = left.length - 6; i >= 0; i -= 2) ctx.lineTo(left[i], left[i + 1]);
        ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
        ctx.lineTo(boreX, boreY + boreH);
        ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
        ctx.lineTo(leftExitX, leftExitY);
        ctx.lineTo(leftPreExitX, leftPreExitY);
      } else {
        ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
        ctx.lineTo(boreX, boreY + boreH);
        ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
        ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
      }
    } else {
      ctx.lineTo(cylinderX + sleeveL, cylinderSkirtBottomY);
      ctx.lineTo(boreX, boreY + boreH);
      ctx.lineTo(leftSpurLowerX, leftSpurLowerY);
      ctx.lineTo(leftSpurUpperX, leftSpurUpperY);
      ctx.lineTo(boreX, chamberLeftY);
    }
  };

  // Рёбра охлаждения и свечение накала — под газовыми полостями (thermal-render.js).
  const thermalGeom = {
    boreX, boreY, boreW, boreH, rightWallX, rightSpurTopY, rightSpurBottomY, rightSpurOuterX,
    rightSpurOutTopY, rightSpurOutBottomY, rightSpurKneeX,
    cylinderSkirtBottomY, sparkX: cylinderX + cylinderW * 0.5,
    tube: getTransferTubeOutline(),
    strokePath: drawGrayStrokePath
  };
  drawThermalBody(thermalGeom);

  ctx.fillStyle = "#5a636f";
  ctx.beginPath();
  drawGrayFillPath();
  ctx.fill();

  const bodyStroke = engineGeom.bodyStroke ?? 2;
  if (bodyStroke > 0) {
    // Стенки: цвет по температуре зоны (холодные — прежний серо-голубой #7a8a9a).
    drawThermalWalls(thermalGeom, bodyStroke);
  }

  const sparkX = cylinderX + cylinderW * 0.5;
  const sparkGapHalf = 9;
  ctx.strokeStyle = "#23344d";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(sparkX - sparkGapHalf, cylHeadTopY);
  ctx.lineTo(sparkX + sparkGapHalf, cylHeadTopY);
  ctx.stroke();

  // Spark plug: terminal + shell/thread + insulator + electrodes.
  const sparkTipY = cylinderY + 18;
  const sparkBodyTopY = cylHeadTopY - 34;
  const threadTopY = sparkBodyTopY + 20;
  const threadBottomY = sparkTipY - 8;
  const insulatorTopY = sparkTipY - 8;
  ctx.fillStyle = "#cfd6e3";
  ctx.fillRect(sparkX - 7, sparkBodyTopY - 12, 14, 12);
  ctx.fillRect(sparkX - 10, sparkBodyTopY, 20, 16);
  ctx.fillStyle = "#8f9fb8";
  ctx.fillRect(sparkX - 14, sparkBodyTopY + 12, 28, 9);
  ctx.fillRect(sparkX - 8, threadTopY, 16, threadBottomY - threadTopY);
  ctx.fillStyle = "#b3c0d4";
  for (let y = threadTopY + 1; y < threadBottomY; y += 3) {
    ctx.fillRect(sparkX - 9, y, 18, 1);
  }
  ctx.fillStyle = "#f2f5fa";
  ctx.fillRect(sparkX - 2, insulatorTopY, 4, sparkTipY - insulatorTopY - 2);
  ctx.fillStyle = "#ffd88a";
  ctx.fillRect(sparkX - 1, sparkTipY - 4, 2, 4);
  ctx.strokeStyle = "#ffd88a";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(sparkX + 4, sparkTipY - 3);
  ctx.lineTo(sparkX + 1, sparkTipY);
  ctx.stroke();
  // Износ цилиндра, прокладки, свечи, сальников (wear-effects.js).
  drawWearEngineOverlay(sparkX, sparkTipY);

  const pistonInset = Math.max(6, Math.min(42, engineGeom.pistonInset ?? 18));
  const pistonLeft = cylinderX + pistonInset;
  const pistonRight = cylinderX + cylinderW - pistonInset;
  const pistonBottom = pistonY + engineGeom.pistonHeight;
  const pistonW = Math.max(6, pistonRight - pistonLeft);
  const crownR = Math.max(0, Math.min(engineGeom.pistonCrownR ?? 0, Math.min(20, pistonW * 0.45)));
  const skirtConcavity = Math.max(0, Math.min(engineGeom.pistonHeight * 0.42, pistonW * 0.28, 22));
  const pistonCenterX = (pistonLeft + pistonRight) * 0.5;
  ctx.fillStyle = getPistonFillStyle(pistonY, pistonBottom);
  ctx.strokeStyle = "#9aa9c0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (crownR > 0.1) {
    ctx.moveTo(pistonLeft, pistonBottom);
    ctx.lineTo(pistonLeft, pistonY + crownR);
    ctx.quadraticCurveTo(pistonLeft, pistonY, pistonLeft + crownR, pistonY);
    ctx.lineTo(pistonRight - crownR, pistonY);
    ctx.quadraticCurveTo(pistonRight, pistonY, pistonRight, pistonY + crownR);
    ctx.lineTo(pistonRight, pistonBottom);
    ctx.quadraticCurveTo(pistonCenterX, pistonBottom - skirtConcavity, pistonLeft, pistonBottom);
  } else {
    ctx.moveTo(pistonLeft, pistonBottom);
    ctx.lineTo(pistonLeft, pistonY);
    ctx.lineTo(pistonRight, pistonY);
    ctx.lineTo(pistonRight, pistonBottom);
    ctx.quadraticCurveTo(pistonCenterX, pistonBottom - skirtConcavity, pistonLeft, pistonBottom);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  drawPistonRing(pistonLeft, pistonRight, pistonY);
  // Износ и поломки поршня и кольца (wear-effects.js).
  drawWearPistonOverlay(pistonLeft, pistonRight, pistonY, pistonBottom);
  drawScuffAndSeizure(thermalGeom);

  // Коленвал, шатун, пальцы; при обрыве — обломки и осколки (crank-render.js).
  drawCrankAndRod(pistonY);

  // Spark flash is rendered in front of bore/piston.
  if (engine.sparkFlash > 0.01) {
    const flash = Math.max(0, Math.min(2.0, engine.sparkFlash));
    const radius = 4 + flash * 10;
    const alpha = Math.min(0.95, 0.16 + flash * 0.5);
    ctx.beginPath();
    ctx.arc(sparkX, sparkTipY + 2, radius, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 190, 95, ${alpha})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(sparkX, sparkTipY + 2, radius * 0.5, 0, Math.PI * 2);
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
  const keys = flowField && flowField.regionVolumeKey;
  if (!keys || !gasModel || !gasModel.vol) return phis;
  for (let r = 1; r <= 4; r += 1) {
    const v = gasModel.vol[keys[r]];
    if (!v || v.a <= 1e-12) continue;
    phis[r] = Math.max(0, (AFR_STOICH * v.f) / v.a);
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
  for (const p of mixtureParticles) {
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
  if (typeof isElectricStarterEnabled === "function" && isElectricStarterEnabled()) {
    drawElectricStarterMotor();
    return;
  }
  if (typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive()) {
    drawYzKickStarter();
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
    if (typeof drawMobileHandlebar === "function") drawMobileHandlebar();
    return;
  }
  drawHandlebar();
}

function setStatText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/** Словесная оценка состава заряда по коэффициенту избытка воздуха λ = AFR / 14.7. */
function describeMixture(afr) {
  const lambda = afr / AFR_STOICH;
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
    rpmBar.classList.toggle("hot", typeof engineThermal !== "undefined" && engineThermal.rodLoad > 0.9);
  }
  const powerKw = Math.max(0, gasModel.avgPower) / 1000;
  setStatText("enginePower", `${powerKw.toFixed(1)} кВт (${(powerKw * 1.36).toFixed(1)} л.с.)`);
  const dims = getEngineDimensions();
  setStatText("displacementValue", `${(dims.displacement * 1e6).toFixed(1)} см³ (Ø${(dims.boreM * 1000).toFixed(1)} × ${(dims.strokeM * 1000).toFixed(1)} мм)`);
  setStatText("compressionRatioValue", `${dims.geometricCompressionRatio.toFixed(1)} геом. / ${dims.trappedCompressionRatio.toFixed(1)} эфф.`);
  if (gasModel.initialized && typeof exhaustPipe !== "undefined" && exhaustPipe.initialized) {
    const w = gasModel.portWave;
    const kind = "резонатор";
    setStatText("exhaustPipeValue", engine.rpm > 300
      ? `${kind}; у окна ${(w.min / 1e5).toFixed(2)}…${(w.max / 1e5).toFixed(2)} бар, возврат выброшенного топлива ${Math.round(engine.uiReturnedFuel * 100)}%, потери ${Math.round(engine.uiLostFuel * 100)}%`
      : `${kind}, ${(exhaustPipe.length * 1000).toFixed(0)} мм от фланца`);
  }
  if (gasModel.initialized) {
    setStatText("crankcaseRatioValue", `${gasModel.primaryCompressionRatio.toFixed(2)} (картер в НМТ ${(gasModel.crankcaseMinVolume * 1e6).toFixed(0)} см³)`);
  }
  // Состав реально запертого в цилиндре заряда на момент искры (из термодинамической модели).
  const avgAfr = getAverageChamberAirFuelRatio(performance.now());
  let quality = "-";
  // Единичный пропуск — не повод: на холостом 2Т вспыхивает через цикл («четырёхтактит»).
  // Пропуски показываем только при устойчиво высокой их доле, с теми же порогами, что и «Состояние».
  const cs = gasModel.combustionStats;
  const misLimit = getThrottle() > 0.08 ? 0.12 : 0.88;
  const misfiring = engine.rpm > 300 && cs && cs.misRate > misLimit;
  if (Number.isFinite(avgAfr)) quality = `${avgAfr.toFixed(1)}:1 — ${describeMixture(avgAfr)}${misfiring ? ", пропуски" : ""}`;
  else if (misfiring) quality = "пропуски зажигания";
  setStatText("mixtureQuality", quality);
  const dtNotes = isFullDrivetrainActive() ? describeDrivetrain() : "";
  const cond = describeEngineCondition();
  setStatText("thermalCondition", describeThermalCondition());
  setStatText("engineCondition", dtNotes ? (cond === "исправен" ? dtNotes : `${cond}; ${dtNotes}`) : cond);
  if (isFullDrivetrainActive()) {
    const d = drivetrain;
    setStatText("hudGear", d.shiftTimer > 0 ? `${getGearLabel(d.targetGear)}…` : getGearLabel(d.gear));
    setStatText("hudSpeed", `${(d.v * 3.6).toFixed(0)} км/ч`);
    const ratio = getTotalDriveRatio();
    const wheelRpm = (d.omegaW * 60) / (2 * Math.PI);
    setStatText("transmissionReadout", [
      `Передача: ${getGearLabel(d.gear)}${ratio > 0 ? ` (общее ${ratio.toFixed(2)})` : ""}, рычаг ${Math.round(d.lever * 100)}%`,
      `Сцепление: ${d.locked ? "сцеплено" : "проскальзывает"}, запас ${(d.clutchCap * drivetrainSpec.primary).toFixed(0)} Н·м на валу КПП, диски ${Math.round(d.clutchT - 273.15)} °C, пробуксовка ${(d.slipPower / 1000).toFixed(2)} кВт`,
      `Колесо: ${wheelRpm.toFixed(0)} об/мин, момент ${d.wheelTorque.toFixed(0)} Н·м, тяга ${d.tireForce.toFixed(0)} Н`,
      `Скорость ${(d.v * 3.6).toFixed(1)} км/ч, пройдено ${(d.distanceM / 1000).toFixed(2)} км`
    ].join("\n"));
  }
  updateThermalReadout();
  if (typeof updateElectricStarterReadout === "function") updateElectricStarterReadout();
}
