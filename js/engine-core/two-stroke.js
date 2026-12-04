/**
 * Ядро физики двухтактного мотора (YZ125): все модули, без которых не считается рабочий цикл,
 * — в том же порядке, что и в приложении (js/index.js). Ни один из них не обращается к DOM:
 * настройки и хранилище — через js/engine-core/env.js, звук — через js/engine-core/sound-sink.js.
 * Так ядро запускается и в браузере, и в Node (стенд, сервер, проверка заездов).
 */
import "../app/registry.ts";
import "../physics-rng.ts";
import "../geometry-shared-config.js";
import "../engine-model.js";
import "../engine-core/parts/engine-build.ts";
import "../app/physics/engine-state.ts";
import "../app/physics/engine-geometry.ts";
import "../app/physics/controls.ts";
import "../app/geometry/cylinder-section.js";
import "../app/physics/ignition.ts";
import "../app/physics/carburetor.ts";
import "../app/physics/thermal.js";
import "../app/physics/wear.js";
import "../app/physics/gas-model.js";
import "../app/physics/exhaust-pipe.js";
import "../app/physics/drivetrain.js";
import "../app/physics/electric-starter.js";
import "../app/editor/editor-state.js";
import "../app/assembly/assembly-state.js";
import "../app/physics/physics-step.ts";
