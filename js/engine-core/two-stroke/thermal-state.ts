/**
 * Состояние тепловой модели 2Т (температуры деталей, зазоры, задиры, прогар, усталость шатуна) и
 * температура сборки — данные без зависимостей. Отдельным модулем (ТЗ Э1.9): wear.js при загрузке
 * переносит в это состояние сохранённый износ (прогар, усталость шатуна), а wear.js и thermal.js
 * импортируют друг друга — из thermal.js объект был бы ещё не создан (TDZ). Считает и меняет
 * состояние thermal.js (он же его реэкспортирует).
 */

/** Температура сборки, при которой заданы холодные зазоры, К. */
const THERMAL_T_REF = 293;

const engineThermal = {
  T: { head: THERMAL_T_REF, barrel: THERMAL_T_REF, crown: THERMAL_T_REF, skirt: THERMAL_T_REF, ring: THERMAL_T_REF, crank: THERMAL_T_REF, pipe: THERMAL_T_REF },
  Q: null,                  // накопленное за кадр тепло от газа и трения, Дж (реальное модельное время)
  ambientK: THERMAL_T_REF,
  airSpeed: 11,             // м/с
  accel: 10,
  accelOverride: 0,         // для стендовых проверок
  ironLiner: false,
  coldClearanceM: 0.045e-3,
  ringGapColdM: 0.2e-3,
  clearanceSkirtM: 0.045e-3,
  clearanceCrownM: 0.295e-3,
  clearanceM: 0.045e-3,
  clearanceUpperM: 0.075e-3, // верх юбки со стороны выпуска — здесь клинит от перегрева
  upperSkirtK: THERMAL_T_REF,
  exhaustSideK: 0,          // местный перегрев поршня у выпускного окна, К
  portHeatJ: 0,
  portHeatW: 0,
  filmK: THERMAL_T_REF,     // температура масляной плёнки (стенка у выпуска + кольцо)
  filmWeak: 0,
  filmShiftK: 0,              // 0 — плёнка цела, 1 — масло коксуется
  ringGapM: 0.2e-3,
  scuffLevel: 0,            // 0..1.5 — насколько выбран зазор сейчас
  scuff: 0,                 // накопленные задиры 0..1 (до переборки)
  holed: 0,                 // прогар днища 0..1
  seized: false,
  seizeCount: 0,
  rodLoad: 0,               // инерционная нагрузка на шатун / предел выносливости
  rodWear: 0,               // усталость шатуна и износ подшипника 0..1
  rodBroken: false,         // шатун оборван — только переборка
  film: 0,                  // кг топлива плёнкой на стенках картера
  filmLostFrac: 0,          // доля топлива, стёкшая неиспарившейся (сглажено)
  oilSupply: 1,             // подача масла с бензином (смесь 1:50) относительно штатной смеси
  knockLevel: 0,            // сглаженная интенсивность детонации 0..1
  knockEvents: 0,
  preIgnition: false,
  lastWallHeatW: 0,
  initialized: false
};

export { THERMAL_T_REF, engineThermal };
