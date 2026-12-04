// Сравнение состояния физики: приложение в jsdom против ядра без браузера, после N кадров.
import { loadLegacySim } from "./legacy-loader.mjs";
import { loadHeadless2T } from "./headless-loader.mjs";
const N = Number(process.argv[2] || 0);
const OBJ = ["engineGeom", "engine", "gasModel", "engineThermal", "carbState", "exhaustPipe", "drivetrain", "electricStarter", "throttleHandle", "kickStarter", "engineWear", "ignitionMap"];
const dump = (sim) => JSON.parse(sim.ev(`JSON.stringify({ ${OBJ.map((o) => `${o}: typeof ${o} === "undefined" ? null : ${o}`).join(", ")} }, (k, v) => (v instanceof Float64Array || v instanceof Float32Array) ? Array.from(v) : v)`));
const a = await loadLegacySim({});
for (let i = 0; i < N; i++) a.frame();
const A = dump(a); a.close();
const b = await loadHeadless2T({});
for (let i = 0; i < N; i++) b.frame();
const B = dump(b);
const diffs = [];
(function walk(x, y, p) {
  if (diffs.length > 40) return;
  if (typeof x === "number" && typeof y === "number") { if (!(x === y || (Number.isNaN(x) && Number.isNaN(y)))) diffs.push(`${p}: ${x} vs ${y}`); return; }
  if (x && y && typeof x === "object" && typeof y === "object") { for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], p + "." + k); return; }
  if (x !== y) diffs.push(`${p}: ${JSON.stringify(x)?.slice(0, 60)} vs ${JSON.stringify(y)?.slice(0, 60)}`);
})(A, B, "");
console.log(`после ${N} кадров: различий ${diffs.length}`);
for (const d of diffs.slice(0, 40)) console.log("  ", d);
process.exit(0);
