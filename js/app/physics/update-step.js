import { REG } from "../registry.ts";
import { stepEnginePhysics } from "./physics-step.ts";
import { updateMixtureParticles, updatePressureField } from "./flow-field.js";
import { getPistonY } from "./engine-geometry.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.runSimulationStep = runSimulationStep;

/** Кадр приложения: физика (ядро) + то, что нужно только картинке (поле давления, частицы, дым). */
function runSimulationStep(dt, simStepStart) {
  const { angleDeg, simDt } = stepEnginePhysics(dt, simStepStart);
  if (!(simDt > 0)) return angleDeg;
  const pistonY = getPistonY();
  updatePressureField(simDt, pistonY, angleDeg);
  updateMixtureParticles(simDt, angleDeg);
  REG.updateExhaustSmoke(dt);
  return angleDeg;
}

export { runSimulationStep };
