import { REG } from "../registry.ts";
import { coreInput } from "../../engine-core/env.ts";
import { engineGeom } from "./engine-state.ts";
import { getThrottle } from "./controls.ts";
import { clamp01 } from "./engine-geometry.ts";
import { PWK38S, areaToJetNumber, bowlLevel, carbStep, createCarbState, fillBowl, fuelProps, type CarbState as ModelState, type CarbTune } from "../../engine-core/carb-model.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "CARB_DEFAULTS", { get: () => CARB_DEFAULTS, configurable: true, enumerable: true });
REG.getCarbSettings = getCarbSettings;
REG.toggleFuelTap = toggleFuelTap;
REG.getCarbLayout = getCarbLayout;
REG.isFuelTapHit = isFuelTapHit;


/**
 * Карбюратор Keihin PWK38S (как на YZ125) + топливный краник. Физика — js/engine-core/carb-model.ts
 * (общая с FCR у 4Т): бензин подсасывает разрежение у среза распылителя (скорость воздуха под
 * золотником), у выхода ХХ (разрежение во впуске) и у power jet; сколько его течёт, задают реальные
 * детали — жиклёры, игла в распылителе, воздушный винт, воздушный жиклёр эмульсии, поплавок.
 * Никакого «целевого состава» нет: смесь получается такой, какой её делает поток.
 *
 *   бак ─[краник]─ шланг ─[игольчатый клапан поплавка]→ поплавковая камера
 *   камера ─[главный жиклёр]→ эмульсия ─[игла в распылителе]→ под золотник
 *   камера ─[жиклёр ХХ]→ эмульсия (+воздух через винт качества) → выход ХХ и байпас
 *   камера ─[power jet]→ распылитель в потолке диффузора (только на большом расходе)
 *
 * Обратный выброс из впуска через карбюратор уносит смесь в раструб; бензин, вытянутый из
 * распылителя обратным потоком, тоже уходит туда. Это «облако» у раструба (stand-off) частично
 * засасывается обратно следующим прямым потоком, остальное рассеивается.
 */

// Состав, которым нормируется подача масла со смесью (масло в бензине 1:N при этом составе даёт
// штатную подачу), и смесь, оставшаяся во впуске заглушенного мотора.
const CARB_CALIBRATION_AFR = 15;

// Штатные настройки PWK38S (YZ125 2026, мануал): главный #178, воздушный главный #200, игла N3EW
// (клипса 2), жиклёр ХХ #65, винт качества 1⅜, power jet #95, поплавок 5.5 мм, срез #7.
const CARB_DEFAULTS = {
  idleScrewTurns: 0.8,
  airScrewTurns: 1.375,
  pilotJet: 65,
  mainJet: 178,
  mainAirJet: 200,
  needleClip: 2,
  needleD: 2.725,
  needleTaper: 1.35,
  cutaway: 7,
  floatHeight: 5.5,
  powerJet: 95
};

/** Настройки карбюратора (как в панели). */
export interface CarbSettings extends CarbTune {
  airScrewTurns: number;
}

export interface CarbState extends ModelState {
  /** Бензин в облаке у раструба (обратный выброс), кг. */
  bellFuel: number;
  lineFlowPhase: number;
  airFlowPhase: number;
  /** Время последней отрисовки (анимация потока на рисунке), мс. */
  lastDrawMs?: number;
}

const carbState: CarbState = Object.assign(createCarbState(), { bellFuel: 0, lineFlowPhase: 0, airFlowPhase: 0 });
const carbSpec = PWK38S;

function readCarbInput(input: { value: string } | null, fallback: number, min: number, max: number): number {
  const v = Number(input?.value);
  return Number.isFinite(v) && input?.value !== "" ? Math.max(min, Math.min(max, v)) : fallback;
}

/** Текущие настройки карбюратора из панели. */
function getCarbSettings(): CarbSettings {
  const D = CARB_DEFAULTS;
  const air = readCarbInput(coreInput("airScrew"), D.airScrewTurns, 0, 6);
  return {
    airScrewTurns: air,
    airScrew: air,
    pilotJet: readCarbInput(coreInput("pilotJet"), D.pilotJet, 20, 120),
    mainJet: readCarbInput(coreInput("mainJet"), D.mainJet, 100, 260),
    mainAirJet: readCarbInput(coreInput("mainAirJet"), D.mainAirJet, 50, 300),
    needleClip: Math.round(readCarbInput(coreInput("needleClip"), D.needleClip, 1, 5)),
    needleD: readCarbInput(coreInput("needleD"), D.needleD, 2.6, 2.85),
    needleTaper: readCarbInput(coreInput("needleTaper"), D.needleTaper, 0.3, 2),
    cutaway: readCarbInput(coreInput("cutaway"), D.cutaway, 3, 9),
    floatHeight: readCarbInput(coreInput("floatHeight"), D.floatHeight, 2, 10),
    powerJet: readCarbInput(coreInput("powerJet"), D.powerJet, 0, 150)
  };
}

function initCarburetor(): void {
  fillBowl(carbSpec, getCarbSettings(), carbState, fuelProps(293).rho);
  carbState.bellFuel = 0;
}

function getBowlFuelLevelM(): number {
  return bowlLevel(carbSpec, carbState, fuelProps(293).rho);
}

/** Номер жиклёра = диаметр в сотых долях мм (как маркирует Keihin). */
function jetAreaToNumber(area: number): number {
  return areaToJetNumber(area);
}

// Облако у раструба: масса воздуха, с которой оно перемешано, и время рассеяния.
const BELL_AIR_KG = 7e-5;
const BELL_RECAPTURE = 0.85;
const BELL_DISPERSE_S = 0.4;

/**
 * Один физический подшаг. mTh — расход воздуха через щель золотника (кг/с, + к мотору).
 * Возвращает массу бензина (кг), ушедшую во впуск (вместе с вернувшимся из облака).
 */
function stepCarburetor(dt: number, intake: { p: number }, mTh: number, P: { carbTune: CarbSettings; ambientT: number; fuelT: number; lift: number }): number {
  const out = carbStep(carbSpec, P.carbTune, carbState, { p0: REG.P_AMB, T0: P.ambientT, pMan: intake.p, mAir: mTh, lift: P.lift, fuelT: P.fuelT }, dt);
  let toEngine = 0;
  if (mTh >= 0) toEngine += out.fuel;
  else carbState.bellFuel += out.fuel;
  if (carbState.bellFuel > 0) {
    if (mTh > 0) {
      const rec = carbState.bellFuel * Math.min(1, (mTh * dt) / BELL_AIR_KG);
      carbState.bellFuel -= rec;
      toEngine += rec * BELL_RECAPTURE;
    }
    carbState.bellFuel *= Math.max(0, 1 - dt / BELL_DISPERSE_S);
  }
  return toEngine;
}

/** Обратный выброс из впуска: бензин из выброшенной смеси — в облако у раструба. */
function addBellFuel(m: number): void {
  if (m > 0) carbState.bellFuel += m;
}

function setFuelTapOpen(open: boolean): void {
  carbState.tapOpen = Boolean(open);
}

function toggleFuelTap(): void {
  setFuelTapOpen(!carbState.tapOpen);
}

// ───────────────────────────── геометрия на холсте ─────────────────────────────

function getCarbSlideLiftFraction(): number {
  const thr = Math.max(getThrottle(), REG.getIdleThrottleBase());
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
  // Камера — как на рисунке carb-section.js (мм от выходной грани золотника на оси диффузора).
  const k = H / (carbSpec.boreM * 1000);
  const R = carbSpec.boreM * 500;
  const mid = (T + B) / 2;
  const bowl = { x0: slideX1 - 33 * k, x1: slideX1 + 12 * k, y0: mid + (R + 7) * k, y1: mid + (R + 43) * k };
  // Длина корпуса за золотником — до фланца лепесткового пакета, не больше 24 мм.
  const outMm = Math.min(24, Math.max(10, (engineGeom.intakeRight + 1.5 - slideX1) / k - 1));
  const tank = { x0: L - 136, x1: L - 52, y0: T - 178, y1: T - 112 };
  const tap = { x: tank.x0 + 22, y: T - 62, r: 13 };
  return {
    L, T, B, H, slideX0, slideX1, needleX,
    mouthX: L - 36,
    pilotX: slideX1 + 12,
    towerTop: T - H - 26,
    bowl, tank, tap,
    /** Масштаб рисунка карбюратора (carb-section.js): px на мм. */
    pxPerMm: k,
    outMm
  };
}

/** Граница, с которой начинается область впуска в поле течения: сразу за золотником. */
function getCarbSlideDownstreamX(): number {
  return getCarbLayout().slideX1;
}

/** Щель под золотником (px): здесь воздух подхватывает топливо из распылителя. */
function getCarbSlideGap() {
  const lay = getCarbLayout();
  const gap = lay.H * getCarbSlideLiftFraction();
  return { x: lay.slideX1, top: lay.B - gap, bottom: lay.B };
}

function isFuelTapHit(x: number, y: number): boolean {
  const tap = getCarbLayout().tap;
  return Math.hypot(x - tap.x, y - tap.y) <= tap.r + 6;
}

// ───────────────────────────── отрисовка ─────────────────────────────


const modulesHost = globalThis as unknown as { TwostrokeModules?: Record<string, unknown> };
modulesHost.TwostrokeModules = modulesHost.TwostrokeModules || {};
modulesHost.TwostrokeModules.carburetor = { carbSpec, carbState, CARB_DEFAULTS, getCarbSettings, toggleFuelTap: REG.toggleFuelTap, setFuelTapOpen };

Object.defineProperty(REG, "CARB_DEFAULTS", { value: CARB_DEFAULTS, writable: false, configurable: true, enumerable: true });

export { CARB_CALIBRATION_AFR, CARB_DEFAULTS, addBellFuel, carbSpec, carbState, getBowlFuelLevelM, getCarbLayout, getCarbSettings, getCarbSlideDownstreamX, getCarbSlideGap, getCarbSlideLiftFraction, initCarburetor, isFuelTapHit, jetAreaToNumber, readCarbInput, setFuelTapOpen, stepCarburetor, toggleFuelTap };
