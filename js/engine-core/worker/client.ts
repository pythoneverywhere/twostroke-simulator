/**
 * Сторона вызывающего: ядро в другом потоке с тем же набором действий, что EngineCore, но
 * асинхронно (через границу потока синхронно нельзя). Транспорт (Web Worker / worker_threads)
 * передаёт создатель — этот файл не знает ни о DOM, ни о Node.
 */
import type { DrivetrainLoad, EngineBuildSpec, EngineConfigPatch, EngineEvent, EngineInitOptions, EngineOutputs, EngineSettings, EngineTune, WearSnapshot } from "../api.ts";
import type { ReplayFrame, RiderInputRecord, RiderInputs } from "../rider-inputs.ts";
import type { CoreRequest, CoreResponse, MessageEndpoint } from "./protocol.ts";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type RequestBody = CoreRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

export interface WorkerTransport extends MessageEndpoint {
  terminate(): void | Promise<unknown>;
}

export class WorkerEngineCore {
  readonly platform: string;
  readonly ready: Promise<void>;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private transport: WorkerTransport;

  constructor(transport: WorkerTransport, platform = "yz125") {
    this.transport = transport;
    this.platform = platform;
    let markReady: () => void = () => {};
    this.ready = new Promise((r) => (markReady = r));
    transport.listen((msg) => {
      const m = msg as CoreResponse | { ready: true };
      if ("ready" in m) {
        markReady();
        return;
      }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(`ядро в потоке: ${m.error}`));
    });
  }

  private call<T>(body: RequestBody): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.transport.post({ ...body, id });
    });
  }

  init(build: EngineBuildSpec | null, tune: EngineTune | null, wear: WearSnapshot | null, opts?: EngineInitOptions): Promise<void> {
    return this.call({ op: "init", build, tune, wear, opts });
  }
  configure(patch: EngineConfigPatch): Promise<void> {
    return this.call({ op: "configure", patch });
  }
  readSettings(): Promise<EngineSettings> {
    return this.call({ op: "readSettings" });
  }
  /** Один кадр. Возвращает выход после него. */
  step(dt: number, inputs?: RiderInputs | null): Promise<EngineOutputs> {
    return this.call({ op: "step", frames: [inputs ? { dt, inputs } : { dt }] });
  }
  /** Пачка кадров: выход после последнего. */
  stepFrames(frames: ReplayFrame[]): Promise<EngineOutputs> {
    return this.call({ op: "step", frames });
  }
  /** Пачка кадров: выход после каждого. */
  stepFramesCollect(frames: ReplayFrame[]): Promise<EngineOutputs[]> {
    return this.call({ op: "step", frames, collect: true });
  }
  readOutputs(): Promise<EngineOutputs> {
    return this.call({ op: "readOutputs" });
  }
  readWear(): Promise<WearSnapshot> {
    return this.call({ op: "readWear" });
  }
  readEvents(): Promise<EngineEvent[]> {
    return this.call({ op: "readEvents" });
  }
  connectLoad(load: DrivetrainLoad): Promise<void> {
    return this.call({ op: "connectLoad", load });
  }
  warmUp(): Promise<void> {
    return this.call({ op: "warmUp" });
  }
  startInputRecording(): Promise<void> {
    return this.call({ op: "startInputRecording" });
  }
  stopInputRecording(): Promise<RiderInputRecord> {
    return this.call({ op: "stopInputRecording" });
  }
  async close(): Promise<void> {
    for (const p of this.pending.values()) p.reject(new Error("ядро в потоке закрыто"));
    this.pending.clear();
    await this.transport.terminate();
  }
}
