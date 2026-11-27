function runSimulationStep(dt, simStepStart) {
  // Редактор геометрии: двигатель стоит, коленвал повёрнут на выбранный угол.
  if (isGeometryEditorActive()) return angleToDegrees(engine.crankAngle);
  // Пустой кадр (метка времени не сдвинулась) — физику не трогаем: шаг с dt = 0 ей не нужен.
  if (!(dt > 0)) return angleToDegrees(engine.crankAngle);
  // Органы управления живут в реальном времени, физика — в масштабированном (замедление).
  updateThrottleHandle(dt);
  updateKickStarter(dt);
  updateClutchLever(dt);
  const simDt = dt * getTimeScale();
  const angleDeg = updateEngineCycle(simDt, simStepStart);
  const pistonY = getPistonY();
  updatePressureField(simDt, pistonY, angleDeg);
  updateMixtureParticles(simDt, angleDeg);
  updateExhaustSmoke(dt);
  return angleDeg;
}
