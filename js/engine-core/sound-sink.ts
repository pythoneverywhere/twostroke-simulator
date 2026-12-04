/**
 * Выход физики в звук. Физика сообщает сюда источники звука (импульсы, расходы, давления), но
 * никогда не читает обратно — звук на физику не влияет. Без браузера выход «глухой»; звуковой
 * модуль (js/app/audio/engine-sound.js) подключает себя через connectSoundSink().
 */
export interface SoundSink {
  readonly active: boolean;
  beginFrame(timeScale: number): void;
  setParam(name: string, value: number): void;
  impulse(channel: number, amplitude: number): void;
  step(dtSim: number, qEx: number, qIn: number, uTh: number, pCyl: number, scrape: number): void;
  setStarter(...args: number[]): void;
}

const silent: SoundSink = {
  active: false,
  beginFrame() {},
  setParam() {},
  impulse() {},
  step() {},
  setStarter() {}
};
let impl: SoundSink = silent;

export function connectSoundSink(target: SoundSink | null): void {
  impl = target || silent;
}

/** То, что вызывает физика: пересылка в подключённый звук. */
export const engineSound: SoundSink = {
  get active() {
    return impl.active;
  },
  beginFrame(timeScale) {
    impl.beginFrame(timeScale);
  },
  setParam(name, value) {
    impl.setParam(name, value);
  },
  impulse(channel, amplitude) {
    impl.impulse(channel, amplitude);
  },
  step(dtSim, qEx, qIn, uTh, pCyl, scrape) {
    impl.step(dtSim, qEx, qIn, uTh, pCyl, scrape);
  },
  setStarter(...args) {
    impl.setStarter(...args);
  }
};
