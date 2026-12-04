// Сравнение со старым эталоном по средним за секунду (для осознанных изменений физики).
import { SCENARIOS } from "./scenarios.mjs";
import { readFileSync } from "node:fs";
const names = process.argv.slice(2).length ? process.argv.slice(2) : ["2t-cold-kicks", "2t-warm-ramp", "2t-warm-snap", "4t-warm-rev", "4t-cold-choke"];
for (const name of names) {
  const ref = JSON.parse(readFileSync(`tools/harness/golden/${name}.json`));
  const { trace } = await SCENARIOS[name]();
  const win = (tr) => { const out = []; for (let i = 0; i < tr.rpm.length; i += 60) { const s = tr.rpm.slice(i, i + 60); out.push(Math.round(s.reduce((a, b) => a + b, 0) / s.length)); } return out.join(" "); };
  console.log(name, "\n  эталон:", win(ref), "\n  сейчас:", win(trace));
}
process.exit(0);
