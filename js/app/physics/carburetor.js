/**
 * Карбюратор с плоским золотником (как у 125-кубовых двухтактных мотоциклов) + топливный краник.
 *
 *   бак ─[краник]─ шланг ─[игольчатый клапан поплавка]→ поплавковая камера
 *   поплавковая камера ─[главный жиклёр]─[игла в распылителе]→ диффузор под золотником
 *   поплавковая камера ─[жиклёр холостого хода]→ канал ХХ за золотником
 *
 * Топливо НЕ задаётся долей от воздуха. Его подсасывает разрежение в диффузоре:
 *     ṁ_топл = Cd·A_топл·√(2·ρ_топл·(Δp − ρ_топл·g·h)),
 * где Δp = p_атм − p_за золотником, h — на сколько срез распылителя выше уровня в камере.
 * Воздух через щель золотника идёт по уравнению истечения газа (gas-model.js), поэтому
 * смесь сама богатеет/беднеет: при запирании щели (глубокий вакуум на сбросе газа) топливо
 * продолжает расти с Δp, а воздух — нет; при малом разрежении (прокрутка кикстартером)
 * мешает напор h; топливный столб инерционен (τ ≈ 3 мс); при обратном выбросе из картера
 * топливо не течёт.
 *
 * Настройки (панель "Карбюратор"):
 *   - главный жиклёр — ограничивает подачу на больших открытиях и полном газу;
 *   - игла (положение клипсы) — кольцевой зазор в распылителе, средние открытия;
 *   - жиклёр ХХ + винт качества (воздух в канал ХХ) — холостой ход и малые открытия;
 *   - винт ХХ — упор золотника (минимальное открытие, см. getIdleThrottleBase в main.js).
 * Базовые сечения откалиброваны так, что при настройках по умолчанию в установившемся
 * потоке смесь ≈ getCarbTargetAfr: 15 на холостом, к полному газу богаче (14.2 в диффузоре,
 * ≈12.8 в цилиндре);
 * изменения настроек смещают её.
 *
 * Камера опустошается расходом и пополняется через игольчатый клапан, который прикрывает
 * поплавок по мере подъёма уровня. Закрытый краник: мотор работает, пока в камере есть
 * бензин, затем уровень опускается до заборного отверстия главного жиклёра — смесь
 * беднеет, начинаются пропуски, мотор глохнет.
 */

const carbSpec = {
  fuelDensity: 740,          // бензин, кг/м³
  cdFuel: 0.7,               // коэффициент расхода жиклёра
  bowlAreaM2: 2.5e-4,        // сечение поплавковой камеры (маленькая камера: на закрытом кране мотор быстрее глохнет)
  floatLevelM: 0.012,        // уровень, на котором поплавок закрывает клапан (≈3 мл, ≈2.2 г)
  jetAboveLevelM: 0.0025,    // срез распылителя выше уровня топлива в камере
  pickupM: 0.0025,           // вход главного жиклёра над дном камеры
  starveBandM: 0.0012,       // в этой полосе над входом жиклёр уже глотает воздух
  floatValveBandM: 0.0008,   // уровень ниже нормы на столько — клапан открыт полностью
  tapMaxFlow: 8e-3,          // самотёк из бака через открытый краник и клапан, кг/с
  fuelTau: 0.003,            // инерция топливного столба, с
  mainJetMargin: 1.08,       // главный жиклёр чуть больше нужного: на полном газу дозирует он, а не игла
  pilotTrim: 1.0             // канал ХХ: на штатном холостом его поправка к расчётному составу (1 — без поправки)
};

// Состав на холостом и малых открытиях, под который откалиброван канал ХХ (настройки по
// умолчанию); им же нормируется подача масла со смесью.
const CARB_CALIBRATION_AFR = 15;
// Гоночный 2Т на полном газу настраивают богаче стехиометрии: лишний бензин испаряется и
// охлаждает днище, отодвигает детонацию; мощность богатой смеси максимальна около φ ≈ 1.1–1.15.
// Это состав в диффузоре; в цилиндре он ещё на ~10% богаче (возврат выброшенной смеси
// запирающей волной, плёнка), так что запертый заряд на полном газу ≈12.5–13.
const CARB_WOT_AFR = 14.2;

/**
 * Расчётный состав в диффузоре (в установившемся потоке) при подъёме золотника throttle 0..1:
 * 15 на холостом, ≈14.6 на половине подъёма, 14.2 на полном газу.
 */
function getCarbTargetAfr(throttle) {
  const x = clamp01((clamp01(throttle) - 0.05) / 0.95);
  return CARB_CALIBRATION_AFR - (CARB_CALIBRATION_AFR - CARB_WOT_AFR) * Math.pow(x, 0.7);
}
const CARB_DEFAULTS = {
  idleScrewTurns: 0.8,       // под диффузор 38 мм: ≈1700 об/мин на прогретом
  airScrewTurns: 1.5,
  pilotJet: 40,
  mainJet: 150,
  needleClip: 3
};

const carbState = {
  tapOpen: true,
  bowlFuel: 0,               // кг
  fuelFlow: 0,               // кг/с, текущий (с инерцией)
  avgFuelFlow: 0,            // кг/с, сглаженный для индикации
  inflow: 0,                 // кг/с, из бака в камеру
  jets: { main: 0, needle: 0, pilot: 0, total: 0 },
  lineFlowPhase: 0,
  airFlowPhase: 0,
  initialized: false
};

function initCarburetor() {
  carbState.bowlFuel = carbSpec.fuelDensity * carbSpec.bowlAreaM2 * carbSpec.floatLevelM;
  carbState.fuelFlow = 0;
  carbState.inflow = 0;
  carbState.initialized = true;
}

function getBowlFuelLevelM() {
  return carbState.bowlFuel / (carbSpec.fuelDensity * carbSpec.bowlAreaM2);
}

function readCarbInput(input, fallback, min, max) {
  const v = Number(input?.value);
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

/** Текущие настройки карбюратора из панели. */
function getCarbSettings() {
  return {
    airScrewTurns: readCarbInput(airScrewInput, CARB_DEFAULTS.airScrewTurns, 0, 6),
    pilotJet: readCarbInput(pilotJetInput, CARB_DEFAULTS.pilotJet, 5, 120),
    mainJet: readCarbInput(mainJetInput, CARB_DEFAULTS.mainJet, 50, 400),
    needleClip: Math.round(readCarbInput(needleClipInput, CARB_DEFAULTS.needleClip, 1, 5))
  };
}

/**
 * Винт качества (воздушный винт канала ХХ). Конус винта открывает воздушный жиклёр
 * эмульсионного канала почти пропорционально числу оборотов. Воздух в канале снижает
 * разрежение у жиклёра ХХ и разбавляет эмульсию, поэтому топлива канала ХХ ≈ 1/(1 + k·n):
 * закрыт — ×1.5, 1.5 оборота — ×1.0, 3 — ×0.75, 5 — ×0.56.
 */
const AIR_SCREW_BLEED_PER_TURN = 1 / 3;
function getAirScrewFuelFactor(turns) {
  const k = AIR_SCREW_BLEED_PER_TURN;
  return (1 + k * CARB_DEFAULTS.airScrewTurns) / (1 + k * Math.max(0, turns));
}

/** Игла: каждое положение клипсы меняет кольцевой зазор распылителя на ≈15%. */
function getNeedleClipFactor(clip) {
  return Math.max(0.3, 1 + 0.15 * (clip - CARB_DEFAULTS.needleClip));
}

/**
 * Эффективные сечения топливных каналов (м²) для открытия золотника и настроек.
 * c — переводной коэффициент: при одном и том же Δp воздух и топливо дают
 * ṁ_возд/ṁ_топл = Cd_в·A_в·√ρ_в / (Cd_т·A_т·√ρ_т).
 */
function getCarbJetAreas(throttle, settings) {
  const afr = CARB_CALIBRATION_AFR;
  const afrNow = getCarbTargetAfr(throttle);
  const c = (engineSpec.cd.throttle * Math.sqrt(RHO_AMB)) / (carbSpec.cdFuel * Math.sqrt(carbSpec.fuelDensity));
  const aIdle = getThrottleArea((CARB_DEFAULTS.idleScrewTurns * IDLE_SCREW_PERCENT_PER_TURN) / 100);
  const aFull = getThrottleArea(1);
  const aTh = getThrottleArea(throttle);
  // Базовые сечения (настройки по умолчанию): канал ХХ один кормит мотор на штатном
  // холостом, главный жиклёр чуть больше нужного — на полном газу дозирует он, а не игла.
  // Канал ХХ подгоняется по составу в цилиндре: в пульсирующем потоке на холостых смесь
  // богаче установочной (обратные выбросы через распылитель, плёнка у среза), поэтому
  // сечение меньше «стационарного».
  const pilotBase = (carbSpec.pilotTrim * c * aIdle) / afr;
  const mainBase = (carbSpec.mainJetMargin * c * aFull) / CARB_WOT_AFR;
  // Профиль иглы: зазор, при котором в сумме с каналом ХХ получается расчётный состав.
  // На холостом игла сидит в распылителе (кормит только канал ХХ), к ~3 открытиям ХХ
  // состав выходит на расчётный.
  const idleBlend = clamp01((aTh / aIdle - 1) / 2);
  const target = ((c * aTh) / afrNow) * (carbSpec.pilotTrim + (1 - carbSpec.pilotTrim) * idleBlend);
  const needed = Math.max(1e-14, target - pilotBase);
  // Игла и главный жиклёр стоят последовательно: 1/A² = 1/A_гл² + 1/A_иглы².
  const inv = 1 / (needed * needed) - 1 / (mainBase * mainBase);
  const needleBase = inv > 0 ? 1 / Math.sqrt(inv) : mainBase * 50;

  const pilot = pilotBase * Math.pow(settings.pilotJet / CARB_DEFAULTS.pilotJet, 2) * getAirScrewFuelFactor(settings.airScrewTurns);
  const main = mainBase * Math.pow(settings.mainJet / CARB_DEFAULTS.mainJet, 2);
  const needle = needleBase * getNeedleClipFactor(settings.needleClip);
  const total = pilot + 1 / Math.sqrt(1 / (main * main) + 1 / (needle * needle));
  return { main, needle, pilot, total };
}

/** Номер жиклёра = диаметр в сотых долях мм (как маркируют Mikuni/Dell'Orto). */
function jetAreaToNumber(area) {
  return Math.round(Math.sqrt((4 * area) / Math.PI) * 1e5);
}

/** Один физический подшаг: возвращает массу топлива (кг), ушедшую в диффузор. */
function stepCarburetor(dt, intake, P) {
  if (!carbState.initialized) initCarburetor();
  const rhoF = carbSpec.fuelDensity;
  const level = getBowlFuelLevelM();
  const jets = P.carbJets;
  // Разрежение у распылителя минус напор подъёма топлива до среза.
  const lift = carbSpec.floatLevelM + carbSpec.jetAboveLevelM - level;
  const dp = (P_AMB - intake.p) - rhoF * 9.81 * Math.max(0, lift);
  const pickupFactor = clamp01((level - carbSpec.pickupM) / carbSpec.starveBandM);
  const target = dp > 0 ? carbSpec.cdFuel * jets.total * Math.sqrt(2 * rhoF * dp) * pickupFactor : 0;
  carbState.fuelFlow += (target - carbState.fuelFlow) * Math.min(1, dt / carbSpec.fuelTau);
  const dmFuel = Math.max(0, Math.min(carbState.bowlFuel, carbState.fuelFlow * dt));
  carbState.bowlFuel -= dmFuel;

  // Игольчатый клапан поплавка: открыт тем сильнее, чем ниже уровень.
  const valveOpen = clamp01((carbSpec.floatLevelM - getBowlFuelLevelM()) / carbSpec.floatValveBandM);
  carbState.inflow = carbState.tapOpen ? carbSpec.tapMaxFlow * valveOpen : 0;
  carbState.bowlFuel += carbState.inflow * dt;
  return dmFuel;
}

function setFuelTapOpen(open) {
  carbState.tapOpen = Boolean(open);
}

function toggleFuelTap() {
  setFuelTapOpen(!carbState.tapOpen);
}

// ───────────────────────────── геометрия на холсте ─────────────────────────────

function getCarbSlideLiftFraction() {
  const thr = Math.max(getThrottle(), getIdleThrottleBase());
  // Ручка поднимает золотник линейно; сечение под ним — сегмент круга (getThrottleArea).
  return Math.max(0.04, clamp01(thr));
}

function getCarbLayout() {
  const L = engineGeom.intakeLeft;
  const T = engineGeom.intakeTop;
  const B = engineGeom.intakeBottom;
  const H = B - T;
  const slideX0 = L + 12;
  const slideX1 = slideX0 + 18;
  const needleX = (slideX0 + slideX1) * 0.5;
  const bowl = { x0: L - 8, x1: slideX1 + 34, y0: B + 16, y1: B + 74 };
  const tank = { x0: L - 136, x1: L - 52, y0: T - 178, y1: T - 112 };
  const tap = { x: tank.x0 + 22, y: T - 62, r: 13 };
  return {
    L, T, B, H, slideX0, slideX1, needleX,
    mouthX: L - 36,
    pilotX: slideX1 + 12,
    towerTop: T - H - 26,
    bowl, tank, tap
  };
}

/** Граница, с которой начинается область впуска в поле течения: сразу за золотником. */
function getCarbSlideDownstreamX() {
  return getCarbLayout().slideX1;
}

/** Щель под золотником (px): здесь воздух подхватывает топливо из распылителя. */
function getCarbSlideGap() {
  const lay = getCarbLayout();
  const gap = lay.H * getCarbSlideLiftFraction();
  return { x: lay.slideX1, top: lay.B - gap, bottom: lay.B };
}

function isFuelTapHit(x, y) {
  const tap = getCarbLayout().tap;
  return Math.hypot(x - tap.x, y - tap.y) <= tap.r + 6;
}

// ───────────────────────────── отрисовка ─────────────────────────────

function drawCarburetor() {
  const nowMs = performance.now();
  const realDt = Math.min(0.1, Math.max(0, (nowMs - (carbState.lastDrawMs ?? nowMs)) / 1000));
  carbState.lastDrawMs = nowMs;
  const lay = getCarbLayout();
  const { L, T, B, H, slideX0, slideX1, needleX, bowl, tank, tap } = lay;
  const metal = "#6b7685";
  const metalDark = "#4b5563";
  const edge = "#9aa8ba";
  const fuelCol = "#e0b341";
  const fuelColDark = "#a9822a";
  const level = getBowlFuelLevelM();
  const levelNorm = clamp01(level / (carbSpec.floatLevelM * 1.15));
  const bowlInnerTop = bowl.y0 + 6;
  const bowlInnerBottom = bowl.y1 - 5;
  const surfaceY = bowlInnerBottom - (bowlInnerBottom - bowlInnerTop) * levelNorm;
  const lift = getCarbSlideLiftFraction();
  const slideBottomY = T + H * (1 - lift);
  const timeScale = Math.max(0.01, getTimeScale());
  const airMdot = gasModel.frame && gasModel.frame.dt > 0 ? gasModel.frame.throttle.a / gasModel.frame.dt : 0;
  carbState.airFlowPhase = (carbState.airFlowPhase + Math.max(-60, Math.min(260, airMdot * 9000)) * realDt * timeScale) % 24;
  carbState.lineFlowPhase = (carbState.lineFlowPhase + carbState.inflow * 6000 * realDt * timeScale) % 14;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // ── Топливный шланг: бак → краник → поплавковая камера ──
  // Штуцер входит в камеру сбоку, седло клапана смотрит вниз — на него давит поплавок.
  const inletX = bowl.x0 + 10;
  const inletY = bowl.y0 + 12;
  const drawHose = (pts, filled, flowing) => {
    ctx.strokeStyle = "#202836";
    ctx.lineWidth = 7;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    if (!filled) return;
    ctx.strokeStyle = fuelCol;
    ctx.lineWidth = 3;
    if (flowing) {
      ctx.setLineDash([6, 8]);
      ctx.lineDashOffset = -carbState.lineFlowPhase;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  };
  const flowing = carbState.inflow > 1e-6;
  drawHose([[tap.x, tap.y], [tap.x, inletY], [inletX, inletY]], true, flowing);

  // Бак стоит на раме: при наклоне двигателя он остаётся горизонтальным — поворачиваем
  // его вокруг краника (сам краник остаётся на месте, по нему по-прежнему кликают).
  const tankTilt = typeof getCylinderTiltRad === "function" ? getCylinderTiltRad() : 0;
  ctx.save();
  if (tankTilt) {
    ctx.translate(tap.x, tap.y);
    ctx.rotate(-tankTilt);
    ctx.translate(-tap.x, -tap.y);
  }

  // ── Бак ──
  ctx.fillStyle = "#2a3444";
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(tank.x0, tank.y0, tank.x1 - tank.x0, tank.y1 - tank.y0);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = fuelCol;
  ctx.globalAlpha = 0.75;
  const tankFuelTop = tank.y0 + (tank.y1 - tank.y0) * 0.3;
  ctx.fillRect(tank.x0 + 2, tankFuelTop, tank.x1 - tank.x0 - 4, tank.y1 - tankFuelTop - 2);
  ctx.globalAlpha = 1;

  drawHose([[tap.x, tank.y1], [tap.x, tap.y]], true, flowing);

  // ── Краник ──
  ctx.beginPath();
  ctx.arc(tap.x, tap.y, tap.r, 0, Math.PI * 2);
  ctx.fillStyle = "#1a212c";
  ctx.fill();
  ctx.strokeStyle = carbState.tapOpen ? "#5fd28a" : "#e0605a";
  ctx.lineWidth = 3;
  ctx.stroke();
  // Флажок: вдоль шланга — открыт, поперёк — закрыт.
  const leverAngle = carbState.tapOpen ? Math.PI / 2 : 0;
  ctx.strokeStyle = "#e6ecf5";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(tap.x - Math.cos(leverAngle) * (tap.r + 7), tap.y - Math.sin(leverAngle) * (tap.r + 7));
  ctx.lineTo(tap.x + Math.cos(leverAngle) * (tap.r + 7), tap.y + Math.sin(leverAngle) * (tap.r + 7));
  ctx.stroke();
  ctx.restore(); // конец бака на раме

  // ── Корпус карбюратора: стенки диффузора, колодец золотника, поплавковая камера ──
  const bodyX0 = lay.mouthX + 6;
  const bodyX1 = bowl.x1 + 4;
  ctx.fillStyle = metal;
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  // верхняя стенка диффузора + колодец золотника
  ctx.beginPath();
  ctx.moveTo(bodyX0, T - 12);
  ctx.lineTo(slideX0 - 6, T - 12);
  ctx.lineTo(slideX0 - 6, lay.towerTop);
  ctx.lineTo(slideX1 + 6, lay.towerTop);
  ctx.lineTo(slideX1 + 6, T - 12);
  ctx.lineTo(bodyX1, T - 12);
  ctx.lineTo(bodyX1, T);
  ctx.lineTo(bodyX0, T);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // крышка колодца и трос газа
  ctx.fillStyle = metalDark;
  ctx.fillRect(slideX0 - 9, lay.towerTop - 6, slideX1 - slideX0 + 18, 7);
  ctx.strokeStyle = "#c7d0dc";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(needleX, lay.towerTop - 6);
  ctx.lineTo(needleX, lay.towerTop - 30);
  ctx.stroke();
  // нижняя стенка диффузора
  ctx.fillStyle = metal;
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(bodyX0, B, bodyX1 - bodyX0, bowl.y0 - B);
  ctx.fill();
  ctx.stroke();
  // Соединительный патрубок: от корпуса карбюратора до фланца лепесткового пакета.
  // Стенки вровень с диффузором, поверх — хомут, стягивающий резиновый патрубок.
  const flangeX = engineGeom.intakeRight + 1.5;
  if (flangeX > bodyX1 + 1) {
    const wallT = 10;
    ctx.fillStyle = "#3d4655";
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    for (const [y0, y1] of [[T - wallT, T], [B, B + wallT]]) {
      ctx.beginPath();
      ctx.rect(bodyX1, y0, flangeX - bodyX1, y1 - y0);
      ctx.fill();
      ctx.stroke();
    }
    const clampX = (bodyX1 + flangeX) * 0.5 - 3;
    ctx.fillStyle = "#aeb9c8";
    ctx.fillRect(clampX, T - wallT - 2, 6, wallT + 1);
    ctx.fillRect(clampX, B + 1, 6, wallT + 1);
  }
  // раструб на входе
  ctx.strokeStyle = edge;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(lay.mouthX - 6, T - 16);
  ctx.quadraticCurveTo(lay.mouthX + 2, T, bodyX0, T);
  ctx.moveTo(lay.mouthX - 6, B + 16);
  ctx.quadraticCurveTo(lay.mouthX + 2, B, bodyX0, B);
  ctx.stroke();

  // Воздух до золотника (атмосферная сторона): штрихи бегут со скоростью потока.
  ctx.strokeStyle = "rgba(170, 210, 255, 0.35)";
  ctx.lineWidth = 1.5;
  for (let row = 0; row < 3; row += 1) {
    const y = T + H * (0.25 + row * 0.25);
    const blocked = y < slideBottomY;
    const xEnd = blocked ? slideX0 - 2 : slideX1 + 6;
    for (let x = lay.mouthX - 20 + carbState.airFlowPhase; x < xEnd; x += 24) {
      ctx.beginPath();
      ctx.moveTo(Math.max(lay.mouthX - 8, x), y);
      ctx.lineTo(Math.min(xEnd, x + 9), y);
      ctx.stroke();
    }
  }

  // ── Распылитель (needle jet) и жиклёр ХХ: трубки из камеры в диффузор ──
  const tubeBottom = bowlInnerBottom - 6;
  const drawTube = (x, w, topY) => {
    ctx.fillStyle = "#3a4350";
    ctx.fillRect(x - w / 2 - 1.5, topY, w + 3, tubeBottom - topY);
    // топливо в трубке: при подаче — до среза, иначе на уровне камеры
    const fuelTop = carbState.fuelFlow > 1e-6 && level > carbSpec.pickupM ? topY : Math.max(topY, surfaceY);
    if (tubeBottom > fuelTop) {
      ctx.fillStyle = fuelColDark;
      ctx.fillRect(x - w / 2, fuelTop, w, tubeBottom - fuelTop);
    }
  };
  drawTube(needleX, 6, B - 2);
  drawTube(lay.pilotX, 3, B - 1);
  // главный жиклёр — латунная гайка в низу распылителя
  ctx.fillStyle = "#c9a24a";
  ctx.fillRect(needleX - 5, tubeBottom - 2, 10, 6);

  // ── Поплавковая камера ──
  ctx.fillStyle = metal;
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(bowl.x0, bowl.y0, bowl.x1 - bowl.x0, bowl.y1 - bowl.y0);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#1b2230";
  ctx.fillRect(bowl.x0 + 4, bowlInnerTop, bowl.x1 - bowl.x0 - 8, bowlInnerBottom - bowlInnerTop);
  ctx.fillStyle = fuelCol;
  ctx.globalAlpha = 0.85;
  ctx.fillRect(bowl.x0 + 4, surfaceY, bowl.x1 - bowl.x0 - 8, bowlInnerBottom - surfaceY);
  ctx.globalAlpha = 1;
  // трубки поверх топлива (видны внутри камеры)
  drawTube(needleX, 6, B - 2);
  drawTube(lay.pilotX, 3, B - 1);
  ctx.fillStyle = "#c9a24a";
  ctx.fillRect(needleX - 5, tubeBottom - 2, 10, 6);
  // Поплавок на рычаге (ось слева вверху), плавает на поверхности.
  const floatW = 22;
  const floatH = 10;
  const floatX = bowl.x1 - 10 - floatW;
  const floatY = Math.max(bowlInnerTop + 4, Math.min(bowlInnerBottom - floatH, surfaceY - floatH * 0.55));
  const pivotX = inletX + 6;
  const pivotY = inletY + 10;
  ctx.strokeStyle = "#b8c2cf";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pivotX, pivotY);
  ctx.lineTo(floatX, floatY + floatH * 0.5);
  ctx.stroke();
  ctx.fillStyle = "#d4dbe5";
  ctx.strokeStyle = "#8a96a6";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.rect(floatX, floatY, floatW, floatH);
  ctx.fill();
  ctx.stroke();
  // Игольчатый клапан: поднимается вместе с поплавком и закрывает вход.
  const valveOpen = clamp01((carbSpec.floatLevelM - level) / carbSpec.floatValveBandM);
  ctx.fillStyle = "#8a96a6";
  ctx.fillRect(inletX - 5, inletY - 4, 10, 6);           // седло
  ctx.fillStyle = "#e6ecf5";
  ctx.fillRect(inletX - 2, inletY + 2 + valveOpen * 4, 4, 7); // игла клапана
  if (flowing) {
    ctx.fillStyle = fuelCol;
    for (let k = 0; k < 3; k += 1) {
      const dy = (carbState.lineFlowPhase * 2 + k * 9) % Math.max(6, surfaceY - inletY - 8);
      ctx.beginPath();
      ctx.arc(inletX + 4, inletY + 10 + dy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ── Золотник с иглой ──
  const slideTop = slideBottomY - H - 16;
  ctx.fillStyle = "#c3ccd8";
  ctx.strokeStyle = "#7d8ba0";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  // вырез (cutaway) со стороны входа воздуха
  ctx.moveTo(slideX0, slideTop);
  ctx.lineTo(slideX1, slideTop);
  ctx.lineTo(slideX1, slideBottomY);
  ctx.lineTo(slideX0 + 6, slideBottomY);
  ctx.lineTo(slideX0, slideBottomY - 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // игла: конус, уходит в распылитель; чем выше золотник, тем больше кольцевой зазор
  // Длина такая, что при закрытом золотнике кончик стоит в распылителе у главного жиклёра.
  const needleLen = Math.max(10, tubeBottom - 12 - (T + H * 0.96));
  ctx.fillStyle = "#e9edf3";
  ctx.beginPath();
  ctx.moveTo(needleX - 2, slideBottomY);
  ctx.lineTo(needleX + 2, slideBottomY);
  ctx.lineTo(needleX + 0.6, slideBottomY + needleLen);
  ctx.lineTo(needleX - 0.6, slideBottomY + needleLen);
  ctx.closePath();
  ctx.fill();

  // Струйка топлива из распылителя и канала ХХ, пропорционально расходу.
  const spray = Math.min(1, carbState.fuelFlow / 6e-4);
  if (spray > 0.01) {
    ctx.fillStyle = `rgba(240, 200, 90, ${0.25 + spray * 0.6})`;
    ctx.beginPath();
    ctx.moveTo(needleX - 3, B - 1);
    ctx.lineTo(needleX + 3, B - 1);
    ctx.lineTo(slideX1 + 10 + spray * 26, B - 3 - spray * 6);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(lay.pilotX - 1.5, B - 1);
    ctx.lineTo(lay.pilotX + 1.5, B - 1);
    ctx.lineTo(lay.pilotX + 10 + spray * 8, B - 3);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

window.TwostrokeModules = window.TwostrokeModules || {};
window.TwostrokeModules.carburetor = { carbSpec, carbState, CARB_DEFAULTS, getCarbSettings, toggleFuelTap, setFuelTapOpen };
