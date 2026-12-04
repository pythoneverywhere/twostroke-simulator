// Загрузка ТЕКУЩЕГО (браузерного) кода симулятора в Node через jsdom — без изменений в нём.
// Нужна как эталон: до и после каждого шага рефакторинга прогоняем одни и те же сценарии
// и сравниваем числа. Холст, звук и requestAnimationFrame подменены; время кадра и
// Math.random детерминированы, поэтому два прогона дают одинаковый результат.
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = process.env.SIM_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Собрать модули приложения (2Т или 2Т+4Т) в один IIFE-скрипт; результат кэшируется на прогон. */
const bundleCache = new Map();
async function bundleEntry(with4t) {
  if (bundleCache.has(with4t)) return bundleCache.get(with4t);
  const esbuild = await import("esbuild");
  const outDir = path.join(ROOT, "tools/harness/.cache");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, with4t ? "bundle-4t.js" : "bundle-2t.js");
  // Точка входа стенда: те же модули в том же порядке + живой доступ к их переменным для ev():
  // Proxy ищет имя в реестре G, затем в namespace-объектах модулей (они «живые»).
  const list = (f) => [...readFileSync(path.join(ROOT, f), "utf8").matchAll(/import "\.\/([^"]+)"/g)].map((m) => "./js/" + m[1]);
  const mods = list("js/index.js").concat(with4t ? list("js/index-4t.js") : []);
  const contents = [
    ...mods.map((m, i) => `import * as m${i} from "${m}";`),
    `const spaces = [REG, ${mods.map((_, i) => `m${i}`).join(", ")}];`,
    `import { REG } from "./js/engine-core/registry.ts";`,
    // тело точки входа (отметка готовности мотора, динамическая загрузка 4Т) — после всех модулей
    `import "./js/index.js";`,
    `window.__simScope = new Proxy({}, {`,
    `  has: (t, k) => typeof k === "string" && spaces.some((s) => k in s),`,
    `  get: (t, k) => { for (const s of spaces) if (k in s) return s[k]; return undefined; },`,
    `  set: (t, k, v) => { for (const s of spaces) if (k in s) { s[k] = v; return true; } return false; }`,
    `});`
  ].join("\n");
  await esbuild.build({
    stdin: { contents, resolveDir: ROOT, sourcefile: "harness-entry.js" },
    bundle: true,
    format: "iife",
    target: "es2022",
    outfile,
    logLevel: "error"
  });
  bundleCache.set(with4t, outfile);
  return outfile;
}

/** Генератор mulberry32: детерминированная замена Math.random. */
export function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Заглушка 2D-контекста: любые методы — no-op, measureText/gradient — правдоподобные объекты. */
function makeCanvasContextStub(canvas) {
  const gradient = { addColorStop() {} };
  const target = {
    canvas,
    measureText: (s) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createConicGradient: () => gradient,
    createPattern: () => ({ setTransform() {} }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, (w.width ? w.width * w.height : w * h) * 4)), width: w.width || w, height: w.height || h }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return this; } }),
    isPointInPath: () => false,
    isPointInStroke: () => false,
    getLineDash: () => []
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      return () => {};
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    }
  });
}

/**
 * Загрузить страницу (index.html; 4Т — index.html?engine=4t) с исполнением скриптов.
 * Возвращает объект управления: frame(dtSec), key(code, down), ev(expr) — выражение в
 * глобальной области страницы (видны const/let скриптов).
 */
export async function loadLegacySim({ page = "index.html", query = "", seed = 12345, frameDtSec = 1 / Number(process.env.FRAME_HZ || 60), localStorage: ls = {} } = {}) {
  let html = readFileSync(path.join(ROOT, page), "utf8");
  // ES-модули: jsdom их не выполняет — собираем точку входа (и 4Т при ?engine=4t) в один
  // классический скрипт тем же esbuild, порядок выполнения модулей при этом сохраняется.
  const MODULE_TAG = '<script type="module" src="js/index.js"></script>';
  if (html.includes(MODULE_TAG)) {
    const bundle = await bundleEntry(query.includes("engine=4t"));
    html = html.replace(MODULE_TAG, `<script src="${pathToFileURL(bundle).href}"></script>`);
  }
  // Эталоны жмут клавиши мотора — открываем сразу экран «Стенд» (в меню физика стоит, ui/main.ts).
  const url = pathToFileURL(path.join(ROOT, page)).href + query + (query.includes("#") ? "" : "#/dyno");
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("error", (...a) => errors.push(a.map(String).join(" ")));
  vc.on("jsdomError", (e) => errors.push(String(e && (e.stack || e.message || e))));
  let rafCallback = null;
  let nowMs = 1000;
  const dom = new JSDOM(html, {
    url,
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: false,
    virtualConsole: vc,
    beforeParse(window) {
      // RENDER_SEED_OFFSET меняет случайность отрисовки/частиц/звука, не трогая PhysicsRng:
      // физика при этом обязана дать побитово тот же результат (проверка независимости).
      window.Math.random = makeRng(seed + Number(process.env.RENDER_SEED_OFFSET || 0));
      for (const [k, v] of Object.entries(ls)) window.localStorage.setItem(k, v);
      window.requestAnimationFrame = (cb) => {
        rafCallback = cb;
        return 1;
      };
      window.cancelAnimationFrame = () => {};
      Object.defineProperty(window.performance, "now", { value: () => nowMs, configurable: true });
      window.HTMLCanvasElement.prototype.getContext = function getContext() {
        if (!this.__ctxStub) this.__ctxStub = makeCanvasContextStub(this);
        return this.__ctxStub;
      };
      window.HTMLCanvasElement.prototype.toDataURL = () => "data:,";
      window.Path2D = class Path2D {
        addPath() {}
        moveTo() {}
        lineTo() {}
        arc() {}
        arcTo() {}
        ellipse() {}
        rect() {}
        roundRect() {}
        closePath() {}
        quadraticCurveTo() {}
        bezierCurveTo() {}
      };
      window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      // Звук не нужен: без AudioContext модуль звука остаётся неактивным.
      delete window.AudioContext;
      delete window.webkitAudioContext;
    }
  });
  const { window } = dom;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout loading scripts: " + errors.join("\n"))), 30000);
    window.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  // Первый кадр планируется после готовности мотора (обещание engine-ready) — даём ему выполниться.
  for (let i = 0; i < 20 && !rafCallback; i += 1) await new Promise((r) => setTimeout(r, 0));
  if (!rafCallback) throw new Error("app did not schedule a frame; errors:\n" + errors.join("\n"));

  const sim = {
    window,
    errors,
    frameDtSec,
    get timeMs() {
      return nowMs;
    },
    /** Один кадр приложения (физика + отрисовка в заглушку). */
    frame(dt = frameDtSec) {
      nowMs += dt * 1000;
      const cb = rafCallback;
      rafCallback = null;
      cb(nowMs);
      if (!rafCallback) throw new Error("frame loop stopped; errors:\n" + errors.join("\n"));
    },
    /** Прогнать seconds секунд, вызывая onFrame после каждого кадра. */
    run(seconds, onFrame) {
      const n = Math.round(seconds / frameDtSec);
      for (let i = 0; i < n; i += 1) {
        sim.frame();
        if (onFrame) onFrame(i);
      }
    },
    /** Газ «пальцем» (как перетаскиванием): через ввод водителя, как его даёт интерфейс. */
    throttle(hold, target = null) {
      sim.ev(`riderControls.throttleHold = ${Boolean(hold)}; riderControls.throttleTarget = ${target === null ? "null" : Number(target)}`);
    },
    key(code, down = true) {
      const ev = new window.KeyboardEvent(down ? "keydown" : "keyup", { code, bubbles: true });
      window.dispatchEvent(ev);
    },
    ev(expr) {
      // Классический eval нестрогий, поэтому with доступен: имена модулей видны как раньше глобальные.
      if (window.__simScope) return window.eval(`with (window.__simScope) { ${expr} }`);
      return window.eval(expr);
    },
    close() {
      window.close();
    }
  };
  return sim;
}
