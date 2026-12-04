import type { CoreInputValues } from "./env.ts";

/**
 * Настройки ядра 2Т по умолчанию (как поля панели при запуске приложения) — для прогонов без
 * браузера. Сгенерировано tools/harness/gen-defaults.mjs из index.html; строки — value полей,
 * булевы — checked флажков, null — поля нет (физика берёт своё значение по умолчанию).
 */
const TWO_STROKE_DEFAULT_INPUTS: CoreInputValues = {
  airScrew: "1.375",
  altitude: "0",
  ambientTemp: "20",
  clutchSpeed: "50",
  cutaway: "7",
  electricStarter: false,
  floatHeight: "5.5",
  idleScrew: "0.8",
  mainAirJet: "200",
  mainJet: "178",
  needleClip: "2",
  needleD: "2.725",
  needleTaper: "1.35",
  pilotJet: "65",
  pistonClearance: "0.045",
  powerJet: "95",
  revLimiterOn: true,
  revLimiterRpm: "12000",
  riderMass: "75",
  ringEndGap: "0.2",
  simplifiedPhysics: false,
  thermalAccel: "1",
  throttle: "45",
  timeScale: "100",
  wearAccel: "0"
};

export { TWO_STROKE_DEFAULT_INPUTS };
