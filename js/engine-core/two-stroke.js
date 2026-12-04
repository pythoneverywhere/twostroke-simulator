/**
 * Ядро физики двухтактного мотора (YZ125): все модули, без которых не считается рабочий цикл,
 * — в том же порядке, что и в приложении (js/index.js). Все они — слой «Симуляция»
 * (js/engine-core/, ТЗ 3.1–3.2): не импортируют из app/ и ui/ и не обращаются к DOM; настройки и
 * хранилище — через js/engine-core/env.ts, звук — через js/engine-core/sound-sink.ts. Так ядро
 * запускается и в браузере, и в Node (стенд, сервер, проверка заездов). Проверка — npm run test:layers.
 */
import "./registry.ts";
import "./physics-rng.ts";
import "./geometry/geometry-shared-config.js";
import "./geometry/engine-model.js";
import "./parts/engine-build.ts";
import "./two-stroke/engine-state.ts";
import "./two-stroke/engine-geometry.ts";
import "./two-stroke/controls.ts";
import "./two-stroke/cylinder-section.js";
import "./two-stroke/ignition.ts";
import "./two-stroke/carburetor.ts";
import "./two-stroke/thermal.js";
import "./two-stroke/wear.js";
import "./two-stroke/gas-model.js";
import "./two-stroke/exhaust-pipe.js";
import "./two-stroke/drivetrain.js";
import "./two-stroke/electric-starter.js";
import "./assembly/assembly-state.js";
import "./two-stroke/physics-step.ts";
