/**
 * Настройки мотора и условий, которые читает физика (ТЗ 4.5, Э1.5). Только данные (JSON) с
 * версией формата: их хранит мотор (потом — профиль и конфиги, Э1.7, Э9.4), их передают в
 * EngineCore.init / configure, их пишут поля интерфейса. Физика не читает DOM.
 *
 * Четыре объекта — четыре разных владельца:
 *  - EngineTune  — регулировки мотора (едут вместе с мотором);
 *  - Ambient     — условия: воздух и высота (у каждой трассы свои, решение 19, Э4.1в);
 *  - RiderSetup  — водитель (масса, скорость рук);
 *  - SimSettings — настройки симуляции (скорость времени, ускорение нагрева и износа, точность).
 *
 * Поля с пометкой «⚑ деталь» по ТЗ станут деталями (экземплярами со склада), а не настройками.
 * Топливо, смесь масла, пружины YPVS, звёзды, влажность воздуха — придут версией 2 формата
 * вместе со своей физикой (Э2.1а, Э2.6, Э7.5, Э4.1в): сейчас физика их не читает.
 *
 * Файл — чистые данные: ни DOM, ни модулей физики.
 */

/** Карбюратор (2Т: PWK38S; TMX38 — Э2.1а). Номера жиклёров — по Mikuni/Keihin (сотые мм). */
export interface CarbTune {
  /** Винт ХХ (упор золотника), обороты от упора. */
  idleScrewTurns: number;
  /** Винт качества (воздушный), обороты от закрытого. */
  airScrewTurns: number;
  /** ⚑ деталь (Э3.3): жиклёр ХХ, номер. */
  pilotJet: number;
  /** ⚑ деталь (Э3.3): главный жиклёр, номер. */
  mainJet: number;
  /** ⚑ деталь (Э3.3): главный воздушный жиклёр, номер. */
  mainAirJet: number;
  /** ⚑ деталь (Э3.3): жиклёр power jet, номер (0 — заглушен). */
  powerJet: number;
  /** Положение клипсы иглы, 1 (верх, беднее) … 5. */
  needleClip: number;
  /** ⚑ деталь (игла, Э3.3): диаметр прямого участка, мм. */
  needleDMm: number;
  /** ⚑ деталь (игла, Э3.3): конус, градусы на сторону. */
  needleTaperDeg: number;
  /** ⚑ деталь (золотник, Э3.3): срез золотника, номер (×0.5 мм). */
  cutaway: number;
  /** Высота поплавка, мм. */
  floatHeightMm: number;
}

/** Зажигание (CDI). */
export interface IgnitionTune {
  /** Опережение, ° до ВМТ, в точках IGNITION_MAP_RPM (линейно между ними). */
  mapDeg: number[];
  /** Отсечка CDI. */
  revLimiterOn: boolean;
  revLimiterRpm: number;
}

/** Зазоры при сборке (ТЗ 4.5). */
export interface AssemblyTune {
  /** ⚑ замер щупом при сборке (Э2.9), свойство пары поршень–цилиндр (Э1.6): зазор поршня, мм. */
  pistonClearanceMm: number;
  /** ⚑ замер при сборке (Э2.9): зазор в замке кольца, мм. */
  ringEndGapMm: number;
}

export interface EngineTune {
  v: 1;
  carb: CarbTune;
  ignition: IgnitionTune;
  assembly: AssemblyTune;
  /** ⚑ деталь (оборудование): стоит электростартер. На YZ125 2006 его нет (Э2.1а). */
  electricStarter: boolean;
}

/** Условия: воздух. Давление — из высоты по стандартной атмосфере (thermal.js). */
export interface Ambient {
  v: 1;
  /** Температура воздуха, °C. */
  tempC: number;
  /** Высота над уровнем моря, м. */
  altitudeM: number;
}

/**
 * Водитель. Масса едет с мотоциклом на роликах стенда; скорости рук — как быстро ходят ручка
 * газа и рычаг сцепления от клавиш. throttleRate / clutchRate станут профилем водителя-бота (Э4.3).
 */
export interface RiderSetup {
  v: 1;
  /** Масса гонщика, кг. */
  massKg: number;
  /** Скорость ручки газа: положение ползунка 0…100 (0.35…9.1 оборота ручки в секунду, controls.ts). */
  throttleRate: number;
  /** Скорость рычага сцепления: положение ползунка 0…100 (drivetrain.js). */
  clutchRate: number;
}

/**
 * Настройки симуляции — не мотор, но результат меняют.
 * simplifiedPhysics: упрощённая модель (крупнее шаг газовой модели, грубее сетка трубы, без
 * трансмиссии) — мотор считается иначе. Официальные прогоны (гонка, рекорды, стенд для продажи
 * конфига, сервер) — всегда полная точность; упрощённая — только для локального просмотра
 * (журнал решений, 2026-12-04; расхождение на стенде — ТЗ, Э1.5).
 */
export interface SimSettings {
  v: 1;
  /** Скорость времени: положение ползунка 0…100 (100 — реальное время, логарифмически). */
  timeScale: number;
  /** Ускорение тепловых процессов, ×1…×10. */
  thermalAccel: number;
  /** Ускорение износа: положение ползунка 0…30 (×1…×1000 логарифмически, wear.js). */
  wearAccel: number;
  simplifiedPhysics: boolean;
}

/** Всё, что ядро берёт из настроек, — одним объектом (хранится вместе). */
export interface EngineSettings {
  tune: EngineTune;
  ambient: Ambient;
  rider: RiderSetup;
  sim: SimSettings;
}

/** Изменение настроек на ходу (EngineCore.configure): объекты целиком, отсутствующие — без изменений. */
export type EngineConfigPatch = Partial<EngineSettings>;

/* ───────────── Карта зажигания ───────────── */

/** Точки карты по оборотам, об/мин. */
export const IGNITION_MAP_RPM: readonly number[] = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000];

// По умолчанию — снято с модели на стенде (максимум момента с запасом 3–5° до детонации):
// прокрутка кикстартером — 8° (раньше — обратный удар), холостой ход ≈15° (разбавленный
// заряд горит медленно), 2–3 тыс. под нагрузкой — 10–14° (детонация на малых оборотах),
// средние — 12–14°, верх — 15–18° (угол сгорания растёт с оборотами).
export const DEFAULT_IGNITION_MAP: readonly number[] = [8, 18, 14, 10, 12, 14, 12, 12, 15, 15, 15, 16, 18];

// Отрицательный угол — искра ПОСЛЕ ВМТ (так глубоко запаздывать никто не настраивает,
// но мотор должен честно показать, что из этого выходит).
export const IGNITION_MAP_MIN_DEG = -20;
export const IGNITION_MAP_MAX_DEG = 50;

export function clampIgnitionDeg(v: number): number {
  return Math.max(IGNITION_MAP_MIN_DEG, Math.min(IGNITION_MAP_MAX_DEG, v));
}

/* ───────────── Проверка формата ───────────── */

type Obj = Record<string, unknown>;

function obj(x: unknown, what: string): Obj {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error(`${what}: ожидался объект`);
  return x as Obj;
}

function num(o: Obj, k: string, what: string): number {
  const v = o[k];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what}.${k}: ожидалось число, получено ${JSON.stringify(v)}`);
  return v;
}

function bool(o: Obj, k: string, what: string): boolean {
  const v = o[k];
  if (typeof v !== "boolean") throw new Error(`${what}.${k}: ожидалось true/false, получено ${JSON.stringify(v)}`);
  return v;
}

function version(o: Obj, what: string): number {
  const v = o.v;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new Error(`${what}: нет версии формата (v)`);
  return v;
}

/** Числа объекта по списку ключей. */
function nums<K extends string>(o: Obj, keys: readonly K[], what: string): Record<K, number> {
  const out = {} as Record<K, number>;
  for (const k of keys) out[k] = num(o, k, what);
  return out;
}

const CARB_KEYS = ["idleScrewTurns", "airScrewTurns", "pilotJet", "mainJet", "mainAirJet", "powerJet", "needleClip", "needleDMm", "needleTaperDeg", "cutaway", "floatHeightMm"] as const;

/**
 * EngineTune из JSON любой известной версии → текущая версия (копия). Ошибка формата — исключение
 * с понятным текстом (молча не сбрасываем: настройка мотора — это деньги и часы игрока).
 * Пределы значений не проверяются: «физически невозможное» физика ограничивает сама, остальное —
 * ошибка настройки, которая проявится на моторе (CLAUDE.md).
 */
export function migrateEngineTune(raw: unknown): EngineTune {
  const o = obj(raw, "EngineTune");
  const v = version(o, "EngineTune");
  if (v !== 1) throw new Error(`EngineTune: версия ${v} новее этой программы`);
  const carb = obj(o.carb, "EngineTune.carb");
  const ign = obj(o.ignition, "EngineTune.ignition");
  const asm = obj(o.assembly, "EngineTune.assembly");
  const map = ign.mapDeg;
  if (!Array.isArray(map) || map.length !== IGNITION_MAP_RPM.length || !map.every((x) => typeof x === "number" && Number.isFinite(x))) {
    throw new Error(`EngineTune.ignition.mapDeg: ожидалось ${IGNITION_MAP_RPM.length} чисел`);
  }
  return {
    v: 1,
    carb: nums(carb, CARB_KEYS, "EngineTune.carb"),
    ignition: { mapDeg: map.slice() as number[], revLimiterOn: bool(ign, "revLimiterOn", "EngineTune.ignition"), revLimiterRpm: num(ign, "revLimiterRpm", "EngineTune.ignition") },
    assembly: nums(asm, ["pistonClearanceMm", "ringEndGapMm"] as const, "EngineTune.assembly"),
    electricStarter: bool(o, "electricStarter", "EngineTune")
  };
}

export function migrateAmbient(raw: unknown): Ambient {
  const o = obj(raw, "Ambient");
  const v = version(o, "Ambient");
  if (v !== 1) throw new Error(`Ambient: версия ${v} новее этой программы`);
  return { v: 1, ...nums(o, ["tempC", "altitudeM"] as const, "Ambient") };
}

export function migrateRiderSetup(raw: unknown): RiderSetup {
  const o = obj(raw, "RiderSetup");
  const v = version(o, "RiderSetup");
  if (v !== 1) throw new Error(`RiderSetup: версия ${v} новее этой программы`);
  return { v: 1, ...nums(o, ["massKg", "throttleRate", "clutchRate"] as const, "RiderSetup") };
}

export function migrateSimSettings(raw: unknown): SimSettings {
  const o = obj(raw, "SimSettings");
  const v = version(o, "SimSettings");
  if (v !== 1) throw new Error(`SimSettings: версия ${v} новее этой программы`);
  return { v: 1, ...nums(o, ["timeScale", "thermalAccel", "wearAccel"] as const, "SimSettings"), simplifiedPhysics: bool(o, "simplifiedPhysics", "SimSettings") };
}

/** Изменение настроек: каждый присланный объект проверяется и копируется. */
export function migrateConfigPatch(raw: unknown): EngineConfigPatch {
  const o = obj(raw, "EngineConfigPatch");
  const out: EngineConfigPatch = {};
  if (o.tune != null) out.tune = migrateEngineTune(o.tune);
  if (o.ambient != null) out.ambient = migrateAmbient(o.ambient);
  if (o.rider != null) out.rider = migrateRiderSetup(o.rider);
  if (o.sim != null) out.sim = migrateSimSettings(o.sim);
  return out;
}

export function migrateEngineSettings(raw: unknown): EngineSettings {
  const o = obj(raw, "EngineSettings");
  return { tune: migrateEngineTune(o.tune), ambient: migrateAmbient(o.ambient), rider: migrateRiderSetup(o.rider), sim: migrateSimSettings(o.sim) };
}

export function cloneEngineSettings(s: EngineSettings): EngineSettings {
  return JSON.parse(JSON.stringify(s)) as EngineSettings;
}
