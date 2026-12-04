// Физика не зависит от разбивки тиков на кадры (ТЗ Э1.11): один и тот же сценарий (прогрев,
// кик, холостой, газ пальцем, сброс, перегазовки клавишей) кадрами по 1, 2, 3, 4 и 8 тиков даёт
// одинаковый выход ядра бит в бит. Плюс повтор записи ввода с другой разбивкой кадров.
// Каждый прогон — своё ядро в потоке (worker_threads), все параллельно.
//   node tools/harness/tick-grouping.mjs
import { workerCore } from "./core-driver.mjs";
import { PHYSICS_TICK_SEC as T } from "../../js/engine-core/tick.ts";
import { replayFrames } from "../../js/engine-core/rider-inputs.ts";

const GROUPS = [1, 2, 3, 4, 8];
const SAMPLE = 24; // НОК разбивок: снимок выхода каждые 24 тика
const WARM_TICK = 120;
const END = 3360;

/** Ввод сценария по тикам (кратно 24 — начало кадра при любой разбивке). */
function scenarioInputs() {
  const ev = new Map();
  const add = (t, controls, kick = false) => ev.set(t, { controls: { ...(ev.get(t)?.controls || {}), ...controls }, kick: kick || ev.get(t)?.kick });
  for (const t of [168, 384, 600, 816]) add(t, {}, true);
  add(1320, { throttleHold: true, throttleTarget: 0.5 });
  add(1440, { throttleHold: true, throttleTarget: 1 });
  add(2160, { throttleHold: false, throttleTarget: null });
  for (let k = 0; k < 4; k += 1) {
    add(2640 + 120 * k, { throttleKey: true });
    add(2640 + 120 * k + 48, { throttleKey: false });
  }
  return ev;
}

/** Выход ядра без часов кадра (длительность кадра и сумма dt кадров — не физика). */
const physicsOut = (o) => JSON.stringify({ ...o, stepSimDt: 0, simTimeSec: 0 });

async function runGrouped(n, { record = false } = {}) {
  const core = await workerCore();
  await core.init(null, null, null);
  const ev = scenarioInputs();
  const samples = new Map();
  let tick = 0;
  let rpm = 0;
  while (tick < END) {
    if (tick === WARM_TICK) {
      await core.warmUp();
      if (record) await core.startInputRecording();
    }
    const e = ev.get(tick);
    let inputs = null;
    if (e) {
      inputs = { controls: e.controls };
      if (e.kick && rpm < 900) inputs.actions = [{ type: "quickKick", cadence: 0 }];
    }
    const o = await core.stepFrames([inputs ? { dt: n * T, inputs } : { dt: n * T }]);
    tick += n;
    rpm = o.rpm;
    if (o.tick !== tick) throw new Error(`по ${n}: после кадра тик ${o.tick}, ожидался ${tick}`);
    if (tick % SAMPLE === 0) samples.set(tick, physicsOut(o));
  }
  const rec = record ? await core.stopInputRecording() : null;
  await core.close();
  return { samples, rec };
}

function compare(label, a, b) {
  for (const [t, x] of a) {
    const y = b.get(t);
    if (y === undefined) return `${label}: нет снимка на тике ${t}`;
    if (x !== y) {
      const A = JSON.parse(x);
      const B = JSON.parse(y);
      const keys = Object.keys(A).filter((k) => JSON.stringify(A[k]) !== JSON.stringify(B[k]));
      return `${label}: расхождение на тике ${t}: ${keys.map((k) => `${k} ${JSON.stringify(A[k])} ≠ ${JSON.stringify(B[k])}`).join("; ").slice(0, 500)}`;
    }
  }
  return null;
}

const t0 = Date.now();
const runs = await Promise.all(GROUPS.map((n) => runGrouped(n, { record: n === 4 })));
const base = runs[GROUPS.indexOf(4)];
const errors = [];
GROUPS.forEach((n, i) => {
  if (n === 4) return;
  const err = compare(`по ${n} тика(ов) на кадр против 4`, base.samples, runs[i].samples);
  if (err) errors.push(err);
});

// Повтор записи (прогон шёл по 4 тика на кадр) кадрами по 1 и по 3 тика.
const rec = base.rec;
for (const per of [1, 3]) {
  const core = await workerCore();
  await core.init(null, null, null);
  await core.stepFrames(Array.from({ length: WARM_TICK }, () => ({ dt: T })));
  await core.warmUp();
  const outs = await core.stepFramesCollect(replayFrames(rec, T, per));
  await core.close();
  const rep = new Map(outs.filter((o) => o.tick % SAMPLE === 0 && o.tick > WARM_TICK).map((o) => [o.tick, physicsOut(o)]));
  const recorded = new Map([...base.samples].filter(([t]) => t > WARM_TICK));
  const err = compare(`повтор записи по ${per} тика(ов) на кадр`, recorded, rep);
  if (err) errors.push(err);
}

const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (errors.length) {
  console.log(`РАСХОЖДЕНИЕ разбивка тиков на кадры (${secs} с):`);
  for (const e of errors) console.log("   " + e);
  process.exit(1);
}
console.log(`OK  разбивка тиков на кадры ${GROUPS.join("/")} (${secs} с): выход ядра бит в бит на ${base.samples.size} снимках; повтор записи (${rec.entries.length} изменений) по 1 и 3 тика на кадр — бит в бит`);
process.exit(0);
