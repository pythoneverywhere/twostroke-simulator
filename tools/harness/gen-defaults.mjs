// Значения настроек по умолчанию для ядра 2Т без браузера: берутся со страницы (после запуска
// приложения, до любых действий) для всех id, которые физика запрашивает в эталонных сценариях.
import { loadLegacySim } from "./legacy-loader.mjs";
import { writeFileSync } from "node:fs";
const sim = await loadLegacySim({});
const all = JSON.parse(sim.ev(`JSON.stringify(Object.fromEntries([...document.querySelectorAll("input[id],select[id]")].map((e) => [e.id, e.type === "checkbox" ? e.checked : e.value])))`));
sim.close();
const ids = new Set();
// повторный прогон с доступом к списку: короткий 2Т-сценарий + электростартер + износ
const s2 = await loadLegacySim({});
s2.ev("warmUpEngineThermal()");
s2.key("KeyK"); s2.key("KeyK", false);
s2.run(2);
s2.ev("throttleHandle.isHolding = true; throttleHandle.pointerTarget = 1");
s2.run(2);
for (const id of s2.ev("getRequestedInputIds()")) ids.add(id);
s2.close();
const out = {};
for (const id of [...ids].sort()) {
  out[id] = id in all ? all[id] : null; // null — такого поля на странице нет
}
const text = `import type { CoreInputValues } from "./env.ts";

/**
 * Настройки ядра 2Т по умолчанию (как поля панели при запуске приложения) — для прогонов без
 * браузера. Сгенерировано tools/harness/gen-defaults.mjs из index.html; строки — value полей,
 * булевы — checked флажков, null — поля нет (физика берёт своё значение по умолчанию).
 */
const TWO_STROKE_DEFAULT_INPUTS: CoreInputValues = ${JSON.stringify(out, null, 2).replace(/"([A-Za-z_$][\w$]*)":/g, "$1:")};

export { TWO_STROKE_DEFAULT_INPUTS };
`;
writeFileSync("js/engine-core/two-stroke-defaults.ts", text);
console.log(Object.keys(out).length, "настроек:", Object.keys(out).join(", "));
process.exit(0);
