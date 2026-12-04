import { REG } from "../registry.ts";
import { EngineModel } from "../geometry/engine-model.js";

Object.defineProperty(REG, "reedValveLift", { get: () => reedValveLift, set: (v) => { reedValveLift = v; }, configurable: true, enumerable: true });

/** Кнопка глушения на руле (кнопочная, без фиксации): пока нажата — CDI не даёт искру. */
const killSwitch = { key: false, pointer: false };

function isKillSwitchActive() {
  return killSwitch.key || killSwitch.pointer;
}

// Окно усреднения AFR в камере в миллисекундах для блока stats.
const CHAMBER_RATIO_AVG_WINDOW_MS = 900;

// Условное атмосферное давление модели.
const ambientPressure = 1.0;

// Геометрия двигателя загружается из js/engine-core/geometry/engine-model.js
const engineGeom = EngineModel.engineGeom;

let CHAMBER_TOP_LEFT_CORNER_RADIUS = Math.max(0, engineGeom.chamberLeftR ?? 0);

/** Сводное состояние двигателя (выход физики; его читают UI, звук и отрисовка). */
export interface EngineState {
  /** Угол коленвала, рад (0…2π), и полный угол с пуска, рад. */
  crankAngle: number;
  totalAngle: number;
  rpm: number;
  sparkedThisCycle: boolean;
  justSparked: boolean;
  sparkFlash: number;
  lastCombustedFuel: number;
  /** Абсолютные давления в цилиндре и картере, в долях атмосферы модели. */
  chamberPressure: number;
  crankcasePressure: number;
  uiLostFuel: number;
  uiReturnedFuel: number;
  /** Избыточное давление у выпускного окна, в долях атмосферы. */
  portWavePressure: number;
  /** Состав заряда в момент искры за последнее окно (для индикации). */
  chamberRatioSamples: { timeMs: number; ratio: number }[];
  /** Время последней искры на снятой свече (разборка), мс. */
  benchSpark?: number;
}

/** Рычаг кикстартера: положение и «нога» (нажатие, откидывание складной педали). */
export interface KickStarterState {
  pivotX: number;
  pivotY: number;
  length: number;
  restAngle: number;
  downAngle: number;
  press: number;
  isHolding: boolean;
  lastMoveTime: number;
  lastPress: number;
  flash: number;
  unfold?: number;
  unfoldHoldT?: number;
}

/** Ручка газа: положение 0…1 и источник управления (клавиша, мышь, палец). */
export interface ThrottleHandleState {
  pivotX: number;
  pivotY: number;
  radius: number;
  idleAngle: number;
  fullAngle: number;
  position: number;
  isHolding: boolean;
  isKeyHolding: boolean;
  pointerTarget: number | null;
}

const engine: EngineState = {
  crankAngle: 0,
  totalAngle: 0,
  rpm: 0,
  sparkedThisCycle: false,
  justSparked: false,
  sparkFlash: 0,
  lastCombustedFuel: 0,
  // Абсолютные давления, бар (выход термодинамической модели gas-model.js).
  chamberPressure: ambientPressure,
  crankcasePressure: ambientPressure,
  uiLostFuel: 0,
  uiReturnedFuel: 0,
  // Избыточное давление у выпускного окна, бар.
  portWavePressure: 0,
  chamberRatioSamples: []
};

const kickStarter: KickStarterState = {
  pivotX: engineGeom.crankcaseCx + engineGeom.crankcaseRx + 36,
  pivotY: engineGeom.crankcaseCy + 16,
  length: 84,
  restAngle: -0.9,
  downAngle: 0.55,
  press: 0,
  isHolding: false,
  lastMoveTime: 0,
  lastPress: 0,
  flash: 0
};

const throttleHandle: ThrottleHandleState = {
  pivotX: kickStarter.pivotX + 138,
  pivotY: kickStarter.pivotY + 4,
  radius: 16,
  idleAngle: -2.38,
  fullAngle: -1.56,
  position: 0,
  isHolding: false,
  isKeyHolding: false,
  pointerTarget: null   // телефон: доля открытия по положению пальца (null — удержание = полный газ)
};

let reedValveLift = 0;

let CHAMBER_TOP_RIGHT_CORNER_RADIUS = Math.max(0, engineGeom.chamberRightR ?? 0);

function refreshChamberCornerRadii() {
  CHAMBER_TOP_LEFT_CORNER_RADIUS = Math.max(0, engineGeom.chamberLeftR ?? 0);
  CHAMBER_TOP_RIGHT_CORNER_RADIUS = Math.max(0, engineGeom.chamberRightR ?? 0);
}

export { CHAMBER_RATIO_AVG_WINDOW_MS, CHAMBER_TOP_LEFT_CORNER_RADIUS, CHAMBER_TOP_RIGHT_CORNER_RADIUS, ambientPressure, engine, engineGeom, isKillSwitchActive, kickStarter, killSwitch, reedValveLift, refreshChamberCornerRadii, throttleHandle };
