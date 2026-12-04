import type { AnyPartDef, PartDef, PartKind, PistonAlloy, Selection, SlotId, LinerKind } from "./part-types.ts";

/**
 * Каталог деталей 2Т (семейство YZ125: Ø54 × 54.5 мм, 124.9 см³).
 *
 * Штатные детали повторяют прежние константы физики число в число — собранный из них мотор
 * работает так же, как до появления каталога (это проверяет npm test). Остальные детали
 * отличаются железом: массой и жёсткостью лепестков, массой и формой щёк коленвала, материалом
 * гильзы и поршня, площадью рёбер, калильным числом свечи.
 */

/** Материалы: коэффициенты линейного расширения, 1/К. */
const MATERIALS = {
  bore: {
    nikasil: 22e-6, // алюминиевый цилиндр с никасилом
    iron: 11e-6     // чугунная гильза
  } as Record<LinerKind, number>,
  /** Днище и юбка поршня. */
  piston: {
    "4032": { crown: 19.5e-6, skirt: 19.5e-6 },       // заэвтектический силумин, литьё
    "4032-strut": { crown: 19.5e-6, skirt: 15e-6 },   // литьё со стальными вставками в юбке
    "2618": { crown: 22.3e-6, skirt: 22.3e-6 }        // ковкий сплав без кремния: прочнее горячим, но расширяется сильнее
  } as Record<PistonAlloy, { crown: number; skirt: number }>
};

const PARTS_2T: AnyPartDef[] = [
  // ───────────── картер ─────────────
  {
    id: "yz125-case-r", kind: "caseRight", family: "yz125", stock: true,
    name: "Правая половина картера (штатная)", short: "Картер П",
    desc: "Литьё из алюминиевого сплава: камера коленвала, гнездо правого коренного подшипника, половина впускного окна под лепестковый клапан.",
    effect: "Объём камеры коленвала задаёт степень сжатия в картере вместе с коленвалом.",
    price: 180, massKg: 1.6, phys: { intake: "reed" }, wearIds: []
  },
  {
    id: "yz125-case-l", kind: "caseLeft", family: "yz125", stock: true,
    name: "Левая половина картера (штатная)", short: "Картер Л",
    desc: "Основная половина: в ней стоит коленвал при разборке, гнездо левого коренного подшипника, посадка статора магнето.",
    effect: "Без неё не на что поставить коленвал.",
    price: 210, massKg: 1.9, phys: { intake: "reed" }, wearIds: []
  },
  {
    id: "case-gasket-05", kind: "caseGasket", family: "yz125", stock: true,
    name: "Прокладка разъёма картера 0.5 мм", short: "Прокладка",
    desc: "Бумажная прокладка с пропиткой между половинами картера.",
    effect: "Без неё разъём металл по металлу пропускает воздух в картер: смесь беднеет, сжатие в картере падает.",
    price: 6, massKg: 0.005, phys: { thicknessMm: 0.5 }, wearIds: []
  },
  {
    id: "main-6205-c3", kind: "mainBearing", family: "yz125", stock: true,
    name: "Коренной подшипник 25×52, зазор C3", short: "Подшипник",
    desc: "Шариковый подшипник коленвала с увеличенным зазором C3 (под нагрев).",
    effect: "Без подшипника вал не встанет в картер.",
    price: 22, massKg: 0.13, phys: { innerMm: 25, outerMm: 52 }, wearIds: ["main"]
  },
  {
    id: "seal-25-40", kind: "crankSeal", family: "yz125", stock: true,
    name: "Сальник коленвала 25×40×7", short: "Сальник",
    desc: "Резиновый сальник с пружиной: отделяет картер (там рабочее давление) от атмосферы.",
    effect: "Без сальника картер сообщается с атмосферой через подшипник: подсос воздуха, бедная смесь.",
    price: 8, massKg: 0.01, phys: { shaftMm: 25 }, wearIds: ["seals"]
  },

  // ───────────── коленвал и шатун ─────────────
  {
    id: "crank-stock", kind: "crank", family: "yz125", stock: true,
    name: "Коленвал штатный", short: "Коленвал",
    desc: "Две стальные щёки Ø112 мм с облегчениями, ход 54.5 мм, шейки Ø25 мм. Вместе с ротором магнето — 0.0042 кг·м².",
    effect: "Золотая середина: держит холостой ход и не мешает раскрутке.",
    price: 260, massKg: 2.45,
    phys: { strokeMm: 54.5, journalMm: 25, inertiaKgM2: 0.0042, webRadiusM: 0.056, webThickPerBore: 0.36, webGapM: 0.0027, webFillFrac: 1 },
    wearIds: ["bigEnd"]
  },
  {
    id: "crank-light", kind: "crank", family: "yz125",
    name: "Коленвал облегчённый", short: "Вал лёгкий",
    desc: "Щёки с большими облегчающими окнами: инерция 0.0035 кг·м² (−17 %).",
    effect: "Мотор быстрее набирает обороты, но легче глохнет на низах и при сбросе газа. Окна в щёках увеличивают объём картера — сжатие в картере ниже.",
    price: 340, massKg: 2.2,
    phys: { strokeMm: 54.5, journalMm: 25, inertiaKgM2: 0.0035, webRadiusM: 0.056, webThickPerBore: 0.36, webGapM: 0.0027, webFillFrac: 0.88 },
    wearIds: ["bigEnd"]
  },
  {
    id: "crank-stuffed", kind: "crank", family: "yz125",
    name: "Коленвал с полными щёками", short: "Вал полный",
    desc: "Щёки толще (0.40 Ø цилиндра), без окон и ближе к стенке картера (зазор 1.8 мм): меньше свободного объёма. Инерция 0.0046 кг·м².",
    effect: "Выше сжатие в картере — сильнее продувка на верхах; мотор ровнее держит обороты, но раскручивается медленнее.",
    price: 320, massKg: 2.75,
    phys: { strokeMm: 54.5, journalMm: 25, inertiaKgM2: 0.0046, webRadiusM: 0.056, webThickPerBore: 0.40, webGapM: 0.0018, webFillFrac: 1 },
    wearIds: ["bigEnd"]
  },
  {
    id: "rod-stock", kind: "rod", family: "yz125", stock: true,
    name: "Шатун штатный 110 мм", short: "Шатун",
    desc: "Стальной двутавровый шатун, игольчатые подшипники в обеих головках.",
    effect: "Держит до ≈13 500 об/мин без усталости.",
    price: 120, massKg: 0.14, phys: { lengthMm: 110, safeRpm: 13500 }, wearIds: ["rod", "smallEnd", "bigEnd"]
  },
  {
    id: "rod-forged", kind: "rod", family: "yz125",
    name: "Шатун кованый, H-сечение", short: "Шатун H",
    desc: "Кованый шатун из хромоникелевой стали с H-сечением стержня.",
    effect: "Предел выносливости выше: без усталости до ≈14 300 об/мин — перекрут прощает дольше.",
    price: 230, massKg: 0.15, phys: { lengthMm: 110, safeRpm: 14300 }, wearIds: ["rod", "smallEnd", "bigEnd"]
  },

  // ───────────── поршень, цилиндр, головка ─────────────
  {
    id: "piston-cast", kind: "piston", family: "yz125", stock: true,
    name: "Поршень литой 4032 с кольцом", short: "Поршень",
    desc: "Литой поршень из заэвтектического силумина (Al-Si 12 %), одно кольцо, палец Ø15.",
    effect: "Малое расширение: штатный холодный зазор 0.045 мм в никасиловом цилиндре.",
    price: 95, massKg: 0.12, phys: { boreMm: 54, alloy: "4032", crownMeltK: 830, clearanceMm: 0.045 }, wearIds: ["piston", "ring"]
  },
  {
    id: "piston-strut", kind: "piston", family: "yz125",
    name: "Поршень литой со стальными вставками", short: "Поршень ст.",
    desc: "Литьё 4032 со стальными пластинами в юбке: юбка расширяется как чугун (15·10⁻⁶ 1/К).",
    effect: "Ставят в цилиндр с чугунной гильзой: зазор при прогреве почти не уменьшается.",
    price: 110, massKg: 0.13, phys: { boreMm: 54, alloy: "4032-strut", crownMeltK: 830, clearanceMm: 0.08 }, wearIds: ["piston", "ring"]
  },
  {
    id: "piston-forged", kind: "piston", family: "yz125",
    name: "Поршень кованый 2618", short: "Поршень ков.",
    desc: "Кованый поршень из сплава 2618 без кремния: прочнее при нагреве, днище выдерживает на ≈20 К больше.",
    effect: "Расширяется сильнее литого — нужен больший холодный зазор (≈0.07 мм), иначе на прогреве клинит.",
    price: 190, massKg: 0.115, phys: { boreMm: 54, alloy: "2618", crownMeltK: 850, clearanceMm: 0.07 }, wearIds: ["piston", "ring"]
  },
  {
    id: "cyl-nikasil", kind: "cylinder", family: "yz125", stock: true,
    name: "Цилиндр с никасилом", short: "Цилиндр",
    desc: "Алюминиевый цилиндр воздушного охлаждения, зеркало — никель-карбид кремния. Пять перепускных окон, выпуск ±45°.",
    effect: "Лёгкий, хорошо отдаёт тепло, расширяется вместе с поршнем.",
    price: 420, massKg: 1.1, phys: { boreMm: 54, strokeMm: 54.5, liner: "nikasil", heatCapJK: 1.1 * 900, coolAreaM2: 0.26 }, wearIds: ["cylinder"]
  },
  {
    id: "cyl-iron", kind: "cylinder", family: "yz125",
    name: "Цилиндр с чугунной гильзой", short: "Цил. чугун",
    desc: "Тот же цилиндр с запрессованной чугунной гильзой: +0.55 кг, гильзу можно расточить в ремонтный размер.",
    effect: "Чугун расширяется вдвое меньше алюминия, а через стык гильзы тепло уходит хуже: литому поршню нужен зазор ≈0.12 мм, поршню со вставками — ≈0.08 мм.",
    price: 260, massKg: 1.65, phys: { boreMm: 54, strokeMm: 54.5, liner: "iron", heatCapJK: 1.1 * 900 + 0.55 * 460, coolAreaM2: 0.26 }, wearIds: ["cylinder"]
  },
  {
    id: "head-stock", kind: "head", family: "yz125", stock: true,
    name: "ГБЦ штатная", short: "ГБЦ",
    desc: "Литая головка воздушного охлаждения с вытеснителем и центральной свечой M14.",
    effect: "Площадь рёбер 0.12 м² (с учётом их КПД).",
    price: 160, massKg: 0.55, phys: { heatCapJK: 0.55 * 900, coolAreaM2: 0.12 }, wearIds: []
  },
  {
    id: "head-finned", kind: "head", family: "yz125",
    name: "ГБЦ с развитым оребрением", short: "ГБЦ рёбра",
    desc: "Фрезерованная головка: рёбра выше и чаще, площадь 0.15 м², масса 0.63 кг.",
    effect: "Головка и днище холоднее на полном газу — дальше до детонации и калильного зажигания; прогревается дольше.",
    price: 240, massKg: 0.63, phys: { heatCapJK: 0.63 * 900, coolAreaM2: 0.15 }, wearIds: []
  },
  {
    id: "plug-9", kind: "plug", family: "yz125", stock: true,
    name: "Свеча, калильное число 9", short: "Свеча 9",
    desc: "Штатная свеча M14×1.25, вылет 19 мм.",
    effect: "Тепловой конус самоочищается на нагрузке и не перегревается на полном газу.",
    price: 9, massKg: 0.045, phys: { heatRange: 9, tipOffsetK: 0 }, wearIds: ["plug"]
  },
  {
    id: "plug-8", kind: "plug", family: "yz125",
    name: "Свеча, калильное число 8 (горячее)", short: "Свеча 8",
    desc: "Длиннее тепловой конус — хуже отводит тепло: на той же нагрузке на ≈70 К горячее.",
    effect: "Меньше нагара на холостых и в городе, но на полном газу раньше калильное зажигание.",
    price: 9, massKg: 0.045, phys: { heatRange: 8, tipOffsetK: 70 }, wearIds: ["plug"]
  },
  {
    id: "plug-10", kind: "plug", family: "yz125",
    name: "Свеча, калильное число 10 (холоднее)", short: "Свеча 10",
    desc: "Короткий тепловой конус — на ≈70 К холоднее штатной.",
    effect: "Не перегревается на долгом полном газу, но на холостых быстрее покрывается нагаром.",
    price: 10, massKg: 0.045, phys: { heatRange: 10, tipOffsetK: -70 }, wearIds: ["plug"]
  },

  // ───────────── впуск ─────────────
  {
    id: "reed-6-glass", kind: "reed", family: "yz125", stock: true,
    name: "Лепестковый клапан 6 лепестков, стеклотекстолит", short: "Лепестки",
    desc: "Корпус-«домик» с шестью лепестками из стеклотекстолита, проходное сечение 8.5 см².",
    effect: "Собственная частота лепестка ≈440 Гц: закрываются вовремя до ≈11 000 об/мин.",
    price: 70, massKg: 0.15,
    phys: { petals: 6, stiffness: 0.5, massFactor: 1, zeta: 0.18, preloadFactor: 1, maxAreaM2: 8.5e-4 }, wearIds: ["reed"]
  },
  {
    id: "reed-6-carbon", kind: "reed", family: "yz125",
    name: "Лепестковый клапан 6 лепестков, карбон", short: "Лепестки C",
    desc: "Карбоновые лепестки: на 38 % легче и немного жёстче стеклотекстолитовых.",
    effect: "Частота выше (≈590 Гц): лёгкий лепесток точнее следует за давлением и закрывается раньше — меньше смеси выбрасывает обратно. Прибавка небольшая, заметнее всего на 7000–8000 об/мин.",
    price: 130, massKg: 0.14,
    phys: { petals: 6, stiffness: 0.55, massFactor: 0.62, zeta: 0.22, preloadFactor: 1, maxAreaM2: 8.5e-4 }, wearIds: ["reed"]
  },
  {
    id: "reed-6-dual", kind: "reed", family: "yz125",
    name: "Лепестковый клапан двухступенчатый", short: "Лепестки 2ст",
    desc: "Тонкий лепесток поверх толстого: первая ступень открывается от малого разрежения, натяг вдвое меньше.",
    effect: "Наполнение на низах и средних лучше, но на верхах тяжёлый пакет не успевает закрываться.",
    price: 150, massKg: 0.16,
    phys: { petals: 6, stiffness: 0.36, massFactor: 1.12, zeta: 0.3, preloadFactor: 0.5, maxAreaM2: 8.9e-4 }, wearIds: ["reed"]
  },
  {
    id: "reed-4-enduro", kind: "reed", family: "yz125",
    name: "Лепестковый клапан 4 лепестка", short: "Лепестки 4",
    desc: "Узкий корпус с четырьмя лепестками: проходное сечение 6.2 см².",
    effect: "Скорость потока выше — смесь лучше держится на низах, но на верхах сечения не хватает.",
    price: 60, massKg: 0.13,
    phys: { petals: 4, stiffness: 0.42, massFactor: 1, zeta: 0.2, preloadFactor: 1, maxAreaM2: 6.2e-4 }, wearIds: ["reed"]
  },

  // ───────────── выпуск ─────────────
  {
    id: "pipe-stock", kind: "pipe", family: "yz125", stock: true,
    name: "Резонатор штатный", short: "Труба",
    desc: "Стальная расширительная камера ≈1.9 кг. Профиль — в редакторе резонатора.",
    effect: "Волна разрежения вытягивает выхлоп, отражённая волна давления заталкивает смесь обратно в цилиндр.",
    price: 300, massKg: 1.9, phys: {}, wearIds: []
  }
];

/** Место → вид детали. */
const SLOT_KIND: Record<SlotId, PartKind> = {
  pipe: "pipe", plug: "plug", head: "head", cylinder: "cylinder", piston: "piston", reed: "reed",
  caseHalf: "caseRight", caseLeft: "caseLeft", caseGasket: "caseGasket",
  crank: "crank", rod: "rod",
  bearingL: "mainBearing", bearingR: "mainBearing", sealL: "crankSeal", sealR: "crankSeal"
};

const SLOT_IDS = Object.keys(SLOT_KIND) as SlotId[];

const PART_BY_ID: Record<string, AnyPartDef> = Object.fromEntries(PARTS_2T.map((p) => [p.id, p]));

function getStockPart(kind: PartKind): AnyPartDef {
  const p = PARTS_2T.find((d) => d.kind === kind && d.stock);
  if (!p) throw new Error(`Каталог 2Т: нет штатной детали вида «${kind}»`);
  return p;
}

/** Штатный набор: на каждом месте — штатная деталь. */
const STOCK_SELECTION_2T = Object.fromEntries(SLOT_IDS.map((s) => [s, getStockPart(SLOT_KIND[s]).id])) as Selection;

/** Детали, которые можно поставить на место slot. */
function getPartsForSlot(slot: SlotId): AnyPartDef[] {
  const kind = SLOT_KIND[slot];
  return PARTS_2T.filter((p) => p.kind === kind);
}

function getPart(id: string): AnyPartDef | null {
  return PART_BY_ID[id] || null;
}

function getPartOfKind<K extends PartKind>(id: string, kind: K): PartDef<K> {
  const p = PART_BY_ID[id];
  if (!p || p.kind !== kind) throw new Error(`Каталог 2Т: «${id}» — не деталь вида «${kind}»`);
  return p as unknown as PartDef<K>;
}

export { MATERIALS, PARTS_2T, PART_BY_ID, SLOT_IDS, SLOT_KIND, STOCK_SELECTION_2T, getPart, getPartOfKind, getPartsForSlot, getStockPart };
