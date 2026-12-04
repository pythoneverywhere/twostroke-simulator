import { REG } from "../../engine-core/registry.ts";
import { engineAudio, mixtureParticles, pressureField } from "../core.js";
import { engine, kickStarter, throttleHandle } from "../../engine-core/two-stroke/engine-state.ts";

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};

globalThis.TwostrokeModules.store = {
  mixtureParticles,
  engine,
  kickStarter,
  throttleHandle,
  pressureField,
  engineAudio,
  timing: {
    get lastTime() {
      return REG.lastTime;
    },
    set lastTime(value) {
      REG.lastTime = value;
    },
    get simClockSec() {
      return REG.simClockSec;
    },
    set simClockSec(value) {
      REG.simClockSec = value;
    },
    get statsUpdateTimerSec() {
      return REG.statsUpdateTimerSec;
    },
    set statsUpdateTimerSec(value) {
      REG.statsUpdateTimerSec = value;
    }
  }
};
