// Тест слоёв (ТЗ Э1.8, правило 3.1): «Симуляция» (js/engine-core/) и «Игра» (js/game/) не знают об
// интерфейсе и браузере.
//   1. Статический — граф импортов и запрещённые обращения в исходниках:
//      • engine-core импортирует только engine-core; game — только game и engine-core
//        (ни app/, ни ui/, ни fourstroke/, ни пакетов); замыкание two-stroke.js — внутри engine-core;
//      • в коде (без комментариев и строк) нет document, window, localStorage, sessionStorage,
//        Date.now, new Date, Math.random, performance.now, requestAnimationFrame — кроме мест из
//        ALLOWED (каждое — с причиной; лишнее исключение — тоже ошибка).
//   2. Динамический — в отдельном процессе Node без jsdom: глобальных document/window нет; на них,
//      на хранилища и на часы/случайность поставлены ловушки, которые запоминают, из какого файла
//      engine-core/game к ним обратились. Ядро 2Т: загрузка → init → кик и газ ≈3 с → чтения;
//      профиль: штатный → сохранение → загрузка. Нарушений должно быть ноль.
//   3. Самопроверка: обе проверки на подложенном нарушении обязаны его найти.
//   node tools/harness/layers-check.mjs
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (f) => path.relative(ROOT, f).split(path.sep).join("/");

/** Разрешённые обращения: файл → слово → [сколько раз, причина]. */
const ALLOWED = {
  "js/engine-core/env.ts": {
    localStorage: [2, "адаптер хранилища coreStorage: localStorage в браузере, память без него (headless-env, Worker, сервер)"],
    "performance.now": [1, "coreClock.uiMs() — часы только для картинки: вспышка свечи на верстаке (engine.benchSpark) и окно AFR индикатора; физика их не читает"]
  },
  "js/engine-core/geometry/geometry-shared-config.js": {
    "new Date": [2, "метка exportedAt в сохранении редактора геометрии (кнопка «Сохранить»); физика и загрузка её не читают; уйдёт вместе со старой геометрией в условных единицах (Э2)"]
  }
};
/** Динамика: какому файлу какие обращения разрешены (те же причины). */
const ALLOWED_RUNTIME = {
  "js/engine-core/env.ts": ["localStorage", "performance.now"],
  "js/engine-core/geometry/geometry-shared-config.js": ["new Date"]
};

const FORBIDDEN = [
  ["document", /\bdocument\b/g],
  ["window", /\bwindow\b/g],
  ["localStorage", /\blocalStorage\b/g],
  ["sessionStorage", /\bsessionStorage\b/g],
  ["Date.now", /\bDate\s*\.\s*now\b/g],
  ["new Date", /\bnew\s+Date\b/g],
  ["Math.random", /\bMath\s*\.\s*random\b/g],
  ["performance.now", /\bperformance\s*\.\s*now\b/g],
  ["requestAnimationFrame", /\brequestAnimationFrame\b/g]
];

/* ───────────── 1. Статическая проверка ───────────── */

/**
 * Исходник без комментариев; строки — отдельно (пути импортов) и пустыми в коде (чтобы слово
 * «window» в тексте сообщения не считалось обращением). Шаблонные строки: ${…} остаётся кодом.
 */
function splitSource(src) {
  let code = "";
  let i = 0;
  const n = src.length;
  const tplDepth = []; // глубина фигурных скобок на каждом открытом ${ … }
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      code += src.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      code += c + src.slice(i + 1, j).replace(/[^\n]/g, "\u0001") + c;
      i = j + 1;
      continue;
    }
    if (c === "`" || (c === "}" && tplDepth.length && tplDepth[tplDepth.length - 1] === 0)) {
      if (c === "}") tplDepth.pop();
      let j = i + 1;
      while (j < n && src[j] !== "`" && !(src[j] === "$" && src[j + 1] === "{")) j += src[j] === "\\" ? 2 : 1;
      code += c + src.slice(i + 1, j).replace(/[^\n]/g, "\u0001");
      if (src[j] === "$") {
        tplDepth.push(0);
        code += "${";
        i = j + 2;
      } else {
        code += "`";
        i = j + 1;
      }
      continue;
    }
    if (tplDepth.length) {
      if (c === "{") tplDepth[tplDepth.length - 1] += 1;
      if (c === "}") tplDepth[tplDepth.length - 1] -= 1;
    }
    code += c;
    i += 1;
  }
  return code;
}

/** Пути импортов: import/export … from, import "…", import(…), new URL(…, import.meta.url). */
function importSpecs(src) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const out = [];
  const rx = [
    /\b(?:import|export)\s[^;"'`]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bnew\s+URL\s*\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url/g
  ];
  for (const r of rx) for (const m of noComments.matchAll(r)) out.push(m[1]);
  return out;
}

const LAYERS = {
  "js/engine-core/": ["js/engine-core/"],
  "js/game/": ["js/game/", "js/engine-core/"]
};
const layerOf = (f) => Object.keys(LAYERS).find((l) => f.startsWith(l));

/**
 * Проверка набора файлов. files: Map(путь от корня → исходник). Возвращает список нарушений.
 * resolveExists — проверка, что импорт указывает на файл (для статической проверки — диск).
 */
function checkStatic(files, allowed) {
  const errors = [];
  const seen = {}; // файл → слово → сколько
  for (const [file, src] of files) {
    const layer = layerOf(file);
    if (!layer) continue;
    for (const spec of importSpecs(src)) {
      if (!spec.startsWith(".")) {
        errors.push(`${file}: импорт пакета «${spec}» — слою «${layer}» пакеты не нужны`);
        continue;
      }
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (!LAYERS[layer].some((ok) => target.startsWith(ok))) errors.push(`${file}: импорт из чужого слоя — ${spec} (→ ${target})`);
    }
    const code = splitSource(src);
    for (const [word, rx] of FORBIDDEN) {
      const count = [...code.matchAll(rx)].length;
      if (!count) continue;
      ((seen[file] ||= {})[word] = count);
      const a = allowed[file] && allowed[file][word];
      if (!a) {
        const line = code.slice(0, code.search(new RegExp(rx.source))).split("\n").length;
        errors.push(`${file}:${line}: ${word} — слою «${layer}» запрещено`);
      } else if (a[0] !== count) errors.push(`${file}: ${word} — ${count} раз(а), разрешено ${a[0]} (${a[1]}) — обновите ALLOWED`);
    }
  }
  for (const [file, words] of Object.entries(allowed)) {
    if (!files.has(file)) continue;
    for (const word of Object.keys(words)) if (!(seen[file] && seen[file][word])) errors.push(`${file}: исключение «${word}» больше не нужно — уберите его из ALLOWED`);
  }
  return errors;
}

/** Замыкание импортов от точки входа (по диску). */
function closure(entry) {
  const out = new Set();
  const q = [entry];
  while (q.length) {
    const f = q.shift();
    if (out.has(f)) continue;
    out.add(f);
    for (const spec of importSpecs(readFileSync(path.join(ROOT, f), "utf8"))) {
      if (spec.startsWith(".")) q.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), spec)));
    }
  }
  return out;
}

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|js|mjs)$/.test(e.name) ? [path.join(d, e.name)] : []));

/* ───────────── 2. Динамическая проверка (дочерний процесс) ───────────── */

async function runtimeProbe() {
  const violations = [];
  const counts = new Map(); // одинаковые нарушения (файл, слово, место) — одной строкой со счётчиком
  const report = (what, err) => {
    // Первый кадр стека из engine-core или game — тот, кто обратился.
    const frames = (err.stack || "").split("\n").slice(1);
    for (const fr of frames) {
      const m = fr.match(/(?:file:\/\/)?(\/[^\s)]+?\/js\/(?:engine-core|game)\/[^\s):]+)/);
      if (!m) continue;
      const file = rel(m[1]);
      if ((ALLOWED_RUNTIME[file] || []).includes(what)) return;
      const key = `${file}: ${what}\n      ${fr.trim()}`;
      if (!counts.has(key)) violations.push(key);
      counts.set(key, (counts.get(key) || 0) + 1);
      return;
    }
  };
  if (typeof globalThis.document !== "undefined" || typeof globalThis.window !== "undefined") {
    throw new Error("в процессе уже есть document/window — проверка без DOM невозможна");
  }
  Error.stackTraceLimit = 60;
  for (const name of ["document", "window", "localStorage", "sessionStorage"]) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        report(name, new Error());
        return undefined;
      }
    });
  }
  const wrap = (obj, key, label) => {
    const real = obj[key];
    obj[key] = function (...a) {
      report(label, new Error());
      return real.apply(this, a);
    };
  };
  wrap(Date, "now", "Date.now");
  wrap(Math, "random", "Math.random");
  wrap(performance, "now", "performance.now");
  const RealDate = Date;
  globalThis.Date = new Proxy(RealDate, {
    construct(t, args, nt) {
      report("new Date", new Error());
      return Reflect.construct(t, args, nt);
    }
  });

  // Самопроверка ловушек: код «из engine-core» трогает window и Math.random — должно попасться.
  vm.runInThisContext("void globalThis.window; Math.random(); new Date();", { filename: path.join(ROOT, "js/engine-core/__layers-selftest__.js") });
  const caught = violations.splice(0);
  counts.clear();
  if (caught.length !== 3) throw new Error(`самопроверка ловушек: поймано ${caught.length} из 3:\n${caught.join("\n")}`);

  // Ядро 2Т: как в стенде без браузера и в Worker.
  const url = (p) => pathToFileURL(path.join(ROOT, p)).href;
  const { loadTwoStrokeCore } = await import(url("js/engine-core/two-stroke/two-stroke-headless.ts"));
  const { defaultRiderControls } = await import(url("js/engine-core/rider-inputs.ts"));
  const core = loadTwoStrokeCore();
  core.init(null, null, null, { seed: 11 });
  core.warmUp();
  const c = defaultRiderControls();
  let maxRpm = 0;
  for (let i = 0; i < 180; i += 1) {
    if (i === 90) {
      c.throttleHold = true;
      c.throttleTarget = 0.6;
    }
    const kick = i % 20 === 0 && core.readOutputs().rpm < 1000 ? [{ type: "quickKick", cadence: 0.6 }] : [];
    core.step(1 / 60, { controls: { ...c }, actions: kick });
    maxRpm = Math.max(maxRpm, core.readOutputs().rpm);
  }
  const outputs = core.readOutputs();
  core.readWear();
  core.readEvents();
  core.readSettings();
  if (!(maxRpm > 1000) || !Number.isFinite(outputs.rpm)) throw new Error(`ядро 2Т не завелось без DOM: ${maxRpm.toFixed(0)} об/мин`);

  // Профиль: штатный → сохранение → загрузка (хранилище — параметром).
  const { createStockProfile } = await import(url("js/game/profile.ts"));
  const { saveProfile, loadProfile, serializeProfile } = await import(url("js/game/save/store.ts"));
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const p = createStockProfile();
  saveProfile(storage, p);
  const back = loadProfile(storage).profile;
  if (serializeProfile(back) !== serializeProfile(p)) throw new Error("профиль после сохранения и загрузки другой");

  const leaked = ["document", "window"].filter((k) => Object.getOwnPropertyDescriptor(globalThis, k)?.get === undefined);
  if (leaked.length) throw new Error(`модули создали глобальные ${leaked.join(", ")}`);
  return { violations: violations.map((v) => (counts.get(v) > 1 ? `${v}  (×${counts.get(v)})` : v)), maxRpm, inventory: p.inventory.length };
}

/* ───────────── запуск ───────────── */

if (process.argv[2] === "--probe") {
  try {
    const r = await runtimeProbe();
    process.stdout.write(JSON.stringify(r));
  } catch (e) {
    process.stdout.write(JSON.stringify({ fatal: String(e && e.stack ? e.stack : e) }));
  }
  process.exit(0);
}

const t0 = performance.now();
const errors = [];
let passed = 0;
const check = (name, list) => {
  if (list.length) errors.push(`${name}:\n   ${list.join("\n   ")}`);
  else passed += 1;
};

// Самопроверка статической части: подложенные нарушения обязаны найтись.
{
  const fake = new Map([
    ["js/engine-core/two-stroke/__fake__.js", 'import "../../app/core.js";\n// window в комментарии — не нарушение\nconst s = "document в строке — тоже";\nexport const t = Date.now() + Math.random();\n'],
    ["js/game/__fake__.ts", 'import { x } from "../ui/main.ts";\nimport { y } from "../engine-core/api.ts";\nexport const z = `${window.innerWidth}`;\n'],
    ["js/engine-core/__allowed__.ts", "export const a = 1;\n"]
  ]);
  const got = checkStatic(fake, { "js/engine-core/__allowed__.ts": { localStorage: [1, "проверка"] } });
  const want = ["app/core.js", "Date.now", "Math.random", "ui/main.ts", "window", "больше не нужно"];
  const miss = want.filter((w) => !got.some((g) => g.includes(w)));
  const extra = got.filter((g) => /engine-core\/api\.ts|document/.test(g));
  check("самопроверка статической проверки", [...miss.map((w) => `не найдено подложенное нарушение «${w}»`), ...extra.map((g) => `ложное срабатывание: ${g}`)]);
}

// 1. Статическая проверка всего engine-core и game.
const files = new Map([...walk(path.join(ROOT, "js/engine-core")), ...walk(path.join(ROOT, "js/game"))].map((f) => [rel(f), readFileSync(f, "utf8")]));
check(`граф импортов и обращения (${files.size} файлов engine-core и game)`, checkStatic(files, ALLOWED));
const core2t = closure("js/engine-core/two-stroke.js");
const coreHeadless = closure("js/engine-core/two-stroke/two-stroke-headless.ts");
check(`замыкание ядра 2Т (${core2t.size} и ${coreHeadless.size} модулей) — внутри engine-core`, [...core2t, ...coreHeadless].filter((f) => !f.startsWith("js/engine-core/")).map((f) => `${f} — вне engine-core`));

// 2. Динамическая проверка — в чистом процессе (без jsdom, без глобальных document/window).
const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--probe"], { cwd: ROOT, encoding: "utf8", timeout: 300000 });
let probe;
try {
  probe = JSON.parse(child.stdout);
} catch {
  probe = { fatal: `процесс проверки упал (код ${child.status}):\n${child.stderr || child.stdout}` };
}
if (probe.fatal) check("загрузка ядра 2Т и профиля без DOM", [probe.fatal]);
else check(`загрузка ядра 2Т (до ${Math.round(probe.maxRpm)} об/мин) и профиля (${probe.inventory} деталей) без DOM`, probe.violations);

const secs = ((performance.now() - t0) / 1000).toFixed(1);
const allowedList = Object.entries(ALLOWED).flatMap(([f, w]) => Object.entries(w).map(([k, [, why]]) => `   разрешено: ${f} — ${k}: ${why}`));
if (errors.length) {
  console.log(`✘ тест слоёв (${secs} с): ${errors.length} ошибок, ${passed} проверок прошло\n${errors.join("\n")}`);
  process.exit(1);
}
console.log(`OK  тест слоёв (${secs} с): ${passed} проверок — самопроверка, импорты и обращения в engine-core и game, замыкание ядра 2Т, ядро 2Т и профиль в Node без DOM (ловушки на document/window/хранилища/часы/случайность)\n${allowedList.join("\n")}`);
