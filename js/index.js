// Точка входа: модули в прежнем порядке <script> (порядок выполнения не изменился).
import { REG } from "./engine-core/registry.ts";
import { markEngineReady } from "./app/engine-ready.ts";
import "./engine-core/env.ts";
import "./engine-core/sound-sink.ts";
import "./engine-core/parts/engine-build.ts";
import "./engine-core/physics-rng.ts";
import "./engine-core/geometry/geometry-shared-config.js";
import "./engine-core/geometry/engine-model.js";
import "./engine-core/two-stroke/engine-state.ts";
import "./app/core.js";
import "./app/dom/refs.js";
import "./app/dom/mode-menu.js";
import "./app/dom/settings-menu.js";
import "./app/constants/simulation.js";
import "./app/viewport/transform.js";
import "./app/settings/controls.js";
import "./app/particles/species.js";
import "./app/audio/state.js";
import "./app/audio/engine-sound.js";
import "./app/state/store.js";
import "./engine-core/two-stroke/engine-geometry.ts";
import "./engine-core/two-stroke/controls.ts";
import "./app/geometry/section-geometry.js";
import "./app/audio/volume.js";
import "./app/render/gas-render.js";
import "./ui/input/rider-input.ts";
import "./ui/input/kick-throttle.ts";
import "./ui/viewport/scene-fit.ts";
import "./ui/hud/stats.ts";
import "./app/render/section-render.js";
import "./engine-core/two-stroke/cylinder-section.js";
import "./app/settings/user-settings.js";
import "./engine-core/two-stroke/ignition.ts";
import "./app/settings/ignition-map.js";
import "./engine-core/two-stroke/carburetor.ts";
import "./app/render/carburetor-render.js";
import "./engine-core/two-stroke/thermal.js";
import "./engine-core/two-stroke/wear.js";
import "./engine-core/two-stroke/gas-model.js";
import "./engine-core/two-stroke/exhaust-pipe.js";
import "./engine-core/two-stroke/drivetrain.js";
import "./engine-core/two-stroke/electric-starter.js";
import "./app/ui/physics-ui.js";
import "./app/physics/flow-field.js";
import "./engine-core/two-stroke/physics-step.ts";
import "./app/physics/update-step.js";
import "./app/audio/audio-step.js";
import "./app/editor/editor-state.js";
import "./app/editor/geometry-editor.js";
import "./app/render/thermal-render.js";
import "./app/render/engine-body-render.js";
import "./app/render/crank-render.js";
import "./app/render/engine-parts-render.js";
import "./app/render/case-parts-render.js";
import "./app/render/transmission-render.js";
import "./app/render/starter-render.js";
import "./app/render/exhaust-pipe-render.js";
import "./app/render/exhaust-smoke.js";
import "./app/render/wear-effects.js";
import "./app/render/exterior-render.js";
import "./app/render/draw-scene.js";
import "./ui/input/engine-input.ts";
import "./ui/input/canvas-input.ts";
import "./app/input/mobile-controls.js";
import "./app/settings/configs.js";
import "./app/settings/repair-tab.js";
import "./engine-core/assembly/assembly-state.js";
import "./app/assembly/assembly-physics.js";
import "./app/assembly/engine-assembly.js";
import "./ui/screens/main-menu.ts";
import "./ui/screens/workbench.ts";
import "./ui/screens/dyno.ts";
import "./ui/screens/garage.ts";
import "./ui/screens/workshop.ts";
import "./app/bootstrap/orchestrator.js";
import "./app/ui/tutorial.js";
import { engineCore } from "./app/physics/update-step.js";
import { isExteriorView } from "./app/render/exterior-render.js";
import { getAssemblyDebugState } from "./app/assembly/engine-assembly.js";

// Отладка из консоли браузера и smoke (ядро о window не знает):
//   TwostrokeDebug.engineCore — ядро 2Т сцены (readOutputs/readSettings/readWear…);
//   TwostrokeDebug.createWorkerEngineCore() — отдельное ядро 2Т в Web Worker (проверки, будущие боты);
//   TwostrokeDebug.isExteriorView() — включён ли вид снаружи (уйдёт вместе с видом в Э2.13);
//   TwostrokeDebug.assembly() — разборка: что стоит, что сохранено, операция/очередь (и замороженные), кадры верстака;
//   TwostrokeRegistry — реестр REG: функции 2Т, которые подменяет 4Т (до Э8).
// Модули выше уже выполнены в порядке списка: именованные импорты ниже порядок не меняют.
window.TwostrokeDebug = {
  engineCore,
  createWorkerEngineCore: () => import("./engine-core/two-stroke/two-stroke-worker-browser.ts").then((m) => m.createBrowserWorkerCore()),
  isExteriorView,
  assembly: getAssemblyDebugState
};
window.TwostrokeRegistry = REG;

// Мотор сцены: 4Т YZ250F — отдельной частью сборки и только в режиме 4Т (index.html?engine=4t).
// Модули 4Т выполняются после всех модулей 2Т; первый кадр ждёт их (engine-ready.ts).
if (window.ENGINE_KIND === "4t") import("./index-4t.js").then(markEngineReady);
else markEngineReady();
