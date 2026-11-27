window.TwostrokeModules = window.TwostrokeModules || {};

window.TwostrokeModules.store = {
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
      lastTime = value;
    },
    get simClockSec() {
      return simClockSec;
    },
    set simClockSec(value) {
      simClockSec = value;
    },
    get statsUpdateTimerSec() {
      return statsUpdateTimerSec;
    },
    set statsUpdateTimerSec(value) {
      statsUpdateTimerSec = value;
    }
  }
};
