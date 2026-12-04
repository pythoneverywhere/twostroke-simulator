// Проверки каталога деталей и сборщика (без физики): штатный набор, совместимость, зазоры.
//   node tools/harness/parts-check.mjs
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const load = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

await load("js/engine-core/headless-env.ts");
const cat = await load("js/engine-core/parts/catalog-2t.ts");
const { computeEngineBuild2T, normalizeSelection } = await load("js/engine-core/parts/build-2t.ts");

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "OK " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed += 1;
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Каталог: id уникальны, у каждого вида ровно одна штатная деталь, у места есть детали.
const ids = new Set();
for (const p of cat.PARTS_2T) {
  check(`id «${p.id}» уникален`, !ids.has(p.id));
  ids.add(p.id);
}
const kinds = new Set(Object.values(cat.SLOT_KIND));
for (const kind of kinds) {
  const stock = cat.PARTS_2T.filter((p) => p.kind === kind && p.stock);
  check(`вид «${kind}»: одна штатная деталь`, stock.length === 1, `${stock.length}`);
}
for (const p of cat.PARTS_2T) check(`«${p.id}»: вид есть среди мест`, kinds.has(p.kind));

// Штатный набор: без замечаний, параметры — прежние константы физики.
const stock = computeEngineBuild2T(cat.STOCK_SELECTION_2T);
check("штатный набор собирается без замечаний", stock.ok && stock.issues.length === 0, JSON.stringify(stock.issues));
const B = stock.build;
check("штатный коленвал: 0.0042 кг·м², щёки Ø112, зазор 2.7 мм", B.crankInertiaKgM2 === 0.0042 && B.webRadiusM === 0.056 && B.webGapM === 0.0027 && B.webThickPerBore === 0.36 && B.webFillFrac === 1);
check("штатные лепестки: s=0.5, 8.5 см²", B.reed.stiffness === 0.5 && B.reed.massFactor === 1 && B.reed.zeta === 0.18 && B.reed.maxAreaM2 === 8.5e-4);
check("штатные цилиндр и головка", B.liner === "nikasil" && B.barrelHeatCapJK === 1.1 * 900 && B.headHeatCapJK === 0.55 * 900 && B.headCoolAreaM2 === 0.12 && B.barrelCoolAreaM2 === 0.26);
check("штатные поршень, шатун, свеча", B.pistonAlloy === "4032" && B.crownMeltK === 830 && B.rodSafeRpm === 13500 && B.plugTipOffsetK === 0);
check("штатный рекомендуемый зазор ≈0.045 мм", near(B.recommendedClearanceMm, 0.045, 0.001), B.recommendedClearanceMm.toFixed(4));

// Чугунная гильза: с поршнем со вставками ≈0.08, с литым — предупреждение и ≈0.12.
const ironStrut = computeEngineBuild2T({ ...cat.STOCK_SELECTION_2T, cylinder: "cyl-iron", piston: "piston-strut" });
check("чугун + поршень со вставками: зазор ≈0.08 мм, без ошибок", ironStrut.ok && near(ironStrut.build.recommendedClearanceMm, 0.082, 0.003), ironStrut.build.recommendedClearanceMm.toFixed(4));
const ironCast = computeEngineBuild2T({ ...cat.STOCK_SELECTION_2T, cylinder: "cyl-iron" });
check("чугун + литой поршень: предупреждение, зазор ≈0.12 мм", ironCast.ok && ironCast.issues.some((i) => i.level === "warn") && near(ironCast.build.recommendedClearanceMm, 0.122, 0.003), ironCast.build.recommendedClearanceMm.toFixed(4));
const forged = computeEngineBuild2T({ ...cat.STOCK_SELECTION_2T, piston: "piston-forged" });
check("кованый поршень: предупреждение о зазоре ≈0.07", forged.ok && forged.issues.some((i) => i.level === "warn") && near(forged.build.recommendedClearanceMm, 0.07, 0.003), forged.build.recommendedClearanceMm.toFixed(4));

// Выбор с чужими/неизвестными деталями заменяется штатными.
const sel = normalizeSelection({ crank: "reed-6-carbon", reed: "reed-6-carbon", piston: "нет-такой", junk: 1 });
check("деталь не того вида не встаёт на место", sel.crank === cat.STOCK_SELECTION_2T.crank && sel.reed === "reed-6-carbon" && sel.piston === cat.STOCK_SELECTION_2T.piston);

// Масса набора — сумма деталей.
const mass = Object.values(cat.STOCK_SELECTION_2T).reduce((m, id) => m + cat.getPart(id).massKg, 0);
check("масса штатного набора", near(B.massKg, mass, 1e-9), `${B.massKg.toFixed(3)} кг`);

if (failed) {
  console.log(`\nНе прошло проверок: ${failed}`);
  process.exit(1);
}
console.log("\nКаталог деталей: всё в порядке");
