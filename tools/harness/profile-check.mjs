// Э1.6–Э1.7: экземпляры деталей со своим износом, склад, профиль игрока, сохранения и миграции.
//  1. Узлы износа: у каждого — свои детали (bigEnd — у шатуна, main/seals — два места, gasket/clutch —
//     у мотора); список узлов игры = WEAR_PARTS из wear.js; правила объединения парных узлов.
//  2. Склад: снять изношенный цилиндр → поставить новый → вернуть старый — износ тот же (и поршень с
//     прогаром и кольцом, шатун с усталостью, подшипник из пары); ремонт — у экземпляров.
//  3. Детерминизм: один ход игры → один и тот же JSON профиля при разных Date.now/Math.random;
//     в js/game/ нет часов, случайности и DOM.
//  4. Миграции: старые ключи → профиль версии 1 (старые ключи не меняются); повреждённый/новее программы.
//  5. Старое сохранение → профиль → тот же мотор бит в бит (два потока ядра: старый путь и профиль);
//     сохранение → загрузка профиля после прогона — тот же износ бит в бит.
//  6. Штатный новый мотор из профиля = мотор без сохранений, бит в бит.
//  7. Замена на живом моторе (ядро в этом процессе, связка ui/profile/profile-store.ts): износ
//     уходит с экземпляром и возвращается с ним; старые ключи не пишутся.
//   node tools/harness/profile-check.mjs
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { deepStrictEqual } from "node:assert";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workerCore, openCore } from "./core-driver.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const url = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const fx = JSON.parse(readFileSync(path.join(ROOT, "tools/harness/fixtures/profile-legacy.json"), "utf8"));
const t0 = Date.now();
const errors = [];
let passed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (e) {
    errors.push(`${name}: ${e.message.split("\n").slice(0, 8).join(" ")}`);
  }
}
const eq = (a, b) => deepStrictEqual(a, b);
const ok = (v, m = "ложь") => {
  if (!v) throw new Error(m);
};
const clone = (o) => JSON.parse(JSON.stringify(o));

const { WEAR_NODE_IDS, UNIT_WEAR_NODES, PAIRED_WEAR_RULE, wearNodeOwnerSlots, combinePairedNode, composeWearSnapshot, absorbWearSnapshot, swapPart, repairWearNodes, engineSelectionOf } = await import(url("js/game/inventory.ts"));
const { createStockProfile, getEngine, findInstance, storedInstances, whereInstalled, SAVE_VERSION } = await import(url("js/game/profile.ts"));
const { profileFromLegacyStorage, migrateProfile, LEGACY_KEYS } = await import(url("js/game/save/migrations.ts"));
const { loadProfile, saveProfile, serializeProfile, PROFILE_STORAGE_KEY, PROFILE_BROKEN_BACKUP_KEY } = await import(url("js/game/save/store.ts"));
const { migrateEngineSettings } = await import(url("js/engine-core/tune/engine-tune.ts"));
const { engineSettingsFromLegacyStorage } = await import(url("js/engine-core/tune/legacy.ts"));
const { selectionFromLegacyStorage } = await import(url("js/engine-core/parts/build-2t.ts"));
const { normalizeWearSnapshot } = await import(url("js/engine-core/wear-snapshot.ts"));
const { SLOT_IDS, PARTS_2T, SLOT_KIND } = await import(url("js/engine-core/parts/catalog-2t.ts"));

/** Хранилище в памяти; пишет журнал записей (проверка «старые ключи не пишутся»). */
function memStorage(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const writes = [];
  return {
    map: m,
    writes,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      writes.push(k);
      m.set(k, String(v));
    },
    removeItem: (k) => {
      writes.push(k);
      m.delete(k);
    },
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    clear: () => m.clear()
  };
}
const legacy = () => memStorage(fx.legacyStorage);
const stripAt = (w) => ({ ...w, log: w.log.map(({ text, h }) => ({ text, h })) });
/** Снимок, как его загрузил бы старый код из engine-wear.v1 (разбор — общий с wear.js). */
const WEAR_PARTS_IDS = [...readFileSync(path.join(ROOT, "js/engine-core/two-stroke/wear.js"), "utf8").matchAll(/^\s*\{ id: "(\w+)", name:/gm)].map((m) => m[1]);
const fxWear = (() => {
  const w = normalizeWearSnapshot(fx.legacyStorage["twostroke.engine-wear.v1"], WEAR_PARTS_IDS);
  return { ...w, log: w.log || [] };
})();

/* ───────────── 1. Узлы износа ───────────── */

await check("узлы игры = узлы wear.js (WEAR_PARTS)", () => eq([...WEAR_NODE_IDS].sort(), [...WEAR_PARTS_IDS].sort()));
await check("узел — у одного вида деталей; у всех деталей вида одни и те же узлы", () => {
  for (const id of WEAR_NODE_IDS) {
    const kinds = new Set(PARTS_2T.filter((p) => p.wearIds.includes(id)).map((p) => p.kind));
    ok(kinds.size <= 1, `${id}: виды ${[...kinds].join(", ")}`);
  }
  const byKind = {};
  for (const p of PARTS_2T) {
    const k = JSON.stringify([...p.wearIds].sort());
    ok(byKind[p.kind] === undefined || byKind[p.kind] === k, `${p.id}: узлы не как у вида ${p.kind}`);
    byKind[p.kind] = k;
  }
});
await check("владельцы: bigEnd — шатун; main/seals — L и R; gasket/clutch — мотор", () => {
  eq(wearNodeOwnerSlots("bigEnd"), ["rod"]);
  eq(wearNodeOwnerSlots("smallEnd"), ["rod"]);
  eq(wearNodeOwnerSlots("ring"), ["piston"]);
  eq([...wearNodeOwnerSlots("main")].sort(), ["bearingL", "bearingR"]);
  eq([...wearNodeOwnerSlots("seals")].sort(), ["sealL", "sealR"]);
  for (const id of UNIT_WEAR_NODES) eq(wearNodeOwnerSlots(id), []);
  eq(Object.keys(PAIRED_WEAR_RULE).sort(), WEAR_NODE_IDS.filter((id) => wearNodeOwnerSlots(id).length > 1).sort());
});
await check("парные узлы: числа max/среднее, broken и lock — ИЛИ, причина — первой сломанной", () => {
  const a = { wear: 0.2, damage: 0.5, scuff: 0, broken: false, lock: false, cause: "" };
  const b = { wear: 0.6, damage: 0.1, scuff: 0.3, broken: true, lock: true, cause: "рассыпался" };
  eq(combinePairedNode("main", [a, b]), { wear: 0.6, damage: 0.5, scuff: 0.3, broken: true, lock: true, cause: "рассыпался" });
  const s = combinePairedNode("seals", [a, b]);
  eq([s.wear, s.damage, s.scuff, s.broken, s.lock], [(0.2 + 0.6) / 2, (0.5 + 0.1) / 2, 0.15, true, true]);
  eq(combinePairedNode("main", [a, a]), a);
  const x = { wear: 0.1 + 0.2, damage: 1 / 3, scuff: 0.07, broken: false, lock: false, cause: "" };
  eq(combinePairedNode("seals", [x, x]), x); // одинаковые — бит в бит
});

/* ───────────── 2. Склад ───────────── */

function wornProfile() {
  const p = profileFromLegacyStorage(legacy());
  return p;
}
await check("цилиндр: снять изношенный → новый → вернуть старый — износ тот же", () => {
  const p = wornProfile();
  const before = composeWearSnapshot(p);
  const oldUid = getEngine(p).slots.cylinder;
  const oldWear = clone(findInstance(p, oldUid).wear);
  const r1 = swapPart(p, "cylinder", { newDefId: "cyl-nikasil" });
  ok(r1.ok, r1.error);
  eq(r1.nodes.cylinder, { wear: 0, damage: 0, scuff: 0, broken: false, lock: false, cause: "" });
  ok(!whereInstalled(p, oldUid), "старый цилиндр всё ещё на моторе");
  ok(storedInstances(p).some((i) => i.uid === oldUid), "старого цилиндра нет на складе");
  eq(findInstance(p, oldUid).wear, oldWear);
  eq(composeWearSnapshot(p).parts.cylinder, r1.nodes.cylinder);
  const r2 = swapPart(p, "cylinder", { uid: oldUid });
  ok(r2.ok, r2.error);
  eq(r2.nodes.cylinder, before.parts.cylinder);
  eq(composeWearSnapshot(p), before);
  eq(engineSelectionOf(p).cylinder, "cyl-iron");
  ok(storedInstances(p).some((i) => i.uid === r1.installed.uid), "новый цилиндр не ушёл на склад");
});
await check("поршень (прогар, кольцо), шатун (усталость, bigEnd) — уходят и возвращаются с деталью", () => {
  const p = wornProfile();
  const before = composeWearSnapshot(p);
  const pis = getEngine(p).slots.piston;
  const rod = getEngine(p).slots.rod;
  const r = swapPart(p, "piston", { newDefId: "piston-cast" });
  eq(r.holed, 0);
  eq([r.nodes.piston.wear, r.nodes.ring.broken], [0, false]);
  const rr = swapPart(p, "rod", { newDefId: "rod-stock" });
  eq([rr.rodWear, rr.nodes.bigEnd.wear, rr.nodes.smallEnd.wear], [0, 0, 0]);
  const rc = swapPart(p, "crank", { newDefId: "crank-stock" });
  eq(rc.nodes, {}); // коленвал не уносит подшипник нижней головки (он в ремкомплекте шатуна)
  ok(swapPart(p, "piston", { uid: pis }).holed === before.holed);
  ok(swapPart(p, "rod", { uid: rod }).rodWear === before.rodWear);
  const after = composeWearSnapshot(p);
  eq({ ...after, parts: { ...after.parts } }, before);
});
await check("пара подшипников: новый слева при изношенном справа — узел по худшему (max)", () => {
  const p = wornProfile();
  const w = composeWearSnapshot(p).parts.main;
  const left = getEngine(p).slots.bearingL;
  const r = swapPart(p, "bearingL", { newDefId: "main-6205-c3" });
  eq(r.nodes.main, w); // max(новый, изношенный) = изношенный
  const s = swapPart(p, "sealL", { newDefId: "seal-25-40" });
  const sw = composeWearSnapshot(wornProfile()).parts.seals;
  eq(s.nodes.seals.wear, (0 + sw.wear) / 2);
  ok(swapPart(p, "bearingL", { uid: left }).ok);
  eq(composeWearSnapshot(p).parts.main, w);
});
await check("пара: износ на ходу раскладывается по обоим, поломка — у худшего", () => {
  const p = wornProfile();
  swapPart(p, "bearingL", { newDefId: "main-6205-c3" });
  const snap = composeWearSnapshot(p);
  const base = snap.parts.main.wear;
  snap.parts.main = { ...snap.parts.main, wear: base + 0.05, broken: true, lock: true, cause: "разрушен" };
  absorbWearSnapshot(p, snap);
  const L = findInstance(p, getEngine(p).slots.bearingL).wear.main;
  const R = findInstance(p, getEngine(p).slots.bearingR).wear.main;
  ok(Math.abs(L.wear - 0.05) < 1e-12 && Math.abs(R.wear - (base + 0.05)) < 1e-12, `${L.wear} ${R.wear}`);
  eq([L.broken, R.broken, R.lock, R.cause], [false, true, true, "разрушен"]);
  eq(composeWearSnapshot(p).parts.main, snap.parts.main); // физика видит ровно то, что посчитала
});
await check("нельзя: деталь не того вида; экземпляр, который уже стоит", () => {
  const p = createStockProfile();
  ok(!swapPart(p, "cylinder", { newDefId: "piston-cast" }).ok);
  ok(!swapPart(p, "cylinder", { uid: getEngine(p).slots.piston }).ok);
  ok(!swapPart(p, "cylinder", { uid: "p999" }).ok);
});
await check("ремонт (вкладка «Ремонт»): узел нового состояния у того же экземпляра, запись в истории", () => {
  const p = wornProfile();
  const uid = getEngine(p).slots.piston;
  repairWearNodes(p, ["piston", "main", "gasket"]);
  const inst = findInstance(p, uid);
  eq([inst.wear.piston.wear, inst.wear.piston.holed, inst.wear.ring.broken], [0, 0, true]);
  ok(inst.history.at(-1).startsWith("ремонт"), inst.history.at(-1));
  const s = composeWearSnapshot(p);
  eq([s.parts.main.wear, s.parts.gasket.wear, s.holed], [0, 0, 0]);
});

/* ───────────── 3. Детерминизм ───────────── */

function playScript() {
  const st = legacy();
  const { profile: p } = loadProfile(st);
  swapPart(p, "cylinder", { newDefId: "cyl-nikasil" });
  swapPart(p, "plug", { newDefId: "plug-9" });
  const snap = composeWearSnapshot(p);
  snap.hours += 1.25;
  snap.parts.cylinder = { ...snap.parts.cylinder, wear: 0.01 };
  snap.log.push({ text: "Сломано: свеча", h: snap.hours, at: Date.now() });
  absorbWearSnapshot(p, snap);
  repairWearNodes(p, ["plug"]);
  swapPart(p, "cylinder", { uid: storedInstances(p).find((i) => i.defId === "cyl-iron").uid });
  saveProfile(st, p);
  return st.getItem(PROFILE_STORAGE_KEY);
}
await check("один ход игры → один и тот же JSON при разных часах и случайности", () => {
  const realNow = Date.now;
  const realRandom = Math.random;
  try {
    Date.now = () => 1111111111111;
    const a = playScript();
    Date.now = () => 4102444800000;
    Math.random = () => 0.987654321;
    const b = playScript();
    eq(b, a);
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
  }
});
await check("uid экземпляров — счётчик профиля: p1…p15 у штатного мотора", () => {
  const p = createStockProfile();
  eq(p.inventory.map((i) => i.uid), SLOT_IDS.map((_, i) => `p${i + 1}`));
  eq(p.nextUid, 16);
});
await check("js/game/: без часов, случайности, DOM и хранилища браузера", () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(ROOT, "js/game"))) {
    const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const bad = code.match(/\b(Date\.now|new Date|Math\.random|performance\.now|document|window|localStorage|sessionStorage)\b/);
    ok(!bad, `${path.relative(ROOT, f)}: ${bad && bad[0]}`);
    const imp = [...code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    ok(!imp.some((i) => /\/(ui|app)\//.test(i)), `${path.relative(ROOT, f)}: импорт из ui/ или app/: ${imp.join(", ")}`);
  }
});

/* ───────────── 4. Миграции ───────────── */

await check("старые ключи → профиль версии 1: детали, износ, настройки, обучение, конфиги", () => {
  const st = legacy();
  const before = new Map(st.map);
  const { profile: p, source } = loadProfile(st);
  eq(source, "legacy");
  eq(p.saveVersion, SAVE_VERSION);
  eq(engineSelectionOf(p), selectionFromLegacyStorage(fx.legacyStorage["twostroke.engine-build.v1"], null));
  const want = engineSettingsFromLegacyStorage(fx.legacyStorage["twostroke.user-settings.v2"], fx.legacyStorage["twostroke.ignition-map.v2"]);
  eq(getEngine(p).tune, want.tune);
  eq(p.rider, want.rider);
  eq(stripAt(composeWearSnapshot(p)), stripAt(fxWear));
  eq(p.questState.tutorial, fx.legacyStorage["twostroke.tutorial.v1"]);
  eq(p.configs, fx.legacyStorage["twostroke.configs.v1"]);
  eq(getEngine(p).log, [{ text: "Сломано: поршневое кольцо", h: 30.5 }]);
  ok(!("ambient" in p) && !("sim" in p), "условия/симуляция попали в профиль");
  eq(st.writes, [PROFILE_STORAGE_KEY]); // старые ключи не тронуты
  for (const [k, v] of before) eq(st.map.get(k), v);
  ok(p.inventory.every((i) => i.history.length === 1 && i.damage.length === 0 && i.machining.ops.length === 0));
  ok(Math.abs(findInstance(p, getEngine(p).slots.cylinder).hours - fxWear.hours) === 0);
});
await check("engine-settings.v1 (Э1.5) важнее старых user-settings.v2", () => {
  const s = engineSettingsFromLegacyStorage(null, null);
  s.tune.carb.mainJet = 205;
  s.rider.massKg = 91;
  const p = profileFromLegacyStorage(memStorage({ ...fx.legacyStorage, "twostroke.engine-settings.v1": s }));
  eq([getEngine(p).tune.carb.mainJet, p.rider.massKg], [205, 91]);
  eq(getEngine(p).tune, migrateEngineSettings(s).tune);
});
await check("без сохранений — штатный новый мотор; галочка чугунной гильзы (до каталога)", () => {
  const n = loadProfile(memStorage());
  eq(n.source, "new");
  eq(serializeProfile(n.profile), serializeProfile(createStockProfile()));
  const p = profileFromLegacyStorage(memStorage({ "twostroke.user-settings.v2": { ironLiner: true } }));
  eq([engineSelectionOf(p).cylinder, engineSelectionOf(p).piston], ["cyl-iron", "piston-strut"]);
});
await check("сохранённый профиль читается как есть; повреждённый — в резерв, собирается заново", () => {
  const st = legacy();
  const a = loadProfile(st).profile;
  swapPart(a, "plug", { newDefId: "plug-10" });
  saveProfile(st, a);
  const b = loadProfile(st);
  eq(b.source, "saved");
  eq(serializeProfile(b.profile), serializeProfile(a));
  st.setItem(PROFILE_STORAGE_KEY, "{сломано");
  const c = loadProfile(st);
  ok(c.error && c.source === "legacy", JSON.stringify(c.error));
  eq(st.getItem(PROFILE_BROKEN_BACKUP_KEY), "{сломано");
});
await check("версия новее программы, без версии, битые ссылки — ошибка", () => {
  const p = createStockProfile();
  const bad = (f, re) => {
    const r = clone(p);
    f(r);
    try {
      migrateProfile(r);
    } catch (e) {
      ok(re.test(e.message), e.message);
      return;
    }
    throw new Error("ожидалась ошибка");
  };
  bad((r) => (r.saveVersion = SAVE_VERSION + 1), /новее/);
  bad((r) => delete r.saveVersion, /версия/);
  bad((r) => (r.engines[0].slots.piston = "p404"), /нет экземпляра/);
  bad((r) => (r.engines[0].slots.piston = r.engines[0].slots.cylinder), /в двух местах|не того вида/);
  bad((r) => (r.inventory[0].defId = "нет-такой"), /каталога/);
  eq(migrateProfile(clone(p)), p);
});
await check("старые ключи: какие переносятся", () => eq(Object.values(LEGACY_KEYS).sort(), ["twostroke.configs.v1", "twostroke.engine-build.v1", "twostroke.engine-settings.v1", "twostroke.engine-wear.v1", "twostroke.ignition-map.v2", "twostroke.tutorial.v1", "twostroke.user-settings.v2"]));

/* ───────────── 5–6. Тот же мотор бит в бит (ядро в потоках) ───────────── */

async function collect(core, frames) {
  const out = [];
  for (let i = 0; i < frames.length; i += 60) out.push(await core.stepFrames(frames.slice(i, i + 60)));
  return out;
}
function scriptFrames(seconds = 6) {
  const T = 1 / 60;
  const frames = [{ dt: T, inputs: { actions: [{ type: "quickKick", cadence: 1 }] } }];
  for (let k = 0; k < seconds * 60; k += 1) {
    const inputs = k === 90 ? { controls: { throttleHold: true, throttleTarget: 0.7 } } : k === 260 ? { controls: { throttleHold: false } } : k % 30 === 0 ? { actions: [{ type: "quickKick", cadence: 1 }] } : null;
    frames.push(inputs ? { dt: T, inputs } : { dt: T });
  }
  return frames;
}

await check("старое сохранение → профиль → тот же мотор с тем же износом бит в бит", async () => {
  const settings = engineSettingsFromLegacyStorage(fx.legacyStorage["twostroke.user-settings.v2"], fx.legacyStorage["twostroke.ignition-map.v2"]);
  settings.sim.wearAccel = 30; // ×1000: износ идёт заметно
  const opts = { seed: fx.seed, ambient: settings.ambient, sim: settings.sim };
  const oldSel = selectionFromLegacyStorage(fx.legacyStorage["twostroke.engine-build.v1"], fx.legacyStorage["twostroke.user-settings.v2"]);
  const st = legacy();
  const p = loadProfile(st).profile;
  const A = await workerCore();
  const B = await workerCore();
  try {
    // старый путь: модули ядра грузят engine-build.v1 и engine-wear.v1 (как в браузере до профиля)
    await A.init({ selection: oldSel }, settings.tune, fx.legacyStorage["twostroke.engine-wear.v1"], { ...opts, rider: settings.rider });
    // профиль: детали и износ — из экземпляров, мотор и водитель — из профиля
    await B.init({ selection: engineSelectionOf(p) }, getEngine(p).tune, composeWearSnapshot(p), { ...opts, rider: p.rider });
    eq(stripAt(await B.readWear()), stripAt(await A.readWear()));
    eq(await B.readSettings(), await A.readSettings());
    const fr = scriptFrames();
    const a = await collect(A, fr);
    const b = await collect(B, fr);
    eq(b, a);
    const wa = await A.readWear();
    const wb = await B.readWear();
    eq(stripAt(wb), stripAt(wa));
    ok(wa.hours > fxWear.hours, "износ не шёл");
    // сохранение → загрузка профиля → снимок для ядра бит в бит
    absorbWearSnapshot(p, wb);
    saveProfile(st, p);
    const p2 = loadProfile(st).profile;
    eq(stripAt(composeWearSnapshot(p2)), stripAt(wb));
    const C = await workerCore();
    try {
      await C.init({ selection: engineSelectionOf(p2) }, getEngine(p2).tune, composeWearSnapshot(p2), { ...opts, rider: p2.rider });
      eq(stripAt(await C.readWear()), stripAt(wb));
    } finally {
      await C.close();
    }
  } finally {
    await A.close();
    await B.close();
  }
});
await check("штатный новый мотор из профиля = мотор без сохранений, бит в бит", async () => {
  const p = createStockProfile();
  const A = await workerCore();
  const B = await workerCore();
  try {
    await A.init(null, null, null, { seed: 7 });
    await B.init({ selection: engineSelectionOf(p) }, getEngine(p).tune, composeWearSnapshot(p), { seed: 7, rider: p.rider });
    eq(await B.readWear(), await A.readWear());
    const fr = scriptFrames(4);
    eq(await collect(B, fr), await collect(A, fr));
    eq(await B.readWear(), await A.readWear());
  } finally {
    await A.close();
    await B.close();
  }
});

/* ───────────── 7. Живой мотор (связка интерфейса) ───────────── */

await check("живой мотор: снять изношенный цилиндр, поставить новый, вернуть старый — износ тот же", async () => {
  // localStorage для связки — до её загрузки (в Node его нет): профиль из старого сохранения
  const ls = legacy();
  globalThis.localStorage = ls;
  const drv = await openCore({ mode: "direct" });
  const store = await import(url("js/ui/profile/profile-store.ts"));
  const wearMod = await import(url("js/engine-core/two-stroke/wear.js"));
  const build = await import(url("js/engine-core/parts/engine-build.ts"));
  const { selection, wear } = store.attachLiveEngine();
  await drv.core.init({ selection }, null, wear);
  const w0 = await drv.core.readWear();
  eq(stripAt(w0), stripAt(fxWear));
  const p = store.getProfile();
  const oldCyl = getEngine(p).slots.cylinder;
  let r = store.swapSlotPart("cylinder", { newDefId: "cyl-nikasil" });
  ok(r.ok, r.error);
  eq(build.engineSelection.cylinder, "cyl-nikasil");
  eq((await drv.core.readWear()).parts.cylinder, { wear: 0, damage: 0, scuff: 0, broken: false, lock: false, cause: "" });
  r = store.swapSlotPart("cylinder", { uid: oldCyl });
  ok(r.ok, r.error);
  eq(build.engineSelection.cylinder, "cyl-iron");
  const w1 = await drv.core.readWear();
  eq(w1.parts, w0.parts);
  eq([w1.holed, w1.rodWear, w1.hours], [w0.holed, w0.rodWear, w0.hours]);
  // поршень с прогаром и сломанным кольцом — туда и обратно
  const oldPis = getEngine(p).slots.piston;
  ok(store.swapSlotPart("piston", { newDefId: "piston-cast" }).ok);
  eq([(await drv.core.readWear()).holed, (await drv.core.readWear()).parts.ring.broken], [0, false]);
  ok(store.swapSlotPart("piston", { uid: oldPis }).ok);
  const w2 = await drv.core.readWear();
  eq([w2.parts, w2.holed], [w0.parts, w0.holed]);
  // ремонт во вкладке «Ремонт» — у экземпляра
  ok(wearMod.repairWearPart("cylinder"));
  eq(findInstance(store.getProfile(), oldCyl).wear.cylinder.wear, 0);
  const ref = { ...build.engineSelection };
  // профиль записан, старые ключи не писались
  const oldKeys = Object.keys(fx.legacyStorage);
  ok(!ls.writes.some((k) => oldKeys.includes(k) || k === "twostroke.engine-build.v1" || k === "twostroke.engine-wear.v1"), ls.writes.join(","));
  ok(ls.writes.includes(PROFILE_STORAGE_KEY), "профиль не записан");
  const saved = migrateProfile(JSON.parse(ls.getItem(PROFILE_STORAGE_KEY)));
  eq(getEngine(saved).slots.cylinder, oldCyl);
  eq(ref, build.engineSelection);
  await drv.close();
});

const sec = ((Date.now() - t0) / 1000).toFixed(1);
if (errors.length) {
  console.log(`FAIL профиль и экземпляры деталей (${sec} с): ${errors.length} из ${passed + errors.length}`);
  for (const e of errors) console.log("   ", e);
  process.exit(1);
}
console.log(`OK  профиль и экземпляры деталей (${sec} с): ${passed} проверок — узлы износа по деталям, склад (снять → новый → вернуть старый: износ тот же, и на живом моторе), детерминизм JSON, миграции старых ключей (ключи не тронуты), старое сохранение → профиль → тот же мотор бит в бит (два потока), сохранение/загрузка после прогона бит в бит, штатный мотор бит в бит`);
process.exit(0);
