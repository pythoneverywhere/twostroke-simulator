/**
 * Точка входа потока с ядром 2Т (ТЗ Э1.4) — одна для Web Worker и worker_threads: загружает свою
 * копию модулей физики (свои одиночки) и отвечает на запросы протокола engine-core/worker.
 */
import { loadTwoStrokeCore } from "./two-stroke-headless.ts";
import { currentThreadEndpoint, serveEngineCore } from "../../engine-core/worker/host.ts";

serveEngineCore(loadTwoStrokeCore(), currentThreadEndpoint());
