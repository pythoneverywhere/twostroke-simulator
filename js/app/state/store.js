import { engineAudio, lastTime, mixtureParticles, pressureField, setLastTime, setSimClockSec, setStatsUpdateTimerSec, simClockSec, statsUpdateTimerSec } from "../core.js";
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
      return lastTime;
    },
    set lastTime(value) {
      setLastTime(value);
    },
    get simClockSec() {
      return simClockSec;
    },
    set simClockSec(value) {
      setSimClockSec(value);
    },
    get statsUpdateTimerSec() {
      return statsUpdateTimerSec;
    },
    set statsUpdateTimerSec(value) {
      setStatsUpdateTimerSec(value);
    }
  }
};
