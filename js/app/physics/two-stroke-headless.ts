/**
 * Ядро 2Т без браузера (Node, Web Worker, worker_threads): окружение без DOM (хранилище в памяти,
 * настройки по умолчанию) — ДО модулей физики, затем сами модули (порядок как в приложении).
 * Модули — одиночки: ядро одно на загрузку (процесс или поток).
 */
import "../../engine-core/headless-env.ts";
import "../../engine-core/two-stroke.js";
import type { EngineCore } from "../../engine-core/api.ts";
import { initEngineGeometry } from "./engine-geometry.ts";
import { createTwoStrokeCore } from "./two-stroke-core.ts";

let loaded: EngineCore | null = null;

/** Ядро 2Т этой загрузки модулей. Второй вызов — ошибка: нужен новый процесс или поток. */
export function loadTwoStrokeCore(): EngineCore {
  if (loaded) throw new Error("ядро 2Т — одно на процесс/поток (модули-одиночки); второе — в Worker");
  // Запуск приложения: то, что из startApp() влияет на физику.
  initEngineGeometry();
  loaded = createTwoStrokeCore();
  return loaded;
}
