/**
 * Ядро 2Т в Web Worker (браузер). Экран стенда работает с ядром в основном потоке (картинка и
 * звук читают его состояние); Worker — для отдельных моторов: проверки, боты (Э4), сравнение с
 * сервером (Э9.3). Из консоли: `await TwostrokeRegistry.createWorkerEngineCore()`.
 */
import { WorkerEngineCore } from "../../engine-core/worker/client.ts";

export async function createBrowserWorkerCore(): Promise<WorkerEngineCore> {
  const w = new Worker(new URL("./two-stroke-worker.ts", import.meta.url), { type: "module" });
  const errors: string[] = [];
  w.addEventListener("error", (e) => errors.push(e.message));
  const listeners: ((m: unknown) => void)[] = [];
  w.addEventListener("message", (e: MessageEvent) => {
    for (const fn of listeners) fn(e.data);
  });
  const core = new WorkerEngineCore({
    post: (m) => w.postMessage(m),
    listen: (fn) => listeners.push(fn),
    terminate: () => w.terminate()
  });
  await Promise.race([
    core.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Worker ядра не запустился: ${errors.join("; ")}`)), 20000))
  ]);
  return core;
}
