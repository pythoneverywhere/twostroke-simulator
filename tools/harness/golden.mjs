// Эталон физики.
//   node tools/harness/golden.mjs record [имя…]  — записать эталон в tools/harness/golden/
//   node tools/harness/golden.mjs check  [имя…]  — прогнать и сравнить с эталоном
// Сравнение: наибольшее отклонение по каждой величине относительно её размаха в эталоне.
// После «чистого» рефакторинга (без изменения формул) расхождение должно быть 0.
import { SCENARIOS, GOLDEN_ALIAS } from "./scenarios.mjs";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "golden");
const [mode = "check", ...names] = process.argv.slice(2);
const list = names.length ? names : Object.keys(SCENARIOS);
// Допуск по умолчанию: строгий. Можно ослабить: TOL=1e-6 node golden.mjs check
const TOL = Number(process.env.TOL || 0);

function compare(ref, cur) {
  const rows = [];
  let worst = 0;
  for (const k of Object.keys(ref)) {
    if (k === "t") continue;
    // JSON хранит NaN как null — приводим обратно.
    const a = ref[k].map((v) => (v === null ? NaN : v));
    const b = (cur[k] || []).map((v) => (v === null ? NaN : v));
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of a) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = Math.max(1e-12, hi - lo, Math.abs(hi) * 1e-9);
    let maxDev = 0;
    let at = -1;
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
      const x = a[i];
      const y = b[i];
      const d = (x === y || (Number.isNaN(x) && Number.isNaN(y))) ? 0 : Number.isFinite(x) && Number.isFinite(y) ? Math.abs(x - y) / span : Infinity;
      if (d > maxDev) { maxDev = d; at = i; }
    }
    worst = Math.max(worst, maxDev);
    rows.push({ k, maxDev, at: at >= 0 ? ref.t[at] ?? at : null, ref: at >= 0 ? a[at] : null, cur: at >= 0 ? b[at] : null });
  }
  return { worst, rows };
}

let failed = false;
mkdirSync(DIR, { recursive: true });
for (const name of list) {
  const t0 = Date.now();
  const { trace, errors } = await SCENARIOS[name]();
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const file = path.join(DIR, `${GOLDEN_ALIAS[name] || name}.json`);
  if (errors.length) console.log(`  ! ${name}: ошибки страницы:\n    ${errors.slice(0, 5).join("\n    ")}`);
  if (mode === "record" && GOLDEN_ALIAS[name]) continue; // сверяется с чужим эталоном
  if (mode === "record") {
    writeFileSync(file, JSON.stringify(trace));
    const rpm = trace.rpm;
    if (rpm) console.log(`записан ${name} (${secs} с), кадров ${rpm.length}, об/мин max ${Math.round(Math.max(...rpm))}, в конце ${Math.round(rpm[rpm.length - 1])}`);
    else console.log(`записан ${name} (${secs} с), точек ${trace.t.length}`);
    continue;
  }
  if (!existsSync(file)) {
    console.log(`нет эталона ${name}`);
    failed = true;
    continue;
  }
  const { worst, rows } = compare(JSON.parse(readFileSync(file, "utf8")), trace);
  const ok = worst <= TOL;
  if (!ok) failed = true;
  console.log(`${ok ? "OK " : "РАСХОЖДЕНИЕ"} ${name} (${secs} с): наибольшее отклонение ${worst.toExponential(2)} от размаха`);
  if (!ok) for (const r of rows.filter((x) => x.maxDev > TOL)) console.log(`   ${r.k}: ${r.maxDev.toExponential(2)} при t=${r.at} (эталон ${r.ref}, сейчас ${r.cur})`);
}
process.exit(failed ? 1 : 0);
