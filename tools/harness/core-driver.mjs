// Прогоны ядра 2Т через EngineCore (ТЗ Э1.3–Э1.4): напрямую в этом процессе или в потоке
// worker_threads. Интерфейс один и асинхронный: { init, run, frame, setInputs, readOutputs, … }.
// Кадр повторяет orchestrator.js и legacy-loader: метка времени в мс, dt = min(0.1, Δt) —
// поэтому прогон через ядро сравним с эталонами приложения бит в бит.
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const url = (rel) => pathToFileURL(path.join(ROOT, rel)).href;

/** Ядро в этом процессе (одно на процесс): методы обёрнуты в Promise, как у потока. */
async function directCore() {
  const { loadTwoStrokeCore } = await import(url("js/engine-core/two-stroke/two-stroke-headless.ts"));
  const core = loadTwoStrokeCore();
  return {
    mode: "direct",
    init: async (...a) => core.init(...a),
    stepFrames: async (frames) => {
      for (const f of frames) {
        if (f.configure) core.configure(f.configure);
        core.step(f.dt, f.inputs);
      }
      return core.readOutputs();
    },
    stepFramesCollect: async (frames) => frames.map((f) => (f.configure && core.configure(f.configure), core.step(f.dt, f.inputs), core.readOutputs())),
    configure: async (patch) => core.configure(patch),
    readSettings: async () => core.readSettings(),
    readOutputs: async () => core.readOutputs(),
    readWear: async () => core.readWear(),
    readEvents: async () => core.readEvents(),
    connectLoad: async (load) => core.connectLoad(load),
    warmUp: async () => core.warmUp(),
    startInputRecording: async () => core.startInputRecording(),
    stopInputRecording: async () => core.stopInputRecording(),
    close: async () => {}
  };
}

/** Ядро в потоке worker_threads: своя копия модулей физики. */
export async function workerCore() {
  const { WorkerEngineCore } = await import(url("js/engine-core/worker/client.ts"));
  const w = new Worker(new URL(url("js/engine-core/two-stroke/two-stroke-worker.ts")));
  const errors = [];
  w.on("error", (e) => errors.push(e.message));
  const core = new WorkerEngineCore({ post: (m) => w.postMessage(m), listen: (fn) => w.on("message", fn), terminate: () => w.terminate() });
  await Promise.race([core.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("поток ядра не запустился: " + errors.join("; "))), 30000))]);
  core.mode = "worker";
  return core;
}

/**
 * Открыть ядро и водителя над ним. mode: "direct" | "worker".
 * frameDtSec — кадр экрана; ввод (setInputs / action) уходит в ядро с ближайшим кадром.
 */
export async function openCore({ mode = "direct", frameDtSec = 1 / Number(process.env.FRAME_HZ || 60), build = null, tune = null, wear = null, seed, ambient, rider, sim } = {}) {
  const core = mode === "worker" ? await workerCore() : await directCore();
  await core.init(build, tune, wear, { ...(seed != null ? { seed } : {}), ...(ambient ? { ambient } : {}), ...(rider ? { rider } : {}), ...(sim ? { sim } : {}) });
  let nowMs = 1000;
  let lastTime = nowMs;
  let pending = null;
  const nextDt = (dtSec) => {
    nowMs += dtSec * 1000;
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastTime) / 1000));
    lastTime = nowMs;
    return dt;
  };
  const takeInputs = () => {
    const p = pending;
    pending = null;
    return p;
  };
  const frames = (n) => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const inputs = takeInputs();
      out.push(inputs ? { dt: nextDt(frameDtSec), inputs } : { dt: nextDt(frameDtSec) });
    }
    return out;
  };
  const drv = {
    core,
    errors: [],
    frameDtSec,
    get timeMs() { return nowMs; },
    /** Органы управления (часть полей) — с ближайшим кадром. */
    setControls(c) {
      pending ||= {};
      pending.controls = { ...(pending.controls || {}), ...c };
    },
    /** Разовое действие — с ближайшим кадром. */
    action(a) {
      pending ||= {};
      (pending.actions ||= []).push(a);
    },
    throttle(hold, target = null) {
      drv.setControls({ throttleHold: Boolean(hold), throttleTarget: target });
    },
    /** Один кадр; выход после него. */
    frame: () => core.stepFrames(frames(1)),
    /** seconds секунд кадрами экрана; collect — выход после каждого кадра. */
    run(seconds, collect = false) {
      const n = Math.round(seconds / frameDtSec);
      return collect ? core.stepFramesCollect(frames(n)) : core.stepFrames(frames(n));
    },
    close: () => core.close()
  };
  return drv;
}
