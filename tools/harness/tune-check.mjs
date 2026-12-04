// Э1.5: настройки мотора — объекты EngineTune / Ambient / RiderSetup / SimSettings (JSON с версией).
//  1. Миграции старых форматов: localStorage user-settings.v2 (ревизии _rev 2…5), ignition-map.v2,
//     конфиги v1 (из списка, JSON и кода TSC1.), значения полей панели; ошибки формата.
//  2. Старый формат → миграция → тот же мотор бит в бит: фикстура снята кодом ДО Э1.5
//     (fixtures/tune-legacy.json, коммит bd1f492), здесь — тот же сценарий на новом коде.
//  3. configure во время записи ввода (смена жиклёра и температуры воздуха посреди прогона)
//     попадает в запись с номером тика → повтор бит в бит; без этих записей повтор расходится.
//  4. Значения по умолчанию и пределы полей (engine-core/tune/legacy.ts) = разметка index.html.
//  5. Слои: engine-core/tune и env.ts не импортируют из app/ и не трогают DOM.
//   node tools/harness/tune-check.mjs
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { fileURLToPath } from "node:url";
import { workerCore } from "./core-driver.mjs";
import { PHYSICS_TICK_SEC as T } from "../../js/engine-core/tick.ts";
import { replayFrames } from "../../js/engine-core/rider-inputs.ts";
import { migrateAmbient, migrateEngineSettings, migrateEngineTune, migrateSimSettings } from "../../js/engine-core/tune/engine-tune.ts";
import { LEGACY_FIELDS, defaultEngineSettings, engineSettingsFromLegacyStorage, engineSettingsFromPanelValues, sanitizeRange, LEGACY_FIELD_BY_ID } from "../../js/engine-core/tune/legacy.ts";
import { applyConfigToSettings, decodeConfigText, encodeConfigCode, migrateConfig } from "../../js/engine-core/tune/config-format.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fx = JSON.parse(readFileSync(path.join(ROOT, "tools/harness/fixtures/tune-legacy.json"), "utf8"));
const t0 = Date.now();
const errors = [];
let passed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (e) {
    errors.push(`${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`);
  }
}
const eq = (a, b) => deepStrictEqual(a, b);
const throws = (fn, re) => {
  try {
    fn();
  } catch (e) {
    if (re && !re.test(e.message)) throw new Error(`не та ошибка: ${e.message}`);
    return;
  }
  throw new Error("ожидалась ошибка");
};
const D = () => defaultEngineSettings();
const with_ = (s, f) => (f(s), s);

/* ───────────── 1. Миграции ───────────── */

check("нет сохранений → по умолчанию", () => eq(engineSettingsFromLegacyStorage(null, null), D()));
check("повреждённые сохранения → по умолчанию", () => {
  eq(engineSettingsFromLegacyStorage("мусор", { a: 1 }), D());
  eq(engineSettingsFromLegacyStorage([1, 2], [1, 2, 3]), D());
});
check("телефон: упрощённая модель по умолчанию", () => eq(engineSettingsFromLegacyStorage(null, null, { mobile: true }).sim.simplifiedPhysics, true));
check("_rev 2: ускорение нагрева сброшено", () => {
  eq(engineSettingsFromLegacyStorage({ thermalAccel: 5, ambientTemp: 30 }, null).sim.thermalAccel, 1);
  eq(engineSettingsFromLegacyStorage({ thermalAccel: 5, _rev: 3 }, null).sim.thermalAccel, 5);
});
check("_rev 3 на телефоне: выбор упрощённой модели сброшен", () => {
  eq(engineSettingsFromLegacyStorage({ simplifiedPhysics: false, _rev: 3 }, null, { mobile: true }).sim.simplifiedPhysics, true);
  eq(engineSettingsFromLegacyStorage({ simplifiedPhysics: false, _rev: 4 }, null, { mobile: true }).sim.simplifiedPhysics, false);
  eq(engineSettingsFromLegacyStorage({ simplifiedPhysics: true, _rev: 3 }, null).sim.simplifiedPhysics, true);
});
check("_rev 4: карбюратор сброшен, кроме винта ХХ", () => {
  const s = engineSettingsFromLegacyStorage({ mainJet: 200, needleClip: 4, idleScrew: 1.5, _rev: 4 }, null);
  eq([s.tune.carb.mainJet, s.tune.carb.needleClip, s.tune.carb.idleScrewTurns], [178, 2, 1.5]);
  const s5 = engineSettingsFromLegacyStorage({ mainJet: 200, needleClip: 4, _rev: 5 }, null);
  eq([s5.tune.carb.mainJet, s5.tune.carb.needleClip], [200, 4]);
});
check("значение — как его принял бы ползунок (пределы, шаг)", () => {
  const f = (id, v) => sanitizeRange(LEGACY_FIELD_BY_ID.get(id), v);
  eq([f("mainJet", 300), f("mainJet", 100), f("mainJet", 179), f("mainJet", "180"), f("needleD", 2.7271), f("needleD", 2.725), f("airScrew", 1.4)], [240, 120, 180, 180, 2.725, 2.725, 1.375]);
  eq([f("mainJet", "abc"), f("mainJet", ""), f("mainJet", null), f("mainJet", true)], [null, null, null, null]);
  const s = engineSettingsFromLegacyStorage({ mainJet: "abc", pilotJet: 1000, revLimiterOn: "да", electricStarter: true, _rev: 5 }, null);
  eq([s.tune.carb.mainJet, s.tune.carb.pilotJet, s.tune.ignition.revLimiterOn, s.tune.electricStarter], [178, 100, true, true]);
});
check("карта зажигания: длина, числа, пределы −20…50°", () => {
  eq(engineSettingsFromLegacyStorage(null, [1, 2, 3]).tune.ignition.mapDeg, D().tune.ignition.mapDeg);
  eq(engineSettingsFromLegacyStorage(null, [...fx.ignitionMap.slice(0, 12), "x"]).tune.ignition.mapDeg, D().tune.ignition.mapDeg);
  eq(engineSettingsFromLegacyStorage(null, [99, -99, ...fx.ignitionMap.slice(2)]).tune.ignition.mapDeg.slice(0, 2), [50, -20]);
});

const fromStorage = engineSettingsFromLegacyStorage(fx.legacyStorage["twostroke.user-settings.v2"], fx.legacyStorage["twostroke.ignition-map.v2"]);
check("фикстура: localStorage → EngineSettings (значения не потерялись)", () => {
  const s = fromStorage;
  eq(s.tune.carb.mainJet, fx.panel.mainJet);
  eq(s.tune.ignition.mapDeg, fx.ignitionMap);
  eq([s.ambient.tempC, s.ambient.altitudeM, s.rider.massKg, s.sim.wearAccel], [fx.panel.ambientTemp, fx.panel.altitude, fx.panel.riderMass, fx.panel.wearAccel]);
  for (const f of LEGACY_FIELDS) {
    const v = f.group === "tune" ? f.path.reduce((o, k) => o[k], s.tune) : f.path.reduce((o, k) => o[k], s[f.group]);
    if (v !== fx.panel[f.id]) throw new Error(`${f.id}: ${v} ≠ ${fx.panel[f.id]}`);
  }
});
check("фикстура: значения полей панели (старый init) = localStorage", () => eq(with_(engineSettingsFromPanelValues(fx.panel), (s) => (s.tune.ignition.mapDeg = fx.ignitionMap.slice())), fromStorage));
// Конфиг v1 не хранил ускорение износа, электростартер и скорость времени — они берутся с мотора.
const configBase = () => with_(D(), (s) => (s.sim.wearAccel = fx.panel.wearAccel));
check("фикстура: конфиг v1 → v2 = localStorage", () => {
  const cfg = migrateConfig(fx.configV1);
  eq(cfg.version, 2);
  eq(cfg.sections.controls.ui, { masterVolume: 80 });
  eq(applyConfigToSettings(configBase(), cfg.sections), fromStorage);
  eq(applyConfigToSettings(D(), cfg.sections).sim.wearAccel, 0);
});
check("конфиг v2 → JSON → тот же", () => {
  const cfg = migrateConfig(fx.configV1);
  eq(migrateConfig(JSON.parse(JSON.stringify(cfg))), cfg);
});
check("конфиг: часть разделов ложится поверх текущих настроек", () => {
  const cfg = migrateConfig({ format: "twostroke.config", version: 1, sections: { carb: { mainJet: 186 } } });
  const s = applyConfigToSettings(D(), cfg.sections);
  eq(s, with_(D(), (x) => (x.tune.carb.mainJet = 186)));
});
check("конфиг v1: повреждённая карта пропущена, остальное применено", () => {
  const cfg = migrateConfig({ format: "twostroke.config", version: 1, sections: { ignition: { map: [1, 2], revLimiterRpm: 11000 } } });
  eq(applyConfigToSettings(D(), cfg.sections), with_(D(), (x) => (x.tune.ignition.revLimiterRpm = 11000)));
});
check("конфиг: не конфиг / новее программы / неверный тип → ошибка", () => {
  throws(() => migrateConfig({ format: "что-то" }), /не конфиг/);
  throws(() => migrateConfig({ format: "twostroke.config", version: 3, sections: {} }), /более новой версии/);
  throws(() => applyConfigToSettings(D(), { carb: { tune: { carb: { mainJet: "много" } } } }), /mainJet/);
  throws(() => applyConfigToSettings(D(), { ignition: { tune: { ignition: { mapDeg: [1, 2] } } } }), /mapDeg/);
});
check("EngineTune: версия, поля, типы", () => {
  const s = D();
  eq(migrateEngineSettings(JSON.parse(JSON.stringify(s))), s);
  throws(() => migrateEngineTune({ ...s.tune, v: 2 }), /версия 2/);
  throws(() => migrateEngineTune({ ...s.tune, v: undefined }), /нет версии/);
  throws(() => migrateEngineTune({ ...s.tune, electricStarter: "нет" }), /electricStarter/);
  throws(() => migrateEngineTune({ ...s.tune, carb: { ...s.tune.carb, pilotJet: NaN } }), /pilotJet/);
  throws(() => migrateAmbient({ v: 1, tempC: 20 }), /altitudeM/);
  throws(() => migrateSimSettings({ ...s.sim, simplifiedPhysics: 1 }), /simplifiedPhysics/);
  const extra = migrateEngineTune({ ...s.tune, лишнее: 1 });
  eq("лишнее" in extra, false);
});

// Код TSC1. (сжатый) — из фикстуры (собран при записи) и заново; TSC0. и JSON.
const codeChecks = (async () => {
  const want = fromStorage;
  for (const [label, text] of [
    ["код TSC1. из фикстуры", fx.configCode],
    ["ссылка #cfg=TSC1.", `https://example.invalid/twostroke/#cfg=${fx.configCode}`],
    ["JSON-файл v1", JSON.stringify(fx.configV1)],
    ["новый код TSC1.", await encodeConfigCode(fx.configV1)]
  ]) {
    try {
      eq(applyConfigToSettings(configBase(), migrateConfig(await decodeConfigText(text)).sections), want);
      passed += 1;
    } catch (e) {
      errors.push(`${label}: ${e.message.split("\n").slice(0, 4).join(" ")}`);
    }
  }
})();

/* ───────────── 2. Старый формат → тот же мотор бит в бит ───────────── */

const physicsOut = (o) => JSON.stringify({ ...o, stepSimDt: 0, simTimeSec: 0 });

/** Сценарий фикстуры (как при записи кодом до Э1.5): прогрев, кик, газ 0.25 → 1 → сброс. */
async function runFixtureScenario(core) {
  const samples = [];
  const step = (n, inputs) => core.stepFrames([inputs ? { dt: n * T, inputs } : { dt: n * T }]);
  const block = async (count, sample) => {
    for (let i = 0; i < count; i += 1) {
      const o = await step(4);
      if (sample && i % 12 === 0) samples.push(physicsOut(o));
    }
  };
  await block(30, false);
  await core.warmUp();
  for (let k = 0; k < 6; k += 1) {
    const rpm = (await core.readOutputs()).rpm;
    await step(4, rpm < 900 ? { actions: [{ type: "quickKick", cadence: 0 }] } : null);
    await block(53, false);
  }
  await step(4, { controls: { throttleHold: true, throttleTarget: 0.25 } });
  await block(180, true);
  await step(4, { controls: { throttleHold: true, throttleTarget: 1 } });
  await block(240, true);
  await step(4, { controls: { throttleHold: false, throttleTarget: null } });
  await block(120, true);
  return samples;
}

async function fixtureRun(settings) {
  const core = await workerCore();
  await core.init(null, settings.tune, null, { seed: fx.seed, ambient: settings.ambient, rider: settings.rider, sim: settings.sim });
  const samples = await runFixtureScenario(core);
  await core.close();
  return { n: samples.length, sha: createHash("sha256").update(samples.join("\n")).digest("hex"), last: JSON.parse(samples[samples.length - 1]) };
}

/* ───────────── 3. configure в записи → повтор бит в бит ───────────── */

const WARM = 120;
const END = 3600;
const JET_TICK = 2405; // не на границе кадра (кадр — 4 тика): configure между кадрами
const AIR_TICK = 3001;

async function recordWithConfigure() {
  const core = await workerCore();
  await core.init(null, null, null, { seed: 3 });
  const samples = new Map();
  let tick = 0;
  const settings = await core.readSettings();
  const ev = new Map([[168, { actions: [{ type: "quickKick", cadence: 0 }] }], [600, { controls: { throttleHold: true, throttleTarget: 0.4 } }], [1800, { controls: { throttleHold: true, throttleTarget: 1 } }]]);
  while (tick < END) {
    if (tick === WARM) {
      await core.warmUp();
      await core.startInputRecording();
    }
    // Ядро: кадр по 4 тика, но configure — посреди «кадра» экрана (между step).
    // После такого кадра — короткий кадр до кратного 4, чтобы снимки (каждые 24 тика) шли дальше.
    let n = tick % 4 ? 4 - (tick % 4) : 4;
    for (const t of [JET_TICK, AIR_TICK]) if (tick < t && tick + n > t) n = t - tick;
    if (tick === JET_TICK) await core.configure({ tune: { ...settings.tune, carb: { ...settings.tune.carb, mainJet: 196 } } });
    if (tick === AIR_TICK) await core.configure({ ambient: { ...settings.ambient, tempC: 35 } });
    const e = ev.get(tick);
    const o = await core.stepFrames([e ? { dt: n * T, inputs: e } : { dt: n * T }]);
    tick += n;
    if (o.tick !== tick) throw new Error(`тик ${o.tick} ≠ ${tick}`);
    if (tick > WARM) samples.set(tick, physicsOut(o)); // после каждого кадра записи
  }
  const rec = await core.stopInputRecording();
  const after = await core.readSettings();
  await core.close();
  return { samples, rec, after };
}

async function replay(rec, per, { dropConfigure = false } = {}) {
  const core = await workerCore();
  await core.init(null, null, null, { seed: 3 });
  await core.stepFrames(Array.from({ length: WARM }, () => ({ dt: T })));
  await core.warmUp();
  const r = dropConfigure ? { ...rec, entries: rec.entries.map((e, i) => (i === 0 ? e : { ...e, configure: undefined })) } : rec;
  const outs = await core.stepFramesCollect(replayFrames(JSON.parse(JSON.stringify(r)), T, per));
  await core.close();
  return new Map(outs.map((o) => [o.tick, physicsOut(o)]));
}

/** Первый общий тик, где выход разный (кадры повтора кончаются не на тех же тиках, что при записи). */
function firstDiff(a, b) {
  for (const [t, x] of a) if (b.has(t) && b.get(t) !== x) return t;
  return null;
}
const commonAfter = (a, b, tick) => [...a.keys()].filter((t) => t > tick && b.has(t)).length;

/* ───────────── 4. index.html = значения по умолчанию ───────────── */

function checkHtml() {
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  for (const f of LEGACY_FIELDS) {
    const m = html.match(new RegExp(`<input[^>]*\\bid="${f.id}"[^>]*>`));
    if (!m) throw new Error(`в index.html нет поля ${f.id}`);
    const tag = m[0];
    const attr = (a) => {
      const x = tag.match(new RegExp(`\\b${a}="([^"]*)"`));
      return x ? x[1] : null;
    };
    const type = attr("type");
    if (type !== f.kind) throw new Error(`${f.id}: type=${type}, в таблице ${f.kind}`);
    if (f.kind === "checkbox") {
      if (/\bchecked\b/.test(tag) !== f.value) throw new Error(`${f.id}: checked в разметке ≠ ${f.value}`);
    } else {
      const got = [Number(attr("min")), Number(attr("max")), attr("step") === null ? 1 : Number(attr("step")), Number(attr("value"))];
      const want = [f.min, f.max, f.step, f.value];
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${f.id}: разметка min/max/step/value ${got} ≠ таблица ${want}`);
    }
  }
}
check("index.html: поля, пределы, шаг и значения по умолчанию = таблица полей", checkHtml);

/* ───────────── 5. Слои ───────────── */

check("engine-core/tune и env.ts: без app/ и без DOM", () => {
  const dir = path.join(ROOT, "js/engine-core/tune");
  const files = [...readdirSync(dir).map((f) => path.join(dir, f)), path.join(ROOT, "js/engine-core/env.ts")];
  for (const file of files) {
    const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    if (/from\s+"[^"]*\/app\//.test(src)) throw new Error(`${path.relative(ROOT, file)} импортирует из app/`);
    if (/\b(document|window)\s*\./.test(src)) throw new Error(`${path.relative(ROOT, file)} обращается к DOM`);
  }
});

/* ───────────── прогоны ───────────── */

await codeChecks;
const [fixtureRes, rec] = await Promise.all([fixtureRun(fromStorage), recordWithConfigure()]);
if (fixtureRes.sha !== fx.sha256 || fixtureRes.n !== fx.sampleCount) {
  const L = fixtureRes.last;
  errors.push(`фикстура: выход ядра разошёлся со снятым до Э1.5 (${fixtureRes.n} снимков, sha ${fixtureRes.sha.slice(0, 12)} ≠ ${fx.sha256.slice(0, 12)}; в конце об/мин ${L.rpm} ≠ ${fx.last.rpm})`);
} else passed += 1;

const cfgEntries = rec.rec.entries.filter((e, i) => i > 0 && e.configure);
if (cfgEntries.map((e) => e.tick).join() !== `${JET_TICK},${AIR_TICK}`) errors.push(`configure в записи: тики ${cfgEntries.map((e) => e.tick)} ≠ ${JET_TICK},${AIR_TICK}`);
else passed += 1;
if (rec.after.tune.carb.mainJet !== 196 || rec.after.ambient.tempC !== 35) errors.push("configure не применился");
else passed += 1;

const [rep1, rep3, repNoCfg] = await Promise.all([replay(rec.rec, 1), replay(rec.rec, 3), replay(rec.rec, 1, { dropConfigure: true })]);
for (const [label, rep] of [["по 1 тику", rep1], ["по 3 тика", rep3]]) {
  const t = firstDiff(rec.samples, rep);
  const n = commonAfter(rec.samples, rep, AIR_TICK);
  if (t !== null) errors.push(`повтор записи с configure ${label}: расхождение на тике ${t}`);
  else if (n < 50) errors.push(`повтор записи с configure ${label}: мало общих тиков после ${AIR_TICK} (${n})`);
  else passed += 1;
}
const tNo = firstDiff(rec.samples, repNoCfg);
if (tNo === null || tNo <= JET_TICK || tNo > JET_TICK + 24) errors.push(`повтор без записей configure должен разойтись сразу после тика ${JET_TICK}, а расхождение: ${tNo}`);
else passed += 1;

const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (errors.length) {
  console.log(`ОШИБКА настройки мотора (EngineTune), ${errors.length} из ${errors.length + passed}:`);
  for (const e of errors) console.log("   " + e);
  process.exit(1);
}
console.log(`OK  настройки мотора (${secs} с): ${passed} проверок — миграции localStorage (_rev 2…5, карта), конфигов v1 (список, JSON, TSC1.), разметка = таблица полей; фикстура до Э1.5 → тот же мотор бит в бит (${fixtureRes.n} снимков, sha ${fixtureRes.sha.slice(0, 12)}); configure в записи на тиках ${JET_TICK}/${AIR_TICK} → повтор по 1 и 3 тика бит в бит (${rec.samples.size} снимков), без них — расхождение с тика ${tNo}`);
process.exit(0);
