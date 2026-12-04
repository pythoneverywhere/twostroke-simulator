import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { drawBackground, drawEngine, drawKickStarter, drawReedValve, drawThrottleHandle } from "./section-render.js";
import { drawMixtureParticles, drawPressureField } from "./gas-render.js";
import { drawCarburetor } from "./carburetor-render.js";
import { drawGeometryEditorScene } from "../editor/geometry-editor.js";
import { drawCoolingWind } from "./thermal-render.js";
import { applyEngineTiltTransform, drawEngineCasesBack } from "./transmission-render.js";
import { drawExhaustPipe } from "./exhaust-pipe-render.js";
import { drawExhaustSmoke } from "./exhaust-smoke.js";
import { getWearShakeOffset, updateAndDrawWearEffects } from "./wear-effects.js";
import { drawEngineExterior } from "./exterior-render.js";
import { getCrankcaseOuterR } from "./engine-parts-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { drawAltEngineView } from "../views/engine-views.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.drawScene = drawScene;

function drawScene(angleDeg) {
  if (REG.isGeometryEditorActive()) {
    drawGeometryEditorScene(angleDeg);
    return;
  }
  const full = REG.isFullDrivetrainActive();
  drawBackground();
  // Ракурсы мотора (views/engine-views.js) рисуются вместо разреза.
  if (drawAltEngineView(angleDeg)) return;
  // Тряска при поломке и вибрация разбитых подшипников (wear-effects.js).
  const shake = getWearShakeOffset();
  ctx.save();
  ctx.translate(shake.x, shake.y);
  // Полная модель: картеры с коробкой и сцеплением — под разрезом (другая плоскость).
  if (full) {
    // Без левой половины картера (разборка) на месте картера коленвала в отливке — пусто.
    const caseGone = typeof REG.isAssemblyPartInPlace === "function" && !REG.isAssemblyPartInPlace("caseLeft");
    ctx.save();
    if (caseGone) {
      ctx.beginPath();
      ctx.rect(-1e5, -1e5, 2e5, 2e5);
      ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, getCrankcaseOuterR() + 2, 0, Math.PI * 2, true);
      ctx.clip("evenodd");
    }
    drawEngineCasesBack();
    ctx.restore();
  }
  // Разрез двигателя наклонён вокруг оси коленвала (наклон цилиндра YZ125 вперёд).
  ctx.save();
  if (full) applyEngineTiltTransform();
  drawCoolingWind();
  drawExhaustPipe();
  drawEngine(angleDeg);
  // Разборка (engine-assembly.js): снаружи снятых деталей нет — под ними виден разрез. Газ в
  // полостях виден и у разобранного: области, которых больше нет, отрезаны (маска полостей).
  const reedPlaced = typeof REG.isAssemblyPartInPlace !== "function" || REG.isAssemblyPartInPlace("reed");
  if (REG.isExteriorView()) {
    // Вид «целиком» (exterior-render.js): поверх разреза — двигатель снаружи; из частиц
    // видны только вылетевшие в атмосферу.
    drawCarburetor();
    drawEngineExterior();
    drawMixtureParticles();
  } else {
    drawPressureField();
    drawMixtureParticles();
    if (reedPlaced) drawReedValve();
    else if (typeof REG.drawAsmPartInEngine === "function") REG.drawAsmPartInEngine("reed");
    drawCarburetor();
  }
  // Обломки, искры, пламя из прокладки, масляный туман — поверх разреза.
  updateAndDrawWearEffects();
  ctx.restore();
  // Шлейф выхлопа — в координатах мира: дым поднимается вверх и сносится ветром назад.
  drawExhaustSmoke();
  drawKickStarter();
  drawThrottleHandle();
  ctx.restore();
  // Верстак со снятыми деталями, детали в полёте, подсказки разборки (engine-assembly.js).
  if (typeof REG.drawAssemblyOverlay === "function") REG.drawAssemblyOverlay();
}

export { drawScene };
