/**
 * Сторона потока: принимает запросы протокола и выполняет их на ядре. Ядро создаёт точка входа
 * платформы (для 2Т — app/physics/two-stroke-worker.ts), этот файл о платформах не знает.
 */
import type { EngineCore, EngineOutputs } from "../api.ts";
import { CORE_READY } from "./protocol.ts";
import type { CoreRequest, CoreResponse, MessageEndpoint } from "./protocol.ts";

function handle(core: EngineCore, req: CoreRequest): unknown {
  switch (req.op) {
    case "init":
      core.init(req.build, req.tune, req.wear, req.opts);
      return null;
    case "step": {
      const out: EngineOutputs[] = [];
      for (const f of req.frames) {
        if (f.configure) core.configure(f.configure);
        core.step(f.dt, f.inputs);
        if (req.collect) out.push(core.readOutputs());
      }
      return req.collect ? out : core.readOutputs();
    }
    case "configure":
      core.configure(req.patch);
      return null;
    case "readSettings":
      return core.readSettings();
    case "readOutputs":
      return core.readOutputs();
    case "readWear":
      return core.readWear();
    case "readEvents":
      return core.readEvents();
    case "connectLoad":
      core.connectLoad(req.load);
      return null;
    case "warmUp":
      core.warmUp();
      return null;
    case "startInputRecording":
      core.startInputRecording();
      return null;
    case "stopInputRecording":
      return core.stopInputRecording();
    default:
      throw new Error(`неизвестный запрос ${(req as { op: string }).op}`);
  }
}

export function serveEngineCore(core: EngineCore, endpoint: MessageEndpoint): void {
  endpoint.listen((msg) => {
    const req = msg as CoreRequest;
    let res: CoreResponse;
    try {
      res = { id: req.id, ok: true, result: handle(core, req) };
    } catch (e) {
      res = { id: req.id, ok: false, error: e instanceof Error ? `${e.message}\n${e.stack || ""}` : String(e) };
    }
    endpoint.post(res);
  });
  endpoint.post(CORE_READY);
}

/** Канал потока, в котором выполняется код: Web Worker (self) или worker_threads (parentPort). */
export function currentThreadEndpoint(): MessageEndpoint {
  const g = globalThis as unknown as {
    WorkerGlobalScope?: unknown;
    postMessage?: (m: unknown) => void;
    addEventListener?: (t: string, fn: (e: { data: unknown }) => void) => void;
    process?: { getBuiltinModule?: (id: string) => unknown };
  };
  if (typeof g.WorkerGlobalScope !== "undefined" && g.postMessage && g.addEventListener) {
    const post = g.postMessage.bind(g);
    const add = g.addEventListener.bind(g);
    return { post: (m) => post(m), listen: (fn) => add("message", (e) => fn(e.data)) };
  }
  // Node: модуль берётся без import, чтобы сборщик браузера не тянул node:worker_threads.
  const wt = g.process?.getBuiltinModule?.("node:worker_threads") as
    | { parentPort: { postMessage(m: unknown): void; on(t: "message", fn: (m: unknown) => void): void } | null }
    | undefined;
  const port = wt?.parentPort;
  if (!port) throw new Error("ядро в потоке: нет ни Web Worker, ни worker_threads");
  return { post: (m) => port.postMessage(m), listen: (fn) => port.on("message", fn) };
}
