// Ядро физики 2Т в чистом Node — без jsdom, DOM и отрисовки. Интерфейс тот же, что у
// legacy-loader (frame / run / key / ev), чтобы стенд и сценарии работали с обоими.
// Кадр повторяет orchestrator.js: dt = min(0.1, Δt).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let loaded = null;

export async function loadHeadless2T({ frameDtSec = 1 / Number(process.env.FRAME_HZ || 60), seed } = {}) {
  if (loaded) throw new Error("ядро 2Т — одно на процесс (модули-одиночки); запустите новый процесс");
  await import(pathToFileURL(path.join(ROOT, "js/engine-core/headless-env.ts")).href);
  // Модули ядра — как их подключает js/engine-core/two-stroke.js (пути — от его папки).
  const list = [...readFileSync(path.join(ROOT, "js/engine-core/two-stroke.js"), "utf8").matchAll(/import "(\.{1,2}\/[^"]+)"/g)].map((m) => m[1]);
  const spaces = [];
  for (const m of list) spaces.push(await import(pathToFileURL(path.resolve(ROOT, "js/engine-core", m)).href));
  const env = await import(pathToFileURL(path.join(ROOT, "js/engine-core/env.ts")).href);
  const { REG } = await import(pathToFileURL(path.join(ROOT, "js/engine-core/registry.ts")).href);
  spaces.unshift(REG);
  spaces.push(env);
  const scope = new Proxy({}, {
    has: (t, k) => typeof k === "string" && spaces.some((s) => k in s),
    get: (t, k) => { for (const s of spaces) if (k in s) return s[k]; return undefined; },
    set: (t, k, v) => { for (const s of spaces) if (k in s) { s[k] = v; return true; } return false; }
  });
  // eslint-disable-next-line no-new-func
  const evalIn = new Function("scope", "code", "with (scope) { return eval(code); }");
  const ev = (expr) => evalIn(scope, expr);
  if (seed != null) ev(`PhysicsRng.seed(${seed})`);
  // Запуск приложения: то, что из startApp() влияет на физику.
  ev("initEngineGeometry()");
  let nowMs = 1000;
  let lastTime = nowMs; // как в приложении: метка времени берётся при запуске
  let simClock = 0;
  const errors = [];
  const sim = {
    errors,
    frameDtSec,
    get timeMs() { return nowMs; },
    frame(dtSec = frameDtSec) {
      nowMs += dtSec * 1000;
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastTime) / 1000));
      lastTime = nowMs;
      const start = simClock;
      simClock += dt;
      ev(`stepEnginePhysics(${dt}, ${start})`);
    },
    run(seconds, onFrame) {
      const n = Math.round(seconds / frameDtSec);
      for (let i = 0; i < n; i += 1) { sim.frame(); if (onFrame) onFrame(i); }
    },
    /** Газ «пальцем»: ядро без интерфейса — прямо в ручку газа (до первого тика кадра, как ввод UI). */
    throttle(hold, target = null) {
      ev(`throttleHandle.isHolding = ${Boolean(hold)}; throttleHandle.pointerTarget = ${target === null ? "null" : Number(target)}`);
    },
    key() { throw new Error("клавиш без браузера нет — управляйте через ev()"); },
    ev,
    close() {}
  };
  loaded = sim;
  return sim;
}
