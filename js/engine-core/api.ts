/**
 * Интерфейс платформы `EngineCore` (ТЗ 3.4): всё, что игра, стенд, бот и сервер делают с
 * мотором, — через него. Ядро шагает фиксированными тиками 1/240 с внутри step(); ввод водителя
 * применяется на границе тика и может записываться (повтор заезда, проверка на сервере).
 *
 * Здесь только типы и чистые данные: файл не знает ни о DOM, ни о модулях физики.
 */
import type { Selection } from "./parts/part-types.ts";
import type { RiderInputs, RiderInputRecord } from "./rider-inputs.ts";
import type { Ambient, EngineConfigPatch, EngineSettings, EngineTune, RiderSetup, SimSettings } from "./tune/engine-tune.ts";

/** Что стоит на моторе: деталь каталога на каждом месте (из неё сборщик считает EngineBuild). */
export interface EngineBuildSpec {
  selection: Partial<Selection>;
}


/** Состояние одной изнашиваемой детали (wear.js). */
export interface WearPartSnapshot {
  wear: number;
  damage: number;
  scuff: number;
  broken: boolean;
  lock: boolean;
  cause: string;
}

/** Снимок износа — тот же формат, что сохраняет wear.js (версия 1). */
export interface WearSnapshot {
  v: 1;
  /** Наработка, ч (с учётом ускорения износа). */
  hours: number;
  parts: Record<string, WearPartSnapshot>;
  /** Прогар днища поршня, 0…1. */
  holed: number;
  /** Усталость шатуна, 0…1. */
  rodWear: number;
  /** Журнал поломок: h — наработка, ч; at — модельное время записи, мс от загрузки ядра (не часы). */
  log: { text: string; h: number; at: number }[];
}

/**
 * Нагрузка на выходной вал.
 *  free  — как сейчас: своя трансмиссия ядра (нейтраль, передачи, мотоцикл на стенде-роликах);
 *  brake — тормоз диностенда: вал держится на rpm (идеальный регулятор), газ — водителя.
 * Мотоцикл в гонке как нагрузка — Э4.
 */
export type DrivetrainLoad = { kind: "free" } | { kind: "brake"; rpm: number };

/** Накопительные счётчики с пуска (по их приращениям стенд считает средние). */
export interface EngineTotals {
  /** Эффективная (на тормоз) и индикаторная работа, Дж. */
  brakeWork: number;
  indicatedWork: number;
  /** Угол коленвала, рад; модельное время, с. */
  angle: number;
  time: number;
  /** Воздух и топливо через карбюратор, кг. */
  air: number;
  fuel: number;
}

/** Выход ядра после шага. Давления — Па, температуры — К, если не сказано иное. */
export interface EngineOutputs {
  /** Сколько тиков физики прошло с загрузки ядра. */
  tick: number;
  /** Модельное время с init, с. */
  simTimeSec: number;
  /** Модельное время, прошедшее за последний step, с (0 — тиков не было). */
  stepSimDt: number;
  /** Угол коленвала после шага, градусы 0…360; полный угол с пуска, рад. */
  crankAngleDeg: number;
  totalAngleRad: number;
  rpm: number;
  /** Сглаженные эффективные момент на коленвале (Н·м) и мощность (Вт). */
  torqueNm: number;
  powerW: number;
  /** Индикаторное среднее давление последнего цикла, Па. */
  imepPa: number;
  /** Коэффициент подачи и коэффициент удержания заряда. */
  deliveryRatio: number;
  trappingEfficiency: number;
  /** AFR захваченного заряда в последнем цикле (null — не было). */
  trappedAfr: number | null;
  pCylPa: number;
  pCrankPa: number;
  pIntakePa: number;
  TCylK: number;
  temps: { headK: number; barrelK: number; crownK: number; crankK: number; pipeK: number };
  /** Сглаженный расход топлива через карбюратор, кг/с; топливо в поплавковой камере, кг. */
  fuelFlowKgS: number;
  bowlFuelKg: number;
  /** Число пропусков за окно статистики. */
  misfires: number;
  /** Положение ручки газа 0…1, рычага сцепления 0…1, передача (0 — нейтраль). */
  throttle: number;
  clutchLever: number;
  gear: number;
  seized: boolean;
  rodBroken: boolean;
  totals: EngineTotals;
  /** Рабочий объём, м³; отсечка CDI, об/мин; степень сжатия в картере. */
  displacementM3: number;
  revLimiterRpm: number;
  crankcaseCompressionRatio: number;
}

/** События ядра (с номером тика, на котором замечены — после шага). */
export type EngineEvent =
  | { tick: number; kind: "failure"; part: string; failure: string; title: string; cause: string; rpm: number }
  | { tick: number; kind: "seized" }
  | { tick: number; kind: "unseized" }
  | { tick: number; kind: "rodBroken" }
  | { tick: number; kind: "backfire"; count: number };

/**
 * Необязательное при init: зерно генератора физики (общее у клиента и сервера); условия,
 * водитель и настройки симуляции (не переданы — остаются текущие; в начале — по умолчанию).
 */
export interface EngineInitOptions {
  seed?: number;
  ambient?: Ambient;
  rider?: RiderSetup;
  sim?: SimSettings;
}

export interface EngineCore {
  platform: "yz125" | "yz250f" | "scooter50" | string;
  /** tune: null — оставить текущую настройку (в начале — по умолчанию). */
  init(build: EngineBuildSpec | null, tune: EngineTune | null, wear: WearSnapshot | null, opts?: EngineInitOptions): void;
  /**
   * Сменить настройки на ходу (присланные объекты — целиком; проверяются, ошибка — исключение).
   * Действует с ближайшего тика; во время записи ввода попадает в запись с номером тика.
   * Во время заезда (Э4) не вызывается: настройка — только до старта.
   */
  configure(patch: EngineConfigPatch): void;
  /** Текущие настройки (копия). */
  readSettings(): EngineSettings;
  /** Кадр длительностью dt реального времени, с: внутри — тики 1/240 с. Ввод — на границе первого тика. */
  step(dt: number, inputs?: RiderInputs | null): void;
  readOutputs(): EngineOutputs;
  readWear(): WearSnapshot;
  /** События с прошлого вызова (очередь опустошается). */
  readEvents(): EngineEvent[];
  connectLoad(load: DrivetrainLoad): void;
  /** Прогреть до рабочих температур (стенд, бот на старте) — как кнопка «Прогреть». */
  warmUp(): void;
  /** Запись ввода: начать (с текущего тика) и забрать записанное. */
  startInputRecording(): void;
  stopInputRecording(): RiderInputRecord;
}

export type { Ambient, EngineConfigPatch, EngineSettings, EngineTune, RiderInputs, RiderInputRecord, RiderSetup, SimSettings };
