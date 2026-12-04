// Ядро в рабочем состоянии сразу после init (Э1.3, найдено в Э1.5): до первого тика физики
// (step с dt = 0 и dt меньше тика) readOutputs / readWear / readEvents / readSettings работают без
// исключений, выход — «мотор ещё не запускался» (тик 0, вал стоит, давления атмосферные, числа
// конечные). Чтение ничего не меняет: дальше прогон бит в бит тот же, что без чтений.
// Напрямую (ядро в этом процессе) и через Worker (worker_threads).
//   node tools/harness/core-ready.mjs
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workerCore } from "./core-driver.mjs";
import { PHYSICS_TICK_SEC as T } from "../../js/engine-core/tick.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const t0 = Date.now();
const errors = [];

/** Все числа выхода конечные (вложенные объекты — тоже). null допустим (AFR до первого цикла). */
function nonFinite(o, prefix = "") {
  const bad = [];
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "number" && !Number.isFinite(v) && !(k === "revLimiterRpm" && v === Infinity)) bad.push(prefix + k);
    else if (v && typeof v === "object") bad.push(...nonFinite(v, `${prefix}${k}.`));
  }
  return bad;
}

/** Сценарий для любого ядра с асинхронным интерфейсом (core.step(dt, inputs) → Promise). */
async function earlyReads(label, core) {
  const P_ATM = 101325 * Math.pow(1 - 2.25577e-5 * 0, 5.25588); // высота по умолчанию — 0 м
  try {
    await core.init(null, null, null, { seed: 11 });
    for (const dt of [0, 1 / 1000]) {
      await core.step(dt);
      const o = await core.readOutputs();
      await core.readWear();
      await core.readEvents();
      await core.readSettings();
      if (o.tick !== 0) errors.push(`${label}: после step(${dt}) тик ${o.tick}, ожидался 0`);
      if (o.rpm !== 0) errors.push(`${label}: после step(${dt}) ${o.rpm} об/мин`);
      for (const k of ["pCylPa", "pCrankPa", "pIntakePa"]) {
        if (Math.abs(o[k] - P_ATM) > 1) errors.push(`${label}: ${k} = ${o[k]} Па, ожидалось атмосферное ${P_ATM.toFixed(0)}`);
      }
      const bad = nonFinite(o);
      if (bad.length) errors.push(`${label}: не числа в выходе: ${bad.join(", ")}`);
    }
  } catch (e) {
    errors.push(`${label}: исключение ${e.message.split("\n")[0]}`);
  }
}

/** Прогон после init: кик, холостой, газ; read — читать всё до первого тика. */
async function runAfter(core, read) {
  await core.init(null, null, null, { seed: 11 });
  if (read) {
    await core.step(0);
    await core.readOutputs();
    await core.readWear();
    await core.readEvents();
    await core.readSettings();
  }
  await core.step(1 / 1000, { actions: [{ type: "quickKick", cadence: 0 }] });
  const outs = [];
  for (let i = 0; i < 600; i += 1) {
    const o = await core.step(4 * T, i === 120 ? { actions: [{ type: "quickKick", cadence: 0 }] } : i === 300 ? { controls: { throttleHold: true, throttleTarget: 0.5 } } : null);
    if (i % 20 === 0) outs.push(JSON.stringify({ ...(o || (await core.readOutputs())) }));
  }
  return outs.join("\n");
}

// Напрямую: ядро в этом процессе (одно на процесс) — только ранние чтения; сравнение — в потоках.
{
  const { loadTwoStrokeCore } = await import(pathToFileURL(path.join(ROOT, "js/engine-core/two-stroke/two-stroke-headless.ts")).href);
  const c = loadTwoStrokeCore();
  const asyncCore = {
    init: async (...a) => c.init(...a),
    step: async (dt, inputs) => (c.step(dt, inputs), c.readOutputs()),
    readOutputs: async () => c.readOutputs(),
    readWear: async () => c.readWear(),
    readEvents: async () => c.readEvents(),
    readSettings: async () => c.readSettings()
  };
  await earlyReads("напрямую", asyncCore);
}

const worker = await workerCore();
await earlyReads("Worker", worker);
await worker.close();

const [withReads, without] = await Promise.all(
  [true, false].map(async (read) => {
    const core = await workerCore();
    const r = await runAfter(core, read);
    await core.close();
    return r;
  })
);
if (withReads !== without) errors.push("чтение до первого тика изменило дальнейший прогон");

const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (errors.length) {
  console.log(`ОШИБКА ядро до первого тика (${secs} с):`);
  for (const e of errors) console.log("   " + e);
  process.exit(1);
}
console.log(`OK  ядро до первого тика (${secs} с): init → step(0), step(1/1000 с) → readOutputs/readWear/readEvents/readSettings без исключений, тик 0, давления атмосферные — напрямую и через Worker; чтения не меняют дальнейший прогон`);
process.exit(0);
