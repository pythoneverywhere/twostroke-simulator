/**
 * Детали двигателя как данные.
 *
 * Деталь не даёт «+N % мощности»: она описывает железо — размеры, материал, массу, жёсткость, —
 * а мощность, температуры и поломки считает физика. Сборщик (build-2t.ts) превращает набор
 * деталей в параметры физики (EngineBuild) и проверяет, встанут ли детали друг к другу.
 *
 * Места (слоты) — это места на двигателе: у коренных подшипников и сальников их по два
 * (левый и правый), а вид детали (kind) один.
 */

/** Место на двигателе (совпадает с id детали в разборке, engine-assembly.js). */
export type SlotId =
  | "pipe" | "plug" | "head" | "cylinder" | "piston" | "reed"
  | "caseHalf" | "caseLeft" | "caseGasket"
  | "crank" | "rod"
  | "bearingL" | "bearingR" | "sealL" | "sealR";

/** Вид детали: что можно поставить на место. */
export type PartKind =
  | "pipe" | "plug" | "head" | "cylinder" | "piston" | "reed"
  | "caseRight" | "caseLeft" | "caseGasket"
  | "crank" | "rod" | "mainBearing" | "crankSeal";

export type LinerKind = "nikasil" | "iron";
export type PistonAlloy = "4032" | "4032-strut" | "2618";

/** Физические параметры по видам деталей (единицы СИ, если в имени не сказано иное). */
export interface PartPhysMap {
  pipe: Record<string, never>;
  plug: {
    /** Калильное число (чем больше, тем «холоднее» свеча). */
    heatRange: number;
    /** Насколько тепловой конус горячее/холоднее штатной свечи при той же нагрузке, К. */
    tipOffsetK: number;
  };
  head: {
    /** Теплоёмкость головки (масса × удельная теплоёмкость), Дж/К. */
    heatCapJK: number;
    /** Эффективная площадь рёбер (с учётом их КПД), м². */
    coolAreaM2: number;
  };
  cylinder: {
    boreMm: number;
    strokeMm: number;
    liner: LinerKind;
    heatCapJK: number;
    coolAreaM2: number;
  };
  piston: {
    boreMm: number;
    alloy: PistonAlloy;
    /** Температура днища, выше которой начинается прогар, К. */
    crownMeltK: number;
    /** Рекомендуемый холодный зазор юбки, мм (для подсказки; зазор задаётся при сборке). */
    clearanceMm: number;
  };
  reed: {
    petals: number;
    /** Жёсткость пакета 0…1 (как прежний «средний» лепесток = 0.5). */
    stiffness: number;
    /** Масса лепестка относительно штатного: собственная частота ∝ 1/√массы. */
    massFactor: number;
    /** Демпфирование колебаний лепестка (доля критического). */
    zeta: number;
    /** Предварительный натяг относительно штатного (двухступенчатые прилегают мягче). */
    preloadFactor: number;
    /** Проходное сечение пакета при полном открытии, м². */
    maxAreaM2: number;
  };
  caseRight: { intake: "reed" };
  caseLeft: { intake: "reed" };
  caseGasket: { thicknessMm: number };
  crank: {
    strokeMm: number;
    /** Диаметр коренных шеек, мм. */
    journalMm: number;
    /** Момент инерции вращающихся частей на оси коленвала (щёки, шейки, ротор магнето), кг·м². */
    inertiaKgM2: number;
    /** Радиус щеки, м; толщина щеки в долях диаметра цилиндра; радиальный зазор щека — картер, м. */
    webRadiusM: number;
    webThickPerBore: number;
    webGapM: number;
    /** Доля полного диска, занятая металлом щеки (облегчающие окна её уменьшают). */
    webFillFrac: number;
  };
  rod: {
    lengthMm: number;
    /** Обороты, ниже которых шатун держит инерционную нагрузку неограниченно (при штатном ходе). */
    safeRpm: number;
  };
  mainBearing: { innerMm: number; outerMm: number };
  crankSeal: { shaftMm: number };
}

/** Деталь каталога. */
export interface PartDef<K extends PartKind = PartKind> {
  id: string;
  kind: K;
  /** Семейство моторов, к которому подходит деталь. */
  family: "yz125";
  name: string;
  /** Коротко — для верстака. */
  short: string;
  /** Что это за деталь. */
  desc: string;
  /** Что она меняет в работе мотора (словами — сами числа считает физика). */
  effect: string;
  /** Цена в игровых деньгах (магазин появится позже). */
  price: number;
  massKg: number;
  stock?: boolean;
  phys: PartPhysMap[K];
  /**
   * Узлы износа (wear.js), которые живут в этой детали: при снятии их состояние уходит с
   * экземпляром детали на склад, при установке — берётся из экземпляра (Э1.6, game/inventory.ts).
   * Один узел — у одного вида деталей (bigEnd — у шатуна: ремкомплект шатуна = шатун, палец и
   * подшипник нижней головки); main и seals — у двух мест (левое и правое).
   */
  wearIds: string[];
}

export type AnyPartDef = { [K in PartKind]: PartDef<K> }[PartKind];

/** Какие детали стоят по местам. */
export type Selection = Record<SlotId, string>;

/** Замечание сборщика: error — так не собрать, warn — соберётся, но с последствиями. */
export interface BuildIssue {
  level: "error" | "warn";
  slots: SlotId[];
  text: string;
}

/** Параметры физики, которые задают детали (читают gas-model.js, thermal.js, wear.js). */
export interface EngineBuild {
  crankInertiaKgM2: number;
  webRadiusM: number;
  webThickPerBore: number;
  webGapM: number;
  webFillFrac: number;
  rodSafeRpm: number;
  reed: PartPhysMap["reed"];
  liner: LinerKind;
  barrelHeatCapJK: number;
  barrelCoolAreaM2: number;
  headHeatCapJK: number;
  headCoolAreaM2: number;
  pistonAlloy: PistonAlloy;
  crownMeltK: number;
  recommendedClearanceMm: number;
  plugHeatRange: number;
  plugTipOffsetK: number;
  /** Масса деталей из каталога, кг. */
  massKg: number;
}
