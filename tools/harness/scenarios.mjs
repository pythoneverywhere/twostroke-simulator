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
      else if (a.do === "release") sim.ev("throttleHandle.isHolding = false; throttleHandle.pointerTarget = null");
    }
    for (const r of ramps) {
      if (t >= r.t0 && t <= r.t1 + dt) {
        const x = r.from + (r.to - r.from) * Math.min(1, (t - r.t0) / Math.max(1e-9, r.t1 - r.t0));
        sim.ev(`throttleHandle.isHolding = true; throttleHandle.pointerTarget = ${x}`);
      }
    }
    sim.frame();
    sample();
  }
  const errors = sim.errors.slice();
  sim.close();
  return { trace, errors };
}

const KICKS = [0.3, 1.2, 2.1, 3.0, 3.9, 4.8].map((t) => ({ t, do: "kick" }));
/** Перегазовки клавишей W: 4 раза по 0.13 с с паузой 0.37 с, начиная с t0. */
const blips = (t0) => [0, 1, 2, 3].flatMap((k) => [{ t: t0 + 0.5 * k, do: "keyDown", key: "KeyW" }, { t: t0 + 0.5 * k + 0.13, do: "keyUp", key: "KeyW" }]);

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
// Ядро 2Т без браузера (чистый Node): обязано совпасть с эталоном приложения 2t-dyno бит в бит.
SCENARIOS["2t-dyno-headless"] = () => dynoTrace("2t", { headless: true });
// Фиксированный шаг физики: на 30 Гц экрана — тот же результат, что на 60 Гц, бит в бит.
SCENARIOS["2t-dyno-30hz"] = () => dynoTrace("2t", { frameDtSec: 1 / 30 });
SCENARIOS["4t-dyno-30hz"] = () => dynoTrace("4t", { frameDtSec: 1 / 30 });
export const GOLDEN_ALIAS = { "2t-dyno-headless": "2t-dyno", "2t-dyno-30hz": "2t-dyno", "4t-dyno-30hz": "4t-dyno" };
