import { REG } from "../../engine-core/registry.ts";
import { engineReady } from "../engine-ready.ts";
import { ctx, initMixtureSettingsControls, initPressureSettingsControls } from "../core.js";
import { applyDeviceLayout } from "../../ui/viewport/scene-fit.ts";
import { applyExhaustDuctGeometry } from "../geometry/section-geometry.js";
import { applyMasterVolume } from "../audio/volume.js";
import { applyParticleRadius } from "../render/gas-render.js";
import { initUserSettings } from "../settings/user-settings.js";
import { initIgnitionMapControls } from "../settings/ignition-map.js";
import { cloneExhaustPipeProfile, saveExhaustPipeProfile, setExhaustPipeProfile } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { initGeometryEditorControls, resetSimulationForGeometry, resetSimulationState } from "../editor/geometry-editor.js";
import { engine } from "../../engine-core/two-stroke/engine-state.ts";
import { cloneRawGeometry, geoEditor } from "../editor/editor-state.js";
import { EngineModel } from "../../engine-core/geometry/engine-model.js";
import { drawCurrentScreen, screenAllows, startScreens } from "../../ui/main.ts";
import { takeRiderInputs } from "../../ui/input/rider-input.ts";
import { applyRiderInputs } from "../../engine-core/two-stroke/rider-apply.ts";
import { getEngineKind } from "../../engine-core/env.ts";
import { attachLiveEngine } from "../../ui/profile/profile-store.ts";
import { createFaultCounter, reportPhysicsFault, showFaultBanner } from "../../ui/hud/fault-banner.ts";
import { engineCore } from "../physics/update-step.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.recoverSimulation = recoverSimulation;

// Счётчик сбоев физики (ui/hud/fault-banner.ts) и время последней ошибки отрисовки.
const frameGuard = Object.assign(createFaultCounter(), { lastDrawFaultMs: -1e9 });

/** NaN/∞ в ключевых величинах физики — модель «взорвалась», дальше считать бессмысленно. */
function isSimulationStateBroken() {
  if (!Number.isFinite(engine.rpm) || !Number.isFinite(engine.crankAngle)) return true;
  if (typeof REG.gasModel !== "undefined" && REG.gasModel.initialized && !Number.isFinite(REG.gasModel.omega)) return true;
  if (typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized) {
    const T = REG.engineThermal.T;
    if (!Number.isFinite(T.head) || !Number.isFinite(T.crown) || !Number.isFinite(T.pipe)) return true;
  }
  return false;
}

/**
 * Восстановление после сбоя. Одиночный сбой — сброс симуляции. Если сбои идут подряд
 * (каждый кадр), сброс не помогает: виновата сама геометрия — откатываемся к заводской
 * (сохранённая сохраняется в резервный ключ) и, если и это не помогло, сбрасываем тепло.
 *
 * Сбой не проходит молча (Э1.12) ни на сервере разработки, ни в собранной версии: каждый —
 * баннер и консоль со стеком (в собранной версии консоль — первый сбой серии и сводка раз в 2 с).
 */
function recoverSimulation(reason, err) {
  // NaN без исключения — стека нет: показываем, что «взорвалось».
  const state = err ? "" : `об/мин ${engine.rpm}, угол ${engine.crankAngle}, ω газовой модели ${REG.gasModel && REG.gasModel.omega}`;
  const burst = reportPhysicsFault(frameGuard, "Симуляция 2Т", reason, err, state, "симуляция сброшена");
  const msg = frameGuard.lastMessage;
  try {
    if (burst === 5 && typeof geoEditor !== "undefined") {
      try {
        localStorage.setItem("twostroke.geometry-editor-config.broken-backup", JSON.stringify(geoEditor.appliedRaw));
      } catch (e) {
        console.error("Резервная копия геометрии не сохранена", e);
      }
      const defaults = cloneRawGeometry(globalThis.GeometrySharedConfig.normalizeGeometry(globalThis.GeometrySharedConfig.DEFAULT_GEOMETRY));
      EngineModel.rebuildEngineGeometry(defaults);
      geoEditor.appliedRaw = cloneRawGeometry(defaults);
      geoEditor.raw = cloneRawGeometry(defaults);
      globalThis.GeometrySharedConfig.saveGeometry(defaults);
      if (typeof setExhaustPipeProfile === "function") {
        try {
          localStorage.setItem("twostroke.exhaust-pipe-profile.broken-backup", JSON.stringify({ points: geoEditor.appliedPipe }));
        } catch (e) {
          console.error("Резервная копия профиля трубы не сохранена", e);
        }
        geoEditor.appliedPipe = cloneExhaustPipeProfile(setExhaustPipeProfile(null));
        saveExhaustPipeProfile(geoEditor.appliedPipe);
      }
      if (typeof resetSimulationForGeometry === "function") resetSimulationForGeometry();
      console.error("Сбои повторяются — геометрия возвращена к заводской. Последняя ошибка:", msg, err && err.stack ? err.stack : "");
      showFaultBanner(`Физика сбоила на каждом кадре — геометрия двигателя и резонатор возвращены к заводским (ваши сохранены в резерв).\nОшибка: ${msg}`);
    }
    if (burst === 15 && typeof REG.engineThermal !== "undefined") {
      REG.engineThermal.initialized = false;
      console.error("Сбои повторяются и с заводской геометрией — сброшено тепловое состояние. Последняя ошибка:", msg);
      showFaultBanner(`Физика продолжает сбоить даже с заводской геометрией — сброшено тепловое состояние.\nОшибка: ${msg}`);
    }
    if (typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized) {
      const T = REG.engineThermal.T;
      if (Object.values(T).some(v => !Number.isFinite(v))) REG.engineThermal.initialized = false;
    }
    if (typeof resetSimulationState === "function") resetSimulationState();
    engine.rpm = 0;
    engine.crankAngle = 0;
  } catch (e) {
    console.error("Не удалось сбросить симуляцию", e);
    showFaultBanner(`Сбой физики, и сбросить симуляцию не удалось — перезагрузите страницу.\n${msg}\nСброс: ${e && e.message ? e.message : e}`);
  }
}

const MAX_FRAME_DT_SEC = 0.1;

function frame(now) {
  // Следующий кадр планируется первым: исключение в физике или отрисовке не должно
  // останавливать цикл (раньше экран замирал навсегда).
  requestAnimationFrame(frame);
  const timing = globalThis.TwostrokeModules.store.timing;
  // Меню и экраны-заглушки: физика, звук и картинка стоят (ui/main.ts). Метка времени идёт,
  // чтобы по возвращении не было скачка.
  if (!screenAllows("physics")) {
    timing.lastTime = now;
    return;
  }
  // Физика идёт фиксированными тиками (engine-core/two-stroke/physics-step.ts), поэтому длинный кадр слабого устройства
  // (30 Гц = 0.033 с) отрабатывается полностью; предел 0.1 с — только от рывка после паузы вкладки.
  const dt = Math.min(MAX_FRAME_DT_SEC, Math.max(0, (now - timing.lastTime) / 1000));
  timing.lastTime = now;
  const simStepStart = timing.simClockSec;
  timing.simClockSec += dt;

  let angleDeg = 0;
  try {
    // Ввод водителя за кадр — в ядро, на границу тика (EngineCore.step). 4Т пока шагает своим
    // кодом (fs-mode.js, до Э8): его органы управления — те же объекты, ввод пишется перед шагом.
    const inputs = takeRiderInputs();
    if (getEngineKind() === "4t") {
      applyRiderInputs(inputs);
      angleDeg = REG.runSimulationStep(dt, simStepStart);
    } else {
      angleDeg = REG.runSimulationStep(dt, simStepStart, inputs);
    }
    if (isSimulationStateBroken()) {
      REG.recoverSimulation("NaN в физике");
      angleDeg = 0;
    }
    REG.runAudioStep(simStepStart);
  } catch (err) {
    REG.recoverSimulation("исключение в шаге физики", err);
  }
  try {
    drawCurrentScreen(angleDeg);
  } catch (err) {
    const t = performance.now();
    if (t - (frameGuard.lastDrawFaultMs || -1e9) > 2000) {
      console.error("Ошибка отрисовки", err);
      showFaultBanner(`Ошибка отрисовки: ${err && err.message ? err.message : err}`);
    }
    frameGuard.lastDrawFaultMs = t;
    // Прерванная отрисовка оставляет несбалансированные save()/трансформации — разматываем стек
    // (без ctx.reset(): он ещё и очищает холст, и при повторяющейся ошибке картинка мигала).
    for (let i = 0; i < 64; i += 1) ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  timing.statsUpdateTimerSec += dt;
  if (timing.statsUpdateTimerSec >= 0.08) {
    try {
      REG.updateStats(angleDeg);
      REG.updateIgnitionMapView();
    } catch (err) {
      console.error(err);
    }
    timing.statsUpdateTimerSec = 0;
  }
}

function startApp() {
  initUserSettings();
  applyDeviceLayout();
  applyExhaustDuctGeometry();
  applyParticleRadius();
  applyMasterVolume();
  initPressureSettingsControls();
  initMixtureSettingsControls();
  initIgnitionMapControls();
  initGeometryEditorControls();
  // Первый кадр — когда загружен мотор сцены (модули 4Т грузятся динамически, см. js/index.js).
  // Экран (меню, верстак, стенд…) выбирается тогда же: к этому моменту созданы разборка, ракурсы и вкладки.
  engineReady.then(() => {
    // Ядро 2Т сцены — в рабочем состоянии до первого кадра (настройки и геометрия уже на месте).
    // Детали и износ — из экземпляров профиля игрока (Э1.6–Э1.7); настройки уже переданы
    // restoreEngineSettings.
    if (getEngineKind() === "2t") {
      const { selection, wear } = attachLiveEngine();
      engineCore.init({ selection }, null, wear);
    }
    startScreens();
    requestAnimationFrame(frame);
  });
}

startApp();

export { frame, frameGuard, isSimulationStateBroken, recoverSimulation, startApp };
