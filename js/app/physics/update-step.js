import { REG } from "../registry.ts";
import { createTwoStrokeCore } from "./two-stroke-core.ts";
import { updateMixtureParticles, updatePressureField } from "./flow-field.js";
import { getPistonY } from "./engine-geometry.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.runSimulationStep = runSimulationStep;

/**
 * Ядро 2Т сцены (ТЗ Э1.3): экран идёт только через EngineCore. Ядро — в основном потоке:
 * картинка (разрез, частицы, поле давления) и звук читают состояние модулей физики на каждом
 * кадре и тике (решение 2026-12-04, ТЗ раздел 11).
 */
const engineCore = createTwoStrokeCore();

/** Отдельное ядро 2Т в Web Worker (проверки, будущие боты): `await TwostrokeRegistry.createWorkerEngineCore()`. */
REG.createWorkerEngineCore = () => import("./two-stroke-worker-browser.ts").then((m) => m.createBrowserWorkerCore());

/** Кадр приложения: физика (ядро) + то, что нужно только картинке (поле давления, частицы, дым). */
function runSimulationStep(dt, simStepStart, inputs) {
  void simStepStart; // часы модели ведёт ядро — те же, что timing.simClockSec кадра
  engineCore.step(dt, inputs);
  const { crankAngleDeg: angleDeg, stepSimDt: simDt } = engineCore.readOutputs();
  if (!(simDt > 0)) return angleDeg;
  const pistonY = getPistonY();
  updatePressureField(simDt, pistonY, angleDeg);
  updateMixtureParticles(simDt, angleDeg);
  REG.updateExhaustSmoke(dt);
  return angleDeg;
}

export { engineCore, runSimulationStep };
