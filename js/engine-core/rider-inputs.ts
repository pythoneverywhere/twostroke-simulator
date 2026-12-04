/**
 * Ввод водителя — простые данные (JSON), без ссылок на DOM и функций: из них собирается запись
 * заезда (повтор Э4.2, проверка на сервере Э9).
 *
 * Два вида ввода:
 *  - удерживаемые органы управления (RiderControls) — состояние «нажато / отпущено / куда
 *    тянет палец»; в RiderInputs передаётся целиком или частью (только изменения);
 *  - разовые действия (RiderAction) — ход педали кика, переключение передачи, краник.
 * Ядро применяет и то и другое на границе тика физики: в начале step(), до первого тика.
 * В записи каждое изменение помечено номером тика, перед которым оно применено.
 */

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

/** Одна запись: что применено перед тиком tick. */
export interface RiderInputEntry {
  tick: number;
  controls?: Partial<RiderControls>;
  actions?: RiderAction[];
}

/**
 * Запись ввода: с какого тика начата и до какого тика (не включая) идёт, изменения по тикам.
 *
 * frames — сколько тиков приходилось на кадр, сжато: [[тиков в кадре, кадров подряд], …].
 * Нужно, потому что сейчас (2026-12-04) физика 2Т зависит от группировки тиков в кадры на
 * уровне последнего знака: приращения тика берутся как разность кадровых сумм (gas-model.js,
 * сглаженный расход топлива, подача масла). Повтор с той же группировкой — бит в бит; повтор
 * «тик за тиком» расходится в последних знаках. Убрать зависимость — отдельное решение (ТЗ, журнал).
 */
export interface RiderInputRecord {
  v: 1;
  startTick: number;
  endTick: number;
  entries: RiderInputEntry[];
  frames: [number, number][];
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

/** Кадр для повтора: длительность и ввод на его границе. */
export interface ReplayFrame {
  dt: number;
  inputs?: RiderInputs;
}

/**
 * Повтор записи: кадры с тем же числом тиков, что при записи (dt = тиков × тик), ввод — перед
 * тем тиком, где он был применён. Ядро, начатое из того же состояния, что и при записи,
 * проходит те же тики с тем же вводом. Без frames — по тику на кадр.
 */
export function replayFrames(record: RiderInputRecord, tickSec: number): ReplayFrame[] {
  const byTick = new Map<number, RiderInputEntry>();
  for (const e of record.entries) byTick.set(e.tick, e);
  const sizes: number[] = [];
  for (const [ticks, count] of record.frames || []) for (let i = 0; i < count; i += 1) sizes.push(ticks);
  const frames: ReplayFrame[] = [];
  let t = record.startTick;
  let k = 0;
  while (t < record.endTick) {
    const n = k < sizes.length ? sizes[k] : 1;
    k += 1;
    const e = byTick.get(t);
    const f: ReplayFrame = { dt: n * tickSec };
    if (e) {
      f.inputs = {};
      if (e.controls) f.inputs.controls = e.controls;
      if (e.actions) f.inputs.actions = e.actions;
    }
    // Ввод внутри кадра невозможен: при записи он применяется только в начале кадра.
    for (let j = t + 1; j < t + n; j += 1) if (byTick.has(j)) throw new Error(`повтор: ввод на тике ${j} внутри кадра`);
    frames.push(f);
    t += n;
  }
  return frames;
}
