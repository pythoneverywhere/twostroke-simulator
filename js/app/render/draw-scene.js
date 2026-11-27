function drawScene(angleDeg) {
  if (isGeometryEditorActive()) {
    drawGeometryEditorScene(angleDeg);
    return;
  }
  const full = isFullDrivetrainActive();
  drawBackground();
  // Полная модель: картеры с коробкой и сцеплением — под разрезом (другая плоскость).
  if (full) drawEngineCasesBack();
  // Разрез двигателя наклонён вокруг оси коленвала (наклон цилиндра YZ125 вперёд).
  ctx.save();
  if (full) applyEngineTiltTransform();
  drawCoolingWind();
  drawExhaustPipe();
  drawEngine(angleDeg);
  drawPressureField();
  drawMixtureParticles();
  drawReedValve();
  drawCarburetor();
  ctx.restore();
  // Шлейф выхлопа — в координатах мира: дым поднимается вверх и сносится ветром назад.
  drawExhaustSmoke();
  drawKickStarter();
  drawThrottleHandle();
}
