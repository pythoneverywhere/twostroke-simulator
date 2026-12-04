// Эталонные сценарии: одинаковые действия «водителя» в фиксированные моменты времени.
// Каждый сценарий возвращает трассу (наблюдаемые величины в каждом кадре) — по ней
// сравниваются прогоны до и после изменений кода.
import { loadLegacySim } from "./legacy-loader.mjs";

/** Наблюдаемые величины 2Т (выражения в глобальной области страницы). */
const OBS_2T = {
  rpm: "engine.rpm",
  angle: "engine.totalAngle",
  pCyl: "gasModel.vol.cyl.p",
  pCrank: "gasModel.vol.crank.p",
  pIntake: "gasModel.vol.intake.p",
  TCyl: "gasModel.vol.cyl.T",
  power: "gasModel.avgPower",
  torque: "gasModel.avgTorque",
  imep: "gasModel.lastImep",
  dr: "gasModel.deliveryRatio",
  trap: "gasModel.trappingEfficiency",
  Thead: "engineThermal.T.head",
  Tcrown: "engineThermal.T.crown",
  Tpipe: "engineThermal.T.pipe",
  fuelFlow: "carbState.avgFuelFlow",
  bowl: "carbState.bowlFuel",
  misfires: "gasModel.combustionStats.misfires"
};

/** Наблюдаемые величины 4Т (модель fs-physics.js). */
const OBS_4T = {
  rpm: "FourStrokeState.omega * 60 / (2 * Math.PI)",
  angle: "FourStrokeState.th",
  time: "FourStrokeState.time",
  pCyl: "FourStrokeState.vols.cyl.p",
  TCyl: "FourStrokeState.vols.cyl.T",
  Thead: "FourStrokeState.thermal.head",
  Tcrown: "FourStrokeState.thermal.crown",
  Texv: "FourStrokeState.thermal.exv",
  Toil: "FourStrokeState.thermal.oil",
  bowl: "FourStrokeState.carb.bowl"
};

function sampler(sim, obs) {
  const keys = Object.keys(obs);
  const fn = sim.ev(`(function(){ return [${keys.map((k) => obs[k]).join(",")}]; })`);
  const trace = { t: [] };
  for (const k of keys) trace[k] = [];
  return {
    trace,
    sample() {
      const v = fn();
      trace.t.push(+(sim.timeMs / 1000).toFixed(6));
      keys.forEach((k, i) => trace[k].push(typeof v[i] === "number" ? v[i] : Number(v[i])));
    }
  };
}

/**
 * Общий прогон: страница, прогрев, затем шкала действий.
 * actions: [{ t, do: "kick" | "keyDown" | "keyUp" | "release", key? }]
 * «kick» выполняется, только если мотор не работает (< 900 об/мин).
 * ramps: [{ t0, t1, from, to }] — ручка газа «пальцем» (как перетаскиванием), плавно.
 */
async function runScenario({ query = "", obs = OBS_2T, seed = 1, warm = null, duration = 15, actions = [], ramps = [], rpmExpr = "engine.rpm" }) {
  const sim = await loadLegacySim({ query, seed });
  sim.run(0.5); // поплавковая камера наполняется
  if (warm) sim.ev(warm);
  const { trace, sample } = sampler(sim, obs);
  const dt = sim.frameDtSec;
  const n = Math.round(duration / dt);
  const pending = actions.slice().sort((a, b) => a.t - b.t);
  for (let i = 0; i < n; i += 1) {
    const t = i * dt;
    while (pending.length && pending[0].t <= t + 1e-9) {
      const a = pending.shift();
      if (a.do === "kick") {
        if (sim.ev(rpmExpr) < 900) {
          sim.key("KeyK", true);
          sim.key("KeyK", false);
        }
      } else if (a.do === "keyDown") sim.key(a.key, true);
      else if (a.do === "keyUp") sim.key(a.key, false);
      else if (a.do === "release") sim.throttle(false, null);
    }
    for (const r of ramps) {
      if (t >= r.t0 && t <= r.t1 + dt) {
        const x = r.from + (r.to - r.from) * Math.min(1, (t - r.t0) / Math.max(1e-9, r.t1 - r.t0));
        sim.throttle(true, x);
      }
    }
    sim.frame();
    sample();
  }
  const errors = sim.errors.slice();
  sim.close();
  return { trace, errors };
}

/** Наблюдаемые величины 2Т из выхода EngineCore — те же, что OBS_2T. */
const OUT_2T = {
  rpm: (o) => o.rpm,
  angle: (o) => o.totalAngleRad,
  pCyl: (o) => o.pCylPa,
  pCrank: (o) => o.pCrankPa,
  pIntake: (o) => o.pIntakePa,
  TCyl: (o) => o.TCylK,
  power: (o) => o.powerW,
  torque: (o) => o.torqueNm,
  imep: (o) => o.imepPa,
  dr: (o) => o.deliveryRatio,
  trap: (o) => o.trappingEfficiency,
  Thead: (o) => o.temps.headK,
  Tcrown: (o) => o.temps.crownK,
  Tpipe: (o) => o.temps.pipeK,
  fuelFlow: (o) => o.fuelFlowKgS,
  bowl: (o) => o.bowlFuelKg,
  misfires: (o) => o.misfires
};

function traceFromOutputs(times, outs) {
  const trace = { t: times.slice() };
  for (const [k, f] of Object.entries(OUT_2T)) trace[k] = outs.map((o) => { const v = f(o); return typeof v === "number" ? v : Number(v); });
  return trace;
}

/**
 * Тот же сценарий, что runScenario, но через EngineCore (ТЗ Э1.3): ввод — как его даёт интерфейс
 * (клавиша K → удар по кику, W → газ клавишей, перетаскивание → газ пальцем).
 * mode: "direct" | "worker". record — записать ввод водителя после прогрева.
 */
async function runCoreScenario({ mode = "worker", seed, warm = false, duration = 15, actions = [], ramps = [], record = false }) {
  const { openCore } = await import("./core-driver.mjs");
  const drv = await openCore({ mode, seed });
  await drv.run(0.5); // поплавковая камера наполняется
  if (warm) await drv.core.warmUp();
  if (record) await drv.core.startInputRecording();
  const dt = drv.frameDtSec;
  const n = Math.round(duration / dt);
  const pending = actions.slice().sort((a, b) => a.t - b.t);
  let last = await drv.core.readOutputs();
  let lastKickMs = 0; // keyboardKick.lastHitMs интерфейса
  const times = [];
  const outs = [];
  for (let i = 0; i < n; i += 1) {
    const t = i * dt;
    while (pending.length && pending[0].t <= t + 1e-9) {
      const a = pending.shift();
      if (a.do === "kick") {
        if (last.rpm < 900) {
          // Как performQuickKick: сила удара — по частоте ударов.
          const kdt = lastKickMs > 0 ? Math.max(0.03, (drv.timeMs - lastKickMs) / 1000) : 0.3;
          lastKickMs = drv.timeMs;
          drv.action({ type: "quickKick", cadence: Math.max(0, Math.min(1, (0.26 - kdt) / 0.2)) });
        }
      } else if (a.do === "keyDown" && a.key === "KeyW") drv.setControls({ throttleKey: true });
      else if (a.do === "keyUp" && a.key === "KeyW") drv.setControls({ throttleKey: false });
      else if (a.do === "release") drv.throttle(false, null);
      else throw new Error(`сценарий через ядро: нет действия ${a.do} ${a.key || ""}`);
    }
    for (const r of ramps) {
      if (t >= r.t0 && t <= r.t1 + dt) {
        const x = r.from + (r.to - r.from) * Math.min(1, (t - r.t0) / Math.max(1e-9, r.t1 - r.t0));
        drv.throttle(true, x);
      }
    }
    last = await drv.frame();
    times.push(+(drv.timeMs / 1000).toFixed(6));
    outs.push(last);
  }
  const rec = record ? await drv.core.stopInputRecording() : null;
  await drv.close();
  return { trace: traceFromOutputs(times, outs), outs, times, record: rec, errors: drv.errors.slice() };
}

/**
 * Запись → повтор (ТЗ Э1.3, будущие Э4.2 и Э9): прогон с записью ввода в одном потоке, повтор
 * записи по тикам в другом, с того же состояния. Повтор обязан совпасть с прогоном бит в бит
 * по всему выходу ядра, а прогон — с эталоном приложения.
 */
async function runCoreReplay(opts) {
  const orig = await runCoreScenario({ ...opts, mode: "worker", record: true });
  const { openCore } = await import("./core-driver.mjs");
  const { replayFrames } = await import("../../js/engine-core/rider-inputs.ts");
  const { PHYSICS_TICK_SEC } = await import("../../js/engine-core/tick.ts");
  const drv = await openCore({ mode: "worker", seed: opts.seed });
  await drv.run(0.5);
  if (opts.warm) await drv.core.warmUp();
  const start = await drv.core.readOutputs();
  if (start.tick !== orig.record.startTick) throw new Error(`повтор: начало на тике ${start.tick}, запись — с ${orig.record.startTick}`);
  const rep = await drv.core.stepFramesCollect(replayFrames(orig.record, PHYSICS_TICK_SEC));
  await drv.close();
  const byTick = new Map(rep.map((o) => [o.tick, o]));
  const picked = [];
  const strip = (o) => JSON.stringify({ ...o, simTimeSec: 0, stepSimDt: 0 }); // часы кадра у повтора свои
  for (const o of orig.outs) {
    const r = byTick.get(o.tick);
    if (!r) throw new Error(`повтор: нет тика ${o.tick}`);
    if (strip(r) !== strip(o)) {
      const a = JSON.parse(strip(o));
      const b = JSON.parse(strip(r));
      const diff = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}: ${JSON.stringify(a[k])} ≠ ${JSON.stringify(b[k])}`);
      throw new Error(`повтор разошёлся с прогоном на тике ${o.tick}: ${diff.join("; ").slice(0, 600)}`);
    }
    picked.push(r);
  }
  const entries = orig.record.entries.length;
  console.log(`   запись: тики ${orig.record.startTick}…${orig.record.endTick}, изменений ${entries}, кадры ${JSON.stringify(orig.record.frames)}, JSON ${JSON.stringify(orig.record).length} байт; повтор совпал по всему выходу`);
  return { trace: traceFromOutputs(orig.times, picked), errors: orig.errors };
}

const KICKS = [0.3, 1.2, 2.1, 3.0, 3.9, 4.8].map((t) => ({ t, do: "kick" }));
/** Перегазовки клавишей W: 4 раза по 0.13 с с паузой 0.37 с, начиная с t0. */
const blips = (t0) => [0, 1, 2, 3].flatMap((k) => [{ t: t0 + 0.5 * k, do: "keyDown", key: "KeyW" }, { t: t0 + 0.5 * k + 0.13, do: "keyUp", key: "KeyW" }]);

// Зерно генератора физики — по умолчанию, как у приложения (seed сценариев приложения — это
// Math.random отрисовки, а не физика).
const WARM_RAMP = () => ({
  warm: true, duration: 15,
  actions: [...KICKS, { t: 9.5, do: "release" }, ...blips(12.5)],
  ramps: [{ t0: 5.5, t1: 6.5, from: 0, to: 1 }, { t0: 6.5, t1: 9.4, from: 1, to: 1 }]
});

export const SCENARIOS = {
  // Холодный (20 °C) пуск киком без подсоса.
  "2t-cold-kicks": () => runScenario({ seed: 1, duration: 8, actions: KICKS }),
  // Прогретый: кик → холостой → газ плавно за 1 с → 3 с отсечка → сброс → перегазовки.
  "2t-warm-ramp": () => runScenario({
    seed: 3, warm: "warmUpEngineThermal()", duration: 15,
    actions: [...KICKS, { t: 9.5, do: "release" }, ...blips(12.5)],
    ramps: [{ t0: 5.5, t1: 6.5, from: 0, to: 1 }, { t0: 6.5, t1: 9.4, from: 1, to: 1 }]
  }),
  // Прогретый: резкий полный газ клавишей W с холостого.
  "2t-warm-snap": () => runScenario({
    seed: 4, warm: "warmUpEngineThermal()", duration: 9,
    actions: [...KICKS, { t: 5, do: "keyDown", key: "KeyW" }, { t: 8, do: "keyUp", key: "KeyW" }]
  }),
  // 4Т прогретый: электростартер 3 с → холостой → газ за 1 с → сброс → перегазовки.
  "4t-warm-rev": () => runScenario({
    query: "?engine=4t", obs: OBS_4T, seed: 2, warm: "FourStroke.warmUp(FourStrokeState)", duration: 14,
    rpmExpr: OBS_4T.rpm,
    actions: [{ t: 0, do: "keyDown", key: "KeyK" }, { t: 3, do: "keyUp", key: "KeyK" }, { t: 9.5, do: "release" }, ...blips(11.5)],
    ramps: [{ t0: 6, t1: 7, from: 0, to: 1 }, { t0: 7, t1: 9.4, from: 1, to: 1 }]
  }),
  // 4Т холодный с подсосом (C).
  "4t-cold-choke": () => runScenario({
    query: "?engine=4t", obs: OBS_4T, seed: 5, duration: 8, rpmExpr: OBS_4T.rpm,
    actions: [{ t: 0, do: "keyDown", key: "KeyC" }, { t: 0.05, do: "keyUp", key: "KeyC" }, { t: 0.1, do: "keyDown", key: "KeyK" }, { t: 3.1, do: "keyUp", key: "KeyK" }]
  })
};

// Развёртки диностенда (шаг 1000 об/мин): кривые момента и мощности — главное, что должен
// сохранять любой рефакторинг.
import { runDyno } from "./dyno.mjs";
async function dynoTrace(kind, opts = {}) {
  const res = await runDyno(kind, { step: 1000, ...opts });
  const trace = { t: res.points.map((p) => p.rpm) };
  for (const k of Object.keys(res.points[0])) if (k !== "rpm") trace[k] = res.points.map((p) => (p[k] == null ? NaN : p[k]));
  return { trace, errors: res.errors };
}
SCENARIOS["2t-dyno"] = () => dynoTrace("2t");
SCENARIOS["4t-dyno"] = () => dynoTrace("4t");
// Ядро 2Т без браузера (чистый Node, EngineCore в процессе): обязано совпасть с эталоном приложения 2t-dyno бит в бит.
SCENARIOS["2t-dyno-headless"] = () => dynoTrace("2t", { headless: true });
// Ядро в потоке (worker_threads, ТЗ Э1.4): тот же стенд — бит в бит с приложением.
SCENARIOS["2t-dyno-worker"] = () => dynoTrace("2t", { worker: true });
// Кик, холостой, газ, перегазовки через EngineCore в потоке — бит в бит с приложением (2t-warm-ramp).
SCENARIOS["2t-warm-ramp-worker"] = () => runCoreScenario({ ...WARM_RAMP(), mode: "worker" });
// Запись ввода и её повтор по тикам в другом потоке — бит в бит с прогоном и с приложением.
SCENARIOS["2t-warm-ramp-replay"] = () => runCoreReplay(WARM_RAMP());
// Фиксированный шаг физики: на 30 Гц экрана — тот же результат, что на 60 Гц, бит в бит.
SCENARIOS["2t-dyno-30hz"] = () => dynoTrace("2t", { frameDtSec: 1 / 30 });
SCENARIOS["4t-dyno-30hz"] = () => dynoTrace("4t", { frameDtSec: 1 / 30 });
export const GOLDEN_ALIAS = { "2t-dyno-headless": "2t-dyno", "2t-dyno-worker": "2t-dyno", "2t-warm-ramp-worker": "2t-warm-ramp", "2t-warm-ramp-replay": "2t-warm-ramp", "2t-dyno-30hz": "2t-dyno", "4t-dyno-30hz": "4t-dyno" };
