/**
 * Протокол ядра в отдельном потоке (ТЗ 3.3, Э1.4): Web Worker в браузере, worker_threads в Node.
 * Сообщения — простые данные (structured clone), ответ на запрос — с тем же id.
 * Шаги идут пачкой кадров (step), чтобы не гонять по сообщению на кадр.
 */
import type { DrivetrainLoad, EngineBuildSpec, EngineConfigPatch, EngineInitOptions, EngineTune, WearSnapshot } from "../api.ts";
import type { ReplayFrame } from "../rider-inputs.ts";

export type CoreRequest =
  | { id: number; op: "init"; build: EngineBuildSpec | null; tune: EngineTune | null; wear: WearSnapshot | null; opts?: EngineInitOptions }
  | { id: number; op: "configure"; patch: EngineConfigPatch }
  | { id: number; op: "readSettings" }
  /** Кадры по порядку (configure кадра — до его шага); collect — вернуть выход после каждого кадра (иначе — только после последнего). */
  | { id: number; op: "step"; frames: ReplayFrame[]; collect?: boolean }
  | { id: number; op: "readOutputs" }
  | { id: number; op: "readWear" }
  | { id: number; op: "readEvents" }
  | { id: number; op: "connectLoad"; load: DrivetrainLoad }
  | { id: number; op: "warmUp" }
  | { id: number; op: "startInputRecording" }
  | { id: number; op: "stopInputRecording" };

export type CoreResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** Сообщение потока о готовности ядра (модули загружены). */
export const CORE_READY = { ready: true } as const;

/** Канал сообщений: одна сторона (поток ядра или вызывающий). */
export interface MessageEndpoint {
  post(msg: unknown): void;
  listen(fn: (msg: unknown) => void): void;
}
