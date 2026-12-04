/**
 * Ввод водителя — простые данные (JSON), без ссылок на DOM и функций: из них собирается запись
 * заезда (повтор Э4.2, проверка на сервере Э9).
 *
 * Два вида ввода:
 *  - удерживаемые органы управления (RiderControls) — состояние «нажато / отпущено / куда
 *    тянет палец»; в RiderInputs передаётся целиком или частью (только изменения);
 *  - разовые действия (RiderAction) — ход педали кика, переключение передачи, краник.
 * Ядро применяет и то и другое на границе тика физики: в начале step(), до первого тика.
 * Смена настроек (EngineCore.configure) тоже пишется в запись — иначе повтор разойдётся.
 * В записи каждое изменение помечено номером тика, перед которым оно применено.
 */
import type { EngineConfigPatch } from "./tune/engine-tune.ts";

/** Удерживаемые органы управления. Значения по умолчанию — defaultRiderControls(). */
export interface RiderControls {
  /** Ручка газа: держат мышью/пальцем; клавиша W (полный газ); доля открытия по пальцу (null — полный). */
  throttleHold: boolean;
  throttleKey: boolean;
  throttleTarget: number | null;
  /** Педаль кика взята мышью/пальцем (её положение — действием kickPedal). */
  kickHold: boolean;
  /** Кнопка глушения: клавиша I / палец. */
  killKey: boolean;
  killPointer: boolean;
  /** Кнопка электростартера: клавиша K / палец. */
  starterKey: boolean;
  starterPointer: boolean;
  /** Рычаг сцепления: Shift (выжат полностью) / палец с долей хода 0…1. */
  clutchKey: boolean;
  clutchPointer: boolean;
  clutchTarget: number;
  /** Тормоз (клавиша S или палец). */
  brakeHold: boolean;
}

/** Разовые действия водителя. */
export type RiderAction =
  /** Педаль кика ведут мышью/пальцем: новое положение 0…1; stroke — нога толкнула педаль. */
  | { type: "kickPedal"; press: number; stroke?: { pedalRad: number; pedalSpeed: number }; flash?: number }
  /** Удар по кику «ногой» (клавиша K, кнопка на телефоне): cadence 0…1 — частота ударов. */
  | { type: "quickKick"; cadence: number }
  /** Передача вверх (+1) / вниз (−1). */
  | { type: "shift"; dir: 1 | -1 }
  /** Краник бензина: переключить. */
  | { type: "fuelTap" };

export interface RiderInputs {
  controls?: Partial<RiderControls>;
  actions?: RiderAction[];
}

/**
 * Одна запись: что применено перед тиком tick. configure — смена настроек (EngineCore.configure),
 * применена перед тем же тиком раньше ввода водителя.
 */
export interface RiderInputEntry {
  tick: number;
  configure?: EngineConfigPatch;
  controls?: Partial<RiderControls>;
  actions?: RiderAction[];
}

/**
 * Запись ввода: с какого тика начата и до какого тика (не включая) идёт, изменения по тикам.
 * Разбивка тиков на кадры в запись не входит: физика от неё не зависит (ТЗ Э1.11, проверка —
 * tools/harness/tick-grouping.mjs), повтор можно вести кадрами любой длины.
 */
export interface RiderInputRecord {
  v: 1;
  startTick: number;
  endTick: number;
  entries: RiderInputEntry[];
}

/** Органы управления в покое — совпадают с начальным состоянием ядра. */
export function defaultRiderControls(): RiderControls {
  return {
    throttleHold: false,
    throttleKey: false,
    throttleTarget: null,
    kickHold: false,
    killKey: false,
    killPointer: false,
    starterKey: false,
    starterPointer: false,
    clutchKey: false,
    clutchPointer: false,
    clutchTarget: 0,
    brakeHold: false
  };
}

/** Поля next, отличающиеся от prev (null — отличий нет). prev обновляется до next. */
export function takeControlChanges(prev: RiderControls, next: Partial<RiderControls> | undefined): Partial<RiderControls> | null {
  if (!next) return null;
  let out: Partial<RiderControls> | null = null;
  for (const k of Object.keys(next) as (keyof RiderControls)[]) {
    const v = next[k];
    if (v === undefined || Object.is(prev[k], v)) continue;
    (out ||= {} as Partial<RiderControls>)[k] = v as never;
    (prev as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Кадр для повтора: длительность, смена настроек и ввод на его границе (configure — раньше step). */
export interface ReplayFrame {
  dt: number;
  configure?: EngineConfigPatch;
  inputs?: RiderInputs;
}

/**
 * Повтор записи: кадры по ticksPerFrame тиков (dt = тиков × тик); кадр обрывается на тике, где
 * при записи применён ввод, — ввод идёт в начало кадра, перед тем же тиком. Ядро, начатое из
 * того же состояния, что и при записи, проходит те же тики с тем же вводом.
 */
export function replayFrames(record: RiderInputRecord, tickSec: number, ticksPerFrame = 1): ReplayFrame[] {
  const byTick = new Map<number, RiderInputEntry>();
  for (const e of record.entries) byTick.set(e.tick, e);
  const per = Math.max(1, Math.floor(ticksPerFrame));
  const frames: ReplayFrame[] = [];
  let t = record.startTick;
  while (t < record.endTick) {
    let n = 1;
    while (n < per && t + n < record.endTick && !byTick.has(t + n)) n += 1;
    const e = byTick.get(t);
    const f: ReplayFrame = { dt: n * tickSec };
    if (e) {
      if (e.configure) f.configure = e.configure;
      if (e.controls || e.actions) {
        f.inputs = {};
        if (e.controls) f.inputs.controls = e.controls;
        if (e.actions) f.inputs.actions = e.actions;
      }
    }
    frames.push(f);
    t += n;
  }
  return frames;
}
