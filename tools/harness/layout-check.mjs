// Проверка компоновки YZ125 (engine-core/layout): всё, что стоит внутри картера, помещается в
// его контур; пары шестерён КПП сидят на общем межосевом; передаточные числа — из зубьев.
//   node tools/harness/layout-check.mjs
import { getYz125Layout, SHAFTS, gearPairRadii, GEARBOX_CENTER_MM, getGearRatiosFromTeeth } from "../../js/engine-core/layout/yz125-layout.ts";
const parts = getYz125Layout();
const caseR = parts.find((p) => p.id === "caseR");
function inside(poly, x, y) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; }
let bad = 0;
for (const p of parts) {
  if (p.kind !== "disc" || p.at) continue;
  if (p.z1 <= -58 || p.z0 >= 58) continue; // снаружи картера
  const s = SHAFTS[p.shaft];
  for (let a = 0; a < 360; a += 10) {
    const x = s.x + Math.cos(a * Math.PI / 180) * p.r, y = s.y + Math.sin(a * Math.PI / 180) * p.r;
    if (!inside(caseR.poly, x, y)) { console.log("вне картера:", p.id); bad++; break; }
  }
}
for (let g = 1; g <= 6; g++) { const r = gearPairRadii(g); if (Math.abs(r.main + r.counter - GEARBOX_CENTER_MM) > 1e-9) { console.log("пара", g); bad++; } }
const legacy = [31 / 13, 29 / 16, 28 / 19, 23 / 18, 26 / 23, 21 / 21];
if (getGearRatiosFromTeeth().some((r, i) => r !== legacy[i])) { console.log("передаточные числа разошлись с прежними"); bad++; }
if (bad) {
  console.log(`Компоновка: замечаний ${bad}`);
  process.exit(1);
}
console.log("Компоновка: всё внутри картера, пары на межосевом, ряд КПП прежний");
