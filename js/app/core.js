import { REG } from "../engine-core/registry.ts";
import { CHAMBER_RATIO_AVG_WINDOW_MS, CHAMBER_TOP_LEFT_CORNER_RADIUS, CHAMBER_TOP_RIGHT_CORNER_RADIUS, ambientPressure, engine, engineGeom, isKillSwitchActive, kickStarter, killSwitch, reedValveLift, refreshChamberCornerRadii, throttleHandle } from "../engine-core/two-stroke/engine-state.ts";
import { EngineModel } from "../engine-core/geometry/engine-model.js";

const canvas = document.getElementById("simCanvas");
const ctx = canvas.getContext("2d");
const canvasWrap = document.querySelector(".canvas-wrap");

const throttleSpeedInput = document.getElementById("throttle");
const masterVolumeInput = document.getElementById("masterVolume");
// Карбюратор: винт ХХ (упор золотника), винт качества (воздух канала ХХ), жиклёры, игла.
const idleScrewInput = document.getElementById("idleScrew");
const airScrewInput = document.getElementById("airScrew");
const pilotJetInput = document.getElementById("pilotJet");
const mainJetInput = document.getElementById("mainJet");
const needleClipInput = document.getElementById("needleClip");
const newRoarModeInput = document.getElementById("newRoarMode");
const mobileMenuBtn = document.getElementById("mobileMenuBtn");
const mobileMenuBackdrop = document.getElementById("mobileMenuBackdrop");

const rpmValueLabel = document.getElementById("rpmValue");
const simplifiedPhysicsInput = document.getElementById("simplifiedPhysics");
const pressureVisualGainInput = document.getElementById("pressureVisualGain");
const mixtureRadiusInput = document.getElementById("mixtureRadius");
const timeScaleInput = document.getElementById("timeScale");

const timeScaleValueLabel = document.getElementById("timeScaleValue");

const sharedEditorConfig = globalThis.GeometrySharedConfig?.getEditorConfig
  ? globalThis.GeometrySharedConfig.getEditorConfig()
  : null;
const sharedPressureConfig = sharedEditorConfig?.pressure || null;
const sharedParticlesConfig = sharedEditorConfig?.particles || null;

const mixtureParticles = [];
// Предел числа частиц-меток газа (масса одной частицы подбирается под это число).
const MAX_PARTICLES = 2600;
const MAX_PARTICLES_SIMPLIFIED = 1000;
// Условная "единица топлива" для громкости отстрелов в звуковой модели.
const MIXTURE_FUEL_UNIT = 0.002;
// Радиус частиц (только визуально — частицы являются метками массы, а не шарами).
let mixtureParticleRadius = 2.5;

// Глобальный сдвиг RPM для звуковой модели.
const AUDIO_RPM_SHIFT = 0;
// Базовый коэффициент мастер-громкости.
const MASTER_VOLUME_BASE_GAIN = 1.25;
// Множитель короткой длительности щелчка взрыва (1.0 = базовая длительность).
const COMBUSTION_CLICK_DURATION_MULTIPLIER = 7.5;
// Множитель количества щелчков звука на один акт сгорания смеси.
const COMBUSTION_CLICK_COUNT_MULTIPLIER = 1.0;
// Скрытый коэффициент агрессии рёва (снижен для стабильности звука).
const ROAR_AGGRESSION_MULTIPLIER = 9.0;
// Скрытый коэффициент громкости слоя рёва.
const ROAR_VOLUME_MULTIPLIER = 1.9;
// Умная склейка плотной очереди щелчков: окно агрегации событий (в секундах симуляции).
const COMBUSTION_QUEUE_MERGE_WINDOW_BASE_SEC = 0.00045;
const COMBUSTION_QUEUE_MERGE_WINDOW_MAX_SEC = 0.0048;
const COMBUSTION_QUEUE_MERGE_WINDOW_RPM_GAIN_SEC = 0.0046;
// Порог и насыщение по длине очереди для усиления склейки (снижено для стабильности).
const COMBUSTION_QUEUE_MERGE_PRESSURE_START = 80;
const COMBUSTION_QUEUE_MERGE_PRESSURE_FULL = 550;
const COMBUSTION_QUEUE_MERGE_RPM_START = 5200;
const COMBUSTION_QUEUE_MERGE_RPM_FULL = 9200;
const COMBUSTION_QUEUE_MERGE_EVENTS_BASE = 10;
const COMBUSTION_QUEUE_MERGE_EVENTS_TOP = 44;
const COMBUSTION_QUEUE_MERGE_EVENTS_HARD_CAP = 52;

const PARTICLE_SPECIES = {
  OXYGEN: "O",
  FUEL: "F",
  EXHAUST: "E"
};
const SPECIES_MASS = {
  [PARTICLE_SPECIES.OXYGEN]: 1.0,
  [PARTICLE_SPECIES.FUEL]: 1.18,
  [PARTICLE_SPECIES.EXHAUST]: 1.06
};

function getLegacyKindFromSpecies(species) {
  if (species === PARTICLE_SPECIES.FUEL) return "fuel";
  if (species === PARTICLE_SPECIES.EXHAUST) return "exhaust";
  return "air";
}

function getLegacyStateFromSpecies(species) {
  return species === PARTICLE_SPECIES.EXHAUST ? "burnt" : "fresh";
}

function normalizeParticleSpecies(p) {
  if (p.species === PARTICLE_SPECIES.OXYGEN
    || p.species === PARTICLE_SPECIES.FUEL
    || p.species === PARTICLE_SPECIES.EXHAUST) {
    p.kind = getLegacyKindFromSpecies(p.species);
    p.state = getLegacyStateFromSpecies(p.species);
    p.mass = p.mass ?? SPECIES_MASS[p.species];
    p.temperatureProxy = p.temperatureProxy ?? (p.species === PARTICLE_SPECIES.EXHAUST ? 1.8 : 1.0);
    return p;
  }
  if (p.state === "burnt") {
    p.species = PARTICLE_SPECIES.EXHAUST;
  } else if (p.kind === "fuel") {
    p.species = PARTICLE_SPECIES.FUEL;
  } else {
    p.species = PARTICLE_SPECIES.OXYGEN;
  }
  p.kind = getLegacyKindFromSpecies(p.species);
  p.state = getLegacyStateFromSpecies(p.species);
  p.mass = p.mass ?? SPECIES_MASS[p.species];
  p.temperatureProxy = p.temperatureProxy ?? (p.species === PARTICLE_SPECIES.EXHAUST ? 1.8 : 1.0);
  return p;
}

function createGasParticle(species, x, y, vx, vy, radius, ttl, zone = "gray") {
  return {
    species,
    kind: getLegacyKindFromSpecies(species),
    state: getLegacyStateFromSpecies(species),
    zone,
    x,
    y,
    vx,
    vy,
    radius,
    mass: SPECIES_MASS[species],
    temperatureProxy: species === PARTICLE_SPECIES.EXHAUST ? 1.8 : 1.0,
    reactiveFlag: species !== PARTICLE_SPECIES.EXHAUST,
    age: 0,
    life: 0,
    ttl
  };
}

const exhaustPort = EngineModel.exhaustPort;
const intakeMouth = EngineModel.intakeMouth;
const intakePort = EngineModel.intakePort;
const staticWalls = EngineModel.staticWalls;
const exhaustBaseGeom = EngineModel.exhaustBaseGeom;


const REED_START_SHIFT_MUL = EngineModel.REED_START_SHIFT_MUL;
const REED_START_SHIFT_STEP_PX = EngineModel.REED_START_SHIFT_STEP_PX;
const REED_START_BASE_OFFSET_FROM_PORT_X = EngineModel.REED_START_BASE_OFFSET_FROM_PORT_X;

function getCrankcaseGasLeftBoundaryX(y, radiusAdjust = 0) {
  return EngineModel.getCrankcaseGasLeftBoundaryX(y, radiusAdjust);
}


// Подъём лепестков (0..1) считается в gas-model.js из перепада давлений.
function getReedValveOpenAmount() {
  return reedValveLift;
}



const kickStarterBaseGeom = {
  pivotX: engineGeom.crankcaseCx + engineGeom.crankcaseRx + 36,
  pivotY: engineGeom.crankcaseCy + 16,
  length: 84
};


const throttleBaseGeom = {
  pivotX: kickStarter.pivotX + 138,
  pivotY: kickStarter.pivotY + 4,
  radius: 16
};

const yz125ThrottleDynamics = {
  openAttack: 0.08,
  openHold: 0.48,
  openRelease: 0.36,
  closeAttack: 0.03,
  closeRelease: 0.3,
  openTriggerDelta: 0.018,
  closeTriggerDelta: 0.014
};

const engineAudio = {
  ctx: null,
  masterGain: null,
  exhaustLP: null,
  compressor: null,
  intakeNoiseGain: null,
  mechOsc: null,
  mechGain: null,
  limiterRoarGain: null,
  limiterRoarBand: null,
  limiterRoarToneA: null,
  limiterRoarToneB: null,
  limiterRoarToneBand: null,
  limiterRoarToneGain: null,
  highWhineA: null,
  highWhineB: null,
  highWhineBand: null,
  highWhineGain: null,
  highBedGain: null,
  highBedBand: null,
  noiseBuffer: null,
  throttleVel: 0,
  lastThrottle: 0,
  lastAudioNow: 0,
  openEventTime: 99,
  closeEventTime: 99,
  openEventStrength: 0,
  closeEventStrength: 0,
  openEnv: 0,
  closeEnv: 0,
  lastCombustionEventAudioTime: 0,
  initialized: false
};
const combustionAudioQueue = [];
const combustionAudioScheduler = {
  lookAheadSec: 0.35,
  minLeadSec: 0.009,
  minEventSpacingSec: 0.0012,
  maxQueueSize: 1500
};

let lastTime = performance.now();
let simClockSec = 0;
let statsUpdateTimerSec = 0;
const unifiedGrayHitCanvas = document.createElement("canvas");
const unifiedGrayHitCtx = unifiedGrayHitCanvas.getContext("2d");
let unifiedGrayPath = null;
// Карта давления для отрисовки: избыточное давление каждого объёма газа (бар).
const pressureField = {
  cell: 10,
  cols: 0,
  rows: 0,
  values: null,
  mask: null,
  cylinderAbsPressure: ambientPressure,
  crankcaseAbsPressure: ambientPressure
};
// Яркость карты давления — только визуальная; по умолчанию минимальная, чтобы карта не
// забивала частицы (не сохраняется между запусками).
let PRESSURE_VISUAL_GAIN = 0.2;

function applyPressureSettingsFromInputs() {
  if (pressureVisualGainInput) {
    const v = Number(pressureVisualGainInput.value);
    if (Number.isFinite(v)) PRESSURE_VISUAL_GAIN = Math.max(0.2, Math.min(2.5, v));
  }
}

function applyMixtureSettingsFromInputs() {
  if (mixtureRadiusInput) {
    const v = Number(mixtureRadiusInput.value);
    if (Number.isFinite(v)) {
      mixtureParticleRadius = Math.max(1, Math.min(8, v));
      for (const p of mixtureParticles) p.radius = mixtureParticleRadius;
    }
  }
  if (timeScaleValueLabel) {
    const scale = typeof REG.getTimeScale === "function" ? REG.getTimeScale() : 1;
    timeScaleValueLabel.textContent = scale > 0.99 ? "реальное время" : `×${scale < 0.1 ? scale.toFixed(3) : scale.toFixed(2)}`;
  }
}

function initPressureSettingsControls() {
  if (pressureVisualGainInput) {
    pressureVisualGainInput.value = String(PRESSURE_VISUAL_GAIN);
    pressureVisualGainInput.addEventListener("input", applyPressureSettingsFromInputs);
  }
  applyPressureSettingsFromInputs();
}

function initMixtureSettingsControls() {
  if (mixtureRadiusInput) {
    mixtureRadiusInput.value = String(mixtureParticleRadius);
    mixtureRadiusInput.addEventListener("input", applyMixtureSettingsFromInputs);
  }
  if (timeScaleInput) timeScaleInput.addEventListener("input", applyMixtureSettingsFromInputs);
  applyMixtureSettingsFromInputs();
}


/** @type {number | null} */
let activePointerId = null;
const mobileGesturePointers = new Map();
const mobileView = {
  scale: 1,
  minScale: 0.45,
  maxScale: 1.8,
  tx: 0,
  ty: 0,
  panStartX: 0,
  panStartY: 0,
  panStartTx: 0,
  panStartTy: 0,
  pinchStartDist: 0,
  pinchStartScale: 1,
  pinchStartTx: 0,
  pinchStartTy: 0,
  pinchStartMidX: 0,
  pinchStartMidY: 0
};
const desktopView = {
  scale: 1.18,
  minScale: 0.75,
  maxScale: 2.4,
  tx: 0,
  ty: 0
};
const desktopPan = {
  active: false,
  pointerId: null,
  startX: 0,
  startY: 0,
  startTx: 0,
  startTy: 0
};
const keyboardKick = {
  lastHitMs: 0
};

const isMobileDevice = (() => {
  const ua = navigator.userAgent || "";
  return window.matchMedia("(pointer: coarse)").matches
    || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
})();

/** На телефоне меню перекрывает сцену — закрываем его при смене раскладки. */
function closeMobileMenu() {
  if (isMobileDevice) document.body.classList.remove("menu-open");
}

function getWorldFromClient(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((clientX - rect.left) / rect.width) * canvas.width,
    y: ((clientY - rect.top) / rect.height) * canvas.height
  };
}

function clampMobileViewTransform() {
  const scaledW = canvas.width * mobileView.scale;
  const scaledH = canvas.height * mobileView.scale;
  const minTx = Math.min(0, window.innerWidth - scaledW);
  const minTy = Math.min(0, window.innerHeight - scaledH);
  mobileView.tx = Math.max(minTx, Math.min(0, mobileView.tx));
  mobileView.ty = Math.max(minTy, Math.min(0, mobileView.ty));
}

function applyMobileViewTransform() {
  if (!isMobileDevice) return;
  clampMobileViewTransform();
  canvas.style.transformOrigin = "0 0";
  canvas.style.transform = `translate(${mobileView.tx}px, ${mobileView.ty}px) scale(${mobileView.scale})`;
}

function clampDesktopViewTransform() {
  const wrapRect = canvasWrap.getBoundingClientRect();
  const minScaleCover = Math.max(
    wrapRect.width / Math.max(1, canvas.width),
    wrapRect.height / Math.max(1, canvas.height)
  );
  desktopView.minScale = minScaleCover;
  desktopView.scale = Math.max(desktopView.minScale, Math.min(desktopView.maxScale, desktopView.scale));
  const scaledW = canvas.width * desktopView.scale;
  const scaledH = canvas.height * desktopView.scale;
  const minTx = Math.min(0, wrapRect.width - scaledW);
  const minTy = Math.min(0, wrapRect.height - scaledH);
  desktopView.tx = Math.max(minTx, Math.min(0, desktopView.tx));
  desktopView.ty = Math.max(minTy, Math.min(0, desktopView.ty));
}

function applyDesktopViewTransform() {
  if (isMobileDevice) return;
  clampDesktopViewTransform();
  canvas.style.transformOrigin = "0 0";
  canvas.style.transform = `translate(${desktopView.tx}px, ${desktopView.ty}px) scale(${desktopView.scale})`;
}

function getKickStarterPivotPosition() {
  return {
    x: kickStarter.pivotX,
    y: kickStarter.pivotY
  };
}

function beginMobilePan(pointer) {
  mobileView.panStartX = pointer.clientX;
  mobileView.panStartY = pointer.clientY;
  mobileView.panStartTx = mobileView.tx;
  mobileView.panStartTy = mobileView.ty;
}

function beginMobilePinch() {
  const [a, b] = [...mobileGesturePointers.values()];
  if (!a || !b) return;
  mobileView.pinchStartDist = Math.hypot(b.x - a.x, b.y - a.y);
  mobileView.pinchStartScale = mobileView.scale;
  mobileView.pinchStartTx = mobileView.tx;
  mobileView.pinchStartTy = mobileView.ty;
  mobileView.pinchStartMidX = (a.x + b.x) * 0.5;
  mobileView.pinchStartMidY = (a.y + b.y) * 0.5;
}

function updateMobilePan(pointer) {
  const dx = pointer.clientX - mobileView.panStartX;
  const dy = pointer.clientY - mobileView.panStartY;
  mobileView.tx = mobileView.panStartTx + dx;
  mobileView.ty = mobileView.panStartTy + dy;
  applyMobileViewTransform();
}

function updateMobilePinch() {
  const [a, b] = [...mobileGesturePointers.values()];
  if (!a || !b) return;
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (mobileView.pinchStartDist < 0.0001) return;
  const scaleRatio = dist / mobileView.pinchStartDist;
  const nextScale = Math.max(
    mobileView.minScale,
    Math.min(mobileView.maxScale, mobileView.pinchStartScale * scaleRatio)
  );
  const midX = (a.x + b.x) * 0.5;
  const midY = (a.y + b.y) * 0.5;
  const worldMidX = (mobileView.pinchStartMidX - mobileView.pinchStartTx) / mobileView.pinchStartScale;
  const worldMidY = (mobileView.pinchStartMidY - mobileView.pinchStartTy) / mobileView.pinchStartScale;
  mobileView.scale = nextScale;
  mobileView.tx = midX - worldMidX * nextScale;
  mobileView.ty = midY - worldMidY * nextScale;
  applyMobileViewTransform();
}

/*
 * Значения, которые меняют другие модули (ТЗ Э1.9): владелец — этот модуль, читатели импортируют
 * живую привязку (export let), пишут — только через сеттеры.
 *   lastTime, simClockSec, statsUpdateTimerSec — часы кадра (app/state/store.js);
 *   mixtureParticleRadius — радиус частиц смеси (render/gas-render.js);
 *   unifiedGrayPath — общий контур литья разреза, строится лениво (section-geometry, gas-render,
 *     exterior-render), сбрасывается при смене геометрии (geometry-editor) — см. ТЗ Э2 о компоновке в мм;
 *   activePointerId — палец/мышь, которые держат орган управления (ui/input/engine-input.ts).
 */
function setLastTime(v) { lastTime = v; }
function setSimClockSec(v) { simClockSec = v; }
function setStatsUpdateTimerSec(v) { statsUpdateTimerSec = v; }
function setMixtureParticleRadius(v) { mixtureParticleRadius = v; }
function setUnifiedGrayPath(v) { unifiedGrayPath = v; }
function setActivePointerId(v) { activePointerId = v; }

export { AUDIO_RPM_SHIFT, CHAMBER_RATIO_AVG_WINDOW_MS, CHAMBER_TOP_LEFT_CORNER_RADIUS, CHAMBER_TOP_RIGHT_CORNER_RADIUS, COMBUSTION_CLICK_COUNT_MULTIPLIER, COMBUSTION_CLICK_DURATION_MULTIPLIER, COMBUSTION_QUEUE_MERGE_EVENTS_BASE, COMBUSTION_QUEUE_MERGE_EVENTS_HARD_CAP, COMBUSTION_QUEUE_MERGE_EVENTS_TOP, COMBUSTION_QUEUE_MERGE_PRESSURE_FULL, COMBUSTION_QUEUE_MERGE_PRESSURE_START, COMBUSTION_QUEUE_MERGE_RPM_FULL, COMBUSTION_QUEUE_MERGE_RPM_START, COMBUSTION_QUEUE_MERGE_WINDOW_BASE_SEC, COMBUSTION_QUEUE_MERGE_WINDOW_MAX_SEC, COMBUSTION_QUEUE_MERGE_WINDOW_RPM_GAIN_SEC, MASTER_VOLUME_BASE_GAIN, MAX_PARTICLES, MAX_PARTICLES_SIMPLIFIED, MIXTURE_FUEL_UNIT, PARTICLE_SPECIES, PRESSURE_VISUAL_GAIN, REED_START_BASE_OFFSET_FROM_PORT_X, REED_START_SHIFT_MUL, REED_START_SHIFT_STEP_PX, ROAR_AGGRESSION_MULTIPLIER, ROAR_VOLUME_MULTIPLIER, SPECIES_MASS, activePointerId, airScrewInput, ambientPressure, applyDesktopViewTransform, applyMixtureSettingsFromInputs, applyMobileViewTransform, applyPressureSettingsFromInputs, beginMobilePan, beginMobilePinch, canvas, canvasWrap, clampDesktopViewTransform, clampMobileViewTransform, closeMobileMenu, combustionAudioQueue, combustionAudioScheduler, createGasParticle, ctx, desktopPan, desktopView, engine, engineAudio, engineGeom, exhaustBaseGeom, exhaustPort, getCrankcaseGasLeftBoundaryX, getKickStarterPivotPosition, getLegacyKindFromSpecies, getLegacyStateFromSpecies, getReedValveOpenAmount, getWorldFromClient, idleScrewInput, initMixtureSettingsControls, initPressureSettingsControls, intakeMouth, intakePort, isKillSwitchActive, isMobileDevice, keyboardKick, kickStarter, kickStarterBaseGeom, killSwitch, lastTime, mainJetInput, masterVolumeInput, mixtureParticleRadius, mixtureParticles, mixtureRadiusInput, mobileGesturePointers, mobileMenuBackdrop, mobileMenuBtn, mobileView, needleClipInput, newRoarModeInput, normalizeParticleSpecies, pilotJetInput, pressureField, pressureVisualGainInput, reedValveLift, refreshChamberCornerRadii, rpmValueLabel, setActivePointerId, setLastTime, setMixtureParticleRadius, setSimClockSec, setStatsUpdateTimerSec, setUnifiedGrayPath, sharedEditorConfig, sharedParticlesConfig, sharedPressureConfig, simClockSec, simplifiedPhysicsInput, staticWalls, statsUpdateTimerSec, throttleBaseGeom, throttleHandle, throttleSpeedInput, timeScaleInput, timeScaleValueLabel, unifiedGrayHitCanvas, unifiedGrayHitCtx, unifiedGrayPath, updateMobilePan, updateMobilePinch, yz125ThrottleDynamics };
