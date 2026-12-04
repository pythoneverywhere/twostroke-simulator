import { REG } from "../../engine-core/registry.ts";
import { createTwoStrokeCore } from "../../engine-core/two-stroke/two-stroke-core.ts";
import { updateMixtureParticles, updatePressureField } from "./flow-field.js";
import { angleToDegrees, getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";
import { engine } from "../../engine-core/two-stroke/engine-state.ts";
import { updateExhaustSmoke } from "../render/exhaust-smoke.js";

// Подмена 4Т (реестр REG, до Э8): js/fourstroke/fs-mode.js заменяет эти функции своими.
REG.runSimulationStep = runSimulationStep;

/**
 * Ядро 2Т сцены (ТЗ Э1.3): экран идёт только через EngineCore. Ядро — в основном потоке:
 * картинка (разрез, частицы, поле давления) и звук читают состояние модулей физики на каждом
 * кадре и тике (решение 2026-12-04, ТЗ раздел 11).
 */
const engineCore = createTwoStrokeCore();

/**
 * Ввод водителя за кадры, пока открыт редактор геометрии: ядро в это время не шагает, ввод
 * передаётся ему по порядку перед первым шагом после закрытия — шагами нулевой длины (без тиков,
 * как и было, когда шаг при открытом редакторе сразу возвращался): физика та же бит в бит.
 */
const inputsWhileEditing = [];

/** Кадр приложения: физика (ядро) + то, что нужно только картинке (поле давления, частицы, дым). */
function runSimulationStep(dt, simStepStart, inputs) {
  void simStepStart; // часы модели ведёт ядро — те же, что timing.simClockSec кадра
  // Редактор геометрии: двигатель стоит, коленвал повёрнут на выбранный в редакторе угол. Ядро о
  // редакторе не знает — его просто не шагают (и остаток кадра в нём не копится).
  if (REG.isGeometryEditorActive()) {
    if (inputs) inputsWhileEditing.push(inputs);
    return angleToDegrees(engine.crankAngle);
  }
  for (const held of inputsWhileEditing.splice(0)) engineCore.step(0, held);
  engineCore.step(dt, inputs);
  const { crankAngleDeg: angleDeg, stepSimDt: simDt } = engineCore.readOutputs();
  if (!(simDt > 0)) return angleDeg;
  const pistonY = getPistonY();
  updatePressureField(simDt, pistonY, angleDeg);
  updateMixtureParticles(simDt, angleDeg);
  updateExhaustSmoke(dt);
  return angleDeg;
}

export { engineCore, runSimulationStep };
