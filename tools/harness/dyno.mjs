// Виртуальный тормозной диностенд (steady-state, как стенд с вихретоковым тормозом):
// вал держится на заданных оборотах (fixedOmega), газ полностью открыт; после установления
// режима за окно измерения считаются средние по накопительным счётчикам модели.
//
//   node tools/harness/dyno.mjs [2t|4t] [--headless | --worker] [--from 3000] [--to 12000] [--step 500] [--json файл]
//                                [--parts crank=crank-light,reed=reed-6-carbon]   (детали каталога, 2Т)
//                                [--simplified]   (2Т, --headless/--worker: упрощённая модель, SimSettings)
//
// Эффективный момент = индикаторный − трение (то, что поглощает тормоз стенда).
import { loadLegacySim } from "./legacy-loader.mjs";
import { writeFileSync } from "node:fs";
import { defaultSimSettings } from "../../js/engine-core/tune/legacy.ts";

const RHO_AMB = 101325 / (287.05 * 293.15);

const ENGINES = {
  "2t": {
    query: "?engine=2t",
    warm: "warmUpEngineThermal()",
    state: "gasModel",
    revsPerCycle: 1,
    displacement: "gasModel.displacement",
    limiter: "getRevLimiterRpm()",
    range: [3000, 12000]
  },
  "4t": {
    query: "?engine=4t",
    warm: "FourStroke.warmUp(FourStrokeState)",
    state: "FourStrokeState",
    revsPerCycle: 2,
    displacement: "FourStroke.SPEC ? FourStroke.SPEC.Vd : 249.4e-6",
    limiter: "Infinity",
    range: [3000, 13500]
  }
};

/**
 * Развёртка. settleSec — сколько держать точку до замера (волны в трубе, тепловое
 * состояние камеры), measureSec — окно усреднения.
 */
export async function runDyno(kind = "2t", { from, to, step = 500, settleSec = 0.5, measureSec = 0.5, seed = 7, throttle = 1, headless = false, worker = false, frameDtSec, parts = null, simplified = false } = {}) {
  const E = ENGINES[kind];
  if ((headless || worker) && kind !== "2t") throw new Error("без браузера пока только ядро 2Т");
  const fopt = frameDtSec ? { frameDtSec } : {};
  // Без браузера — только через EngineCore: в этом процессе (headless) или в потоке (worker).
  if (headless || worker) return runDynoCore({ from, to, step, settleSec, measureSec, throttle, parts, simplified, mode: worker ? "worker" : "direct", ...fopt });
  if (simplified) throw new Error("--simplified — только с --headless или --worker (ядро через EngineCore)");
  const sim = await loadLegacySim({ query: E.query, seed, ...fopt });
  if (parts && kind === "2t") {
    // Детали из каталога ставятся до прогрева (как на заглушенном моторе).
    for (const [slot, id] of Object.entries(parts)) {
      if (!sim.ev(`setEnginePart(${JSON.stringify(slot)}, ${JSON.stringify(id)}) || engineSelection[${JSON.stringify(slot)}] === ${JSON.stringify(id)}`)) throw new Error(`деталь «${id}» не ставится на место «${slot}»`);
    }
  }
  sim.run(0.5); // поплавковая камера
  sim.ev(E.warm);
  sim.throttle(true, throttle);
  const Vd = sim.ev(E.displacement);
  const limiter = sim.ev(E.limiter);
  const lo = from ?? E.range[0];
  const hi = Math.min(to ?? E.range[1], Number.isFinite(limiter) ? limiter - 200 : Infinity);
  const tot = () => JSON.parse(sim.ev(`JSON.stringify(${E.state}.totals)`));
  const points = [];
  for (let rpm = lo; rpm <= hi + 1e-6; rpm += step) {
    sim.ev(`${E.state}.fixedOmega = ${(rpm * 2 * Math.PI) / 60}`);
    sim.run(settleSec);
    const a = tot();
    sim.run(measureSec);
    const b = tot();
    const Thead = kind === "2t" ? sim.ev("engineThermal.T.head") - 273.15 : sim.ev("FourStrokeState.thermal.head") - 273.15;
    points.push(dynoPoint(rpm, a, b, Vd, E.revsPerCycle, Thead));
  }
  const errors = sim.errors.slice();
  const primaryCR = kind === "2t" ? sim.ev("gasModel.primaryCompressionRatio") : null;
  sim.close();
  return { kind, Vd, points, errors, parts, primaryCR };
}

/** Стенд 2Т через EngineCore: тормоз — connectLoad({ kind: "brake" }), газ — ввод водителя. */
async function runDynoCore({ from, to, step, settleSec, measureSec, throttle, parts, mode, frameDtSec, simplified = false }) {
  const E = ENGINES["2t"];
  const { openCore } = await import("./core-driver.mjs");
  // Детали из каталога ставятся до прогрева (как на заглушенном моторе).
  const sim = simplified ? { ...defaultSimSettings(), simplifiedPhysics: true } : undefined;
  const drv = await openCore({ mode, build: parts ? { selection: parts } : null, sim, ...(frameDtSec ? { frameDtSec } : {}) });
  const { core } = drv;
  await drv.run(0.5); // поплавковая камера
  await core.warmUp();
  drv.throttle(true, throttle);
  const o0 = await core.readOutputs();
  const Vd = o0.displacementM3;
  const limiter = o0.revLimiterRpm;
  const lo = from ?? E.range[0];
  const hi = Math.min(to ?? E.range[1], Number.isFinite(limiter) ? limiter - 200 : Infinity);
  const points = [];
  for (let rpm = lo; rpm <= hi + 1e-6; rpm += step) {
    await core.connectLoad({ kind: "brake", rpm });
    const a = (await drv.run(settleSec)).totals;
    const ob = await drv.run(measureSec);
    const b = ob.totals;
    points.push(dynoPoint(rpm, a, b, Vd, E.revsPerCycle, ob.temps.headK - 273.15));
  }
  const primaryCR = (await core.readOutputs()).crankcaseCompressionRatio;
  await drv.close();
  return { kind: "2t", Vd, points, errors: drv.errors.slice(), parts, primaryCR, via: (mode === "worker" ? "EngineCore в worker_threads" : "EngineCore в процессе") + (simplified ? ", упрощённая модель" : "") };
}

/** Точка стенда по приращениям накопительных счётчиков за окно измерения. */
function dynoPoint(rpm, a, b, Vd, revsPerCycle, Thead) {
  const dAng = b.angle - a.angle;
  const dT = b.time - a.time;
  const torque = (b.brakeWork - a.brakeWork) / dAng; // Н·м
  const torqueInd = (b.indicatedWork - a.indicatedWork) / dAng;
  const powerW = (b.brakeWork - a.brakeWork) / dT;
  const air = b.air - a.air;
  const fuel = b.fuel - a.fuel;
  const cycles = dAng / (2 * Math.PI * revsPerCycle);
  return {
    rpm,
    torque,
    powerKw: powerW / 1000,
    hp: (powerW / 1000) * 1.341,
    bmepBar: (torque * 2 * Math.PI * revsPerCycle) / Vd / 1e5,
    imepBar: (torqueInd * 2 * Math.PI * revsPerCycle) / Vd / 1e5,
    fmepBar: ((torqueInd - torque) * 2 * Math.PI * revsPerCycle) / Vd / 1e5,
    afr: fuel > 0 ? air / fuel : null,
    // Коэффициент подачи (2Т) / наполнение по воздуху через карбюратор (4Т), к ρ при 20 °C.
    dr: air / cycles / (RHO_AMB * Vd),
    bsfc: powerW > 0 ? (fuel / dT) / (powerW / 3.6e9) : null, // г/кВт·ч
    Thead
  };
}

export function formatDyno(res) {
  const f = (x, d = 1) => (x == null || !Number.isFinite(x) ? "  —" : x.toFixed(d));
  const lines = [];
  lines.push(`${res.kind.toUpperCase()}  ${(res.Vd * 1e6).toFixed(1)} см³ — полный газ, обороты держит стенд${res.via ? ` (${res.via})` : ""}`);
  if (res.parts) lines.push(`Детали: ${Object.entries(res.parts).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  if (res.primaryCR) lines.push(`Степень сжатия в картере ${res.primaryCR.toFixed(3)}`);
  lines.push(" об/мин  М,Н·м   кВт    л.с.  BMEP  IMEP  FMEP   AFR   подача  BSFC г/кВт·ч  Tгол,°C");
  for (const p of res.points) {
    lines.push(`${String(p.rpm).padStart(7)} ${f(p.torque, 2).padStart(6)} ${f(p.powerKw, 2).padStart(6)} ${f(p.hp, 1).padStart(6)} ${f(p.bmepBar, 2).padStart(5)} ${f(p.imepBar, 2).padStart(5)} ${f(p.fmepBar, 2).padStart(5)} ${f(p.afr, 1).padStart(5)} ${f(p.dr, 2).padStart(7)} ${f(p.bsfc, 0).padStart(9)} ${f(p.Thead, 0).padStart(9)}`);
  }
  const best = res.points.reduce((m, p) => (p.powerKw > m.powerKw ? p : m), res.points[0]);
  const bestT = res.points.reduce((m, p) => (p.torque > m.torque ? p : m), res.points[0]);
  lines.push(`Пик мощности ${best.powerKw.toFixed(2)} кВт (${best.hp.toFixed(1)} л.с.) на ${best.rpm}; пик момента ${bestT.torque.toFixed(2)} Н·м на ${bestT.rpm}.`);
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const kind = args[0] && !args[0].startsWith("--") ? args[0] : "2t";
  const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const res = await runDyno(kind, {
    from: opt("from") ? Number(opt("from")) : undefined,
    to: opt("to") ? Number(opt("to")) : undefined,
    step: opt("step") ? Number(opt("step")) : 500,
    headless: args.includes("--headless"),
    worker: args.includes("--worker"),
    simplified: args.includes("--simplified"),
    parts: opt("parts") ? Object.fromEntries(opt("parts").split(",").map((kv) => kv.split("="))) : null
  });
  console.log(formatDyno(res));
  if (res.errors.length) console.log("Ошибки страницы:\n" + res.errors.slice(0, 5).join("\n"));
  if (opt("json")) writeFileSync(opt("json"), JSON.stringify(res, null, 1));
  process.exit(0);
}
