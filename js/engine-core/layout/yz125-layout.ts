/**
 * Компоновка мотора YZ125 в миллиметрах — единый источник для всех ракурсов (js/app/views/).
 *
 * Мотор собран из трёх видов простых тел, поэтому любой ракурс получается проекцией, а не
 * отдельным рисунком:
 *  - prism — плоский контур (боковая проекция) с толщиной вдоль оси коленвала: половины
 *    картера, крышки, цилиндр, головка, рычаги, вилки;
 *  - disc  — круг на валу (z0..z1): шестерни (с зубьями), диски, подшипники, звёзды, маховик,
 *    сами валы;
 *  - tube  — труба по пространственной ломаной с переменным радиусом: резонатор, шланги, цепь.
 *
 * Оси (мм, начало — ось коленвала на плоскости разъёма картера):
 *   x — вперёд по ходу мотоцикла, y — вниз, z — вправо (к правой крышке со сцеплением).
 * Вид справа — это плоскость рисунка разреза (x вправо, y вниз), z смотрит на зрителя.
 *
 * Размеры — по YZ125 (54×54.5 мм, первичка 19/64 модуль 2, вторичка 13 зубьев цепи 520,
 * шестерни КПП по числу зубьев штатного ряда). Межосевые и вылеты по оси взяты так, чтобы
 * пары шестерён зацеплялись на общем межосевом (модуль каждой пары = 2·C/(z1+z2)), а детали
 * не пересекались.
 */

type Mat = "alu" | "aluDark" | "machined" | "steel" | "gear" | "gearActive" | "brass" | "rubber" | "plastic" | "pipe" | "chain" | "fiber" | "magnet" | "coolant";

type ShaftId = "crank" | "main" | "counter" | "drum" | "shift" | "kick" | "pump" | "balancer";

/** Узел мотора: по ним идёт разборка по подсборкам и подсветка в ракурсах. */
type GroupId = "case" | "top" | "crank" | "clutch" | "gearbox" | "shift" | "ignition" | "kick" | "cooling" | "exhaust" | "intake";

interface PartBase {
  id: string;
  name: string;
  group: GroupId;
  mat: Mat;
  /** Деталь разборки (engine-assembly.js): без неё деталь не рисуется. */
  asm?: string;
  /** Наружная деталь: в «рентгене» становится прозрачной. */
  outer?: boolean;
}

interface PrismPart extends PartBase {
  kind: "prism";
  /** Контур в плоскости x–y, мм. */
  poly: Array<[number, number]>;
  /** Отверстия в контуре (окружности), мм. */
  holes?: Array<{ x: number; y: number; r: number }>;
  z0: number;
  z1: number;
}

interface DiscPart extends PartBase {
  kind: "disc";
  shaft: ShaftId;
  r: number;
  /** Внутренний радиус (кольцо); 0 — сплошной. */
  rIn?: number;
  z0: number;
  z1: number;
  /** Число зубьев (шестерня, звезда). */
  teeth?: number;
  /** Модуль зуба, мм (высота зуба ≈ 2.25·m). */
  module?: number;
  /** Передача КПП, к которой относится шестерня (1..6), и вал пары. */
  gear?: number;
  /** Подвижная шестерня с кулачками (её двигает вилка). */
  slider?: boolean;
  /** Отверстия облегчения / спицы на торце (для рисунка); < 0 — шарики подшипника. */
  spokes?: number;
  /** Свой центр вместо оси вала (болты, опоры), мм. */
  at?: { x: number; y: number };
}

interface TubePart extends PartBase {
  kind: "tube";
  /** Точки [x, y, z, r], мм. */
  pts: Array<[number, number, number, number]>;
}

type LayoutPart = PrismPart | DiscPart | TubePart;

// ───────────────────────── валы ─────────────────────────

const DEG = Math.PI / 180;
/** Наклон цилиндра вперёд (как у разреза, transmission-render.js). */
const CYLINDER_TILT_DEG = 25;

/** Межосевое первичного и вторичного валов КПП, мм. */
const GEARBOX_CENTER_MM = 62;
/** Первичная передача: шестерня коленвала и ведомая шестерня корзины, модуль 2. */
const PRIMARY = { drive: 19, driven: 64, module: 2 };
/** Звёзды: ведущая на вторичном валу, ведомая на колесе, цепь 520 (шаг 15.875 мм). */
const FINAL = { front: 13, rear: 48, pitchMm: 15.875 };
/**
 * Ряд КПП YZ125: [зубья на первичном, зубья на вторичном] для 1..6-й. Передаточное
 * число ступени = вторичный / первичный (drivetrain.js берёт его отсюда).
 */
const GEAR_TEETH: ReadonlyArray<readonly [number, number]> = [[13, 31], [16, 29], [19, 28], [18, 23], [23, 26], [21, 21]];

const SHAFTS: Record<ShaftId, { x: number; y: number }> = {
  crank: { x: 0, y: 0 },
  main: { x: -61.7, y: 55.6 },      // 83 мм от коленвала (первичка 19/64, модуль 2)
  counter: { x: -122.9, y: 66.4 },  // 62 мм от первичного, позади
  drum: { x: -70, y: 120 },         // барабан переключения под валами: шестерни вторичного (до r 46.5) проходят мимо
  shift: { x: -34, y: 132 },        // вал переключения: наружу слева, к педали
  kick: { x: -130.3, y: 32.2 },     // кикстартер: верхний задний угол картера
  pump: { x: -18, y: 66 },          // помпа на правой крышке, от шестерни коленвала
  balancer: { x: 0, y: 0 }
};

function pitchR(teeth: number, module: number): number {
  return (teeth * module) / 2;
}

/** Делительные радиусы пары КПП на общем межосевом. */
function gearPairRadii(gear: number): { main: number; counter: number; module: number } {
  const [zm, zc] = GEAR_TEETH[gear - 1];
  const m = (2 * GEARBOX_CENTER_MM) / (zm + zc);
  return { main: (zm * m) / 2, counter: (zc * m) / 2, module: m };
}

/** Передаточные числа ступеней (вторичный / первичный). */
function getGearRatiosFromTeeth(): number[] {
  return GEAR_TEETH.map(([zm, zc]) => zc / zm);
}

// ───────────────────────── контуры ─────────────────────────

function circlePts(cx: number, cy: number, r: number, n = 40): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

function hull(points: Array<[number, number]>): Array<[number, number]> {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Array<[number, number]> = [];
  for (let i = p.length - 1; i >= 0; i -= 1) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Точка в системе цилиндра (ось цилиндра — «вверх», −y) → в системе мотора. */
function tilt(x: number, y: number): [number, number] {
  const a = CYLINDER_TILT_DEG * DEG;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
}

function tiltPoly(poly: Array<[number, number]>): Array<[number, number]> {
  return poly.map(([x, y]) => tilt(x, y));
}

const at = (s: ShaftId) => SHAFTS[s];

/** Наружный обвод картера (обе половины одинаковы в боковой проекции). */
function caseOutline(): Array<[number, number]> {
  const m = at("main");
  const c = at("counter");
  const d = at("drum");
  const k = at("kick");
  const sh = at("shift");
  return hull([
    ...circlePts(0, 0, 66),
    ...circlePts(sh.x, sh.y, 14),
    ...circlePts(m.x, m.y, 50),
    ...circlePts(c.x, c.y, 53),   // шестерни вторичного до r 46.5 + стенка
    ...circlePts(d.x, d.y, 30),
    ...circlePts(k.x, k.y, 18),
    // фланец цилиндра и лепестковый прилив
    ...tiltPoly([[-46, -60], [46, -60], [-62, -30], [-104, -32], [-104, 14]])
  ]);
}

/** Правая крышка картера: сцепление, первичка, кик, помпа. */
function clutchCoverOutline(): Array<[number, number]> {
  const m = at("main");
  const k = at("kick");
  const p = at("pump");
  return hull([...circlePts(0, 0, 34), ...circlePts(m.x, m.y, 74), ...circlePts(k.x, k.y, 20), ...circlePts(p.x, p.y, 26)]);
}

/** Левая крышка магнето (вокруг маховика). */
function ignitionCoverOutline(): Array<[number, number]> {
  return hull([...circlePts(0, 0, 56), [-30, 58], [-62, 40]]);
}

// Цилиндр в своей системе (ось вверх): основание на y = −42, верх рубашки на −150.
const CYL = { base: -42, top: -150, halfW: 49, headTop: -182 };

function cylinderOutline(): Array<[number, number]> {
  const { base, top, halfW } = CYL;
  return tiltPoly([
    [-halfW, base], [halfW, base],
    [halfW + 4, base - 24],
    // прилив выпускного окна с фланцем (спереди)
    [halfW + 22, -78], [halfW + 26, -96], [halfW + 22, -112], [halfW + 4, -124],
    [halfW, top], [-halfW, top],
    [-halfW - 4, base - 20]
  ]);
}

function headOutline(): Array<[number, number]> {
  const { top, headTop, halfW } = CYL;
  return tiltPoly([[-halfW - 2, top], [halfW + 2, top], [halfW - 2, headTop + 12], [halfW - 14, headTop], [-halfW + 14, headTop], [-halfW + 2, headTop + 12]]);
}

/** Корпус клапана мощности YPVS на правом боку цилиндра (над выпускным окном). */
function ypvsCoverOutline(): Array<[number, number]> {
  return tiltPoly([[18, -84], [54, -84], [58, -104], [50, -118], [22, -118]]);
}

function reedBlockOutline(): Array<[number, number]> {
  return tiltPoly([[-104, -26], [-128, -30], [-128, 18], [-104, 14]]);
}

/** Корпус карбюратора — по оси впуска (наклонён с цилиндром). */
function carbOutline(): Array<[number, number]> {
  return tiltPoly([[-128, -22], [-214, -26], [-214, 22], [-128, 14]]);
}

/** Колодец золотника карбюратора: стоит вертикально (у мотоцикла), над корпусом. */
function carbTowerOutline(): Array<[number, number]> {
  const [cx, cy] = tilt(-172, -4);
  return [[cx - 17, cy - 8], [cx + 17, cy - 8], [cx + 15, cy - 62], [cx - 15, cy - 62]];
}

/** Точки по периметру контура с отступом внутрь (для болтов крышек), мм. */
function perimeterBolts(poly: Array<[number, number]>, n: number, inset: number): Array<{ x: number; y: number }> {
  const segs: number[] = [];
  let total = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push(l);
    total += l;
  }
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x / poly.length;
    cy += y / poly.length;
  }
  const out: Array<{ x: number; y: number }> = [];
  for (let k = 0; k < n; k += 1) {
    let t = ((k + 0.5) / n) * total;
    let i = 0;
    while (t > segs[i]) {
      t -= segs[i];
      i += 1;
    }
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const f = t / segs[i];
    const x = a[0] + (b[0] - a[0]) * f;
    const y = a[1] + (b[1] - a[1]) * f;
    const d = Math.hypot(cx - x, cy - y) || 1;
    out.push({ x: x + ((cx - x) / d) * inset, y: y + ((cy - y) / d) * inset });
  }
  return out;
}

function boltParts(prefix: string, name: string, group: GroupId, pts: Array<{ x: number; y: number }>, z0: number, z1: number, r = 4.5, extra: Partial<PartBase> = {}): DiscPart[] {
  return pts.map((p, i) => ({ id: `${prefix}${i}`, name, group, kind: "disc", shaft: "balancer", at: p, r, z0, z1, mat: "steel", ...extra } as DiscPart));
}

function rectPoly(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** Рычаг от вала: прямоугольник длины len под углом a (рад, экранный). */
function armPoly(cx: number, cy: number, a: number, len: number, w0: number, w1: number): Array<[number, number]> {
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  const nx = -uy;
  const ny = ux;
  return [
    [cx + nx * w0, cy + ny * w0],
    [cx + ux * len + nx * w1, cy + uy * len + ny * w1],
    [cx + ux * len - nx * w1, cy + uy * len - ny * w1],
    [cx - nx * w0, cy - ny * w0]
  ];
}

// ───────────────────────── детали ─────────────────────────

/** Положение шестерён КПП по оси (центр пары, мм): от звезды (слева) к сцеплению. */
const GEAR_Z: Record<number, number> = { 2: -36, 6: -22, 3: -8, 4: 6, 5: 20, 1: 34 };
const GEAR_W = 10;
/** Подвижные шестерни: на первичном — 3-я/4-я (сдвоенная), на вторичном — 5-я и 6-я. */
const SLIDERS = { main: [3, 4], counter: [5, 6] };

function buildGearbox(): LayoutPart[] {
  const out: LayoutPart[] = [];
  for (let g = 1; g <= 6; g += 1) {
    const r = gearPairRadii(g);
    const zc = GEAR_Z[g];
    const [zm, zcT] = GEAR_TEETH[g - 1];
    out.push({
      id: `gearM${g}`, name: `Шестерня ${g}-й передачи первичного вала, ${zm} зуб.`, group: "gearbox", kind: "disc", shaft: "main",
      r: r.main + r.module, rIn: 10, z0: zc - GEAR_W / 2, z1: zc + GEAR_W / 2, teeth: zm, module: r.module, gear: g,
      slider: SLIDERS.main.includes(g), mat: "gear"
    });
    out.push({
      id: `gearC${g}`, name: `Шестерня ${g}-й передачи вторичного вала, ${zcT} зуб.`, group: "gearbox", kind: "disc", shaft: "counter",
      r: r.counter + r.module, rIn: 12.5, z0: zc - GEAR_W / 2, z1: zc + GEAR_W / 2, teeth: zcT, module: r.module, gear: g,
      slider: SLIDERS.counter.includes(g), mat: "gear"
    });
  }
  out.push({ id: "mainShaft", name: "Первичный вал КПП", group: "gearbox", kind: "disc", shaft: "main", r: 10, z0: -52, z1: 98, mat: "steel" });
  out.push({ id: "counterShaft", name: "Вторичный вал КПП", group: "gearbox", kind: "disc", shaft: "counter", r: 12.5, z0: -74, z1: 52, mat: "steel" });
  for (const [s, side, z0, z1, r] of [["main", "Л", -54, -44, 26], ["main", "П", 44, 56, 26], ["counter", "Л", -58, -46, 31], ["counter", "П", 44, 54, 26]] as const) {
    out.push({ id: `brg-${s}-${side}`, name: `Подшипник ${s === "main" ? "первичного" : "вторичного"} вала (${side === "Л" ? "левый" : "правый"})`, group: "gearbox", kind: "disc", shaft: s, r, rIn: s === "main" ? 10 : 12.5, z0, z1, mat: "steel", spokes: -9 });
  }
  return out;
}

function buildShift(): LayoutPart[] {
  const d = at("drum");
  const m = at("main");
  const c = at("counter");
  const sh = at("shift");
  const fork = (id: string, name: string, to: { x: number; y: number }, z: number, reach: number): PrismPart => {
    const a = Math.atan2(to.y - d.y, to.x - d.x);
    const len = Math.hypot(to.x - d.x, to.y - d.y) - reach;
    return { id, name, group: "shift", kind: "prism", poly: armPoly(d.x, d.y, a, len, 9, 6), z0: z - 2.5, z1: z + 2.5, mat: "brass" };
  };
  // Вилки стоят в канавках подвижных шестерён (между парами).
  return [
    { id: "drum", name: "Барабан переключения", group: "shift", kind: "disc", shaft: "drum", r: 19, z0: -44, z1: 40, mat: "steel", spokes: 5 },
    fork("forkMain", "Вилка первичного вала (3-я/4-я)", m, (GEAR_Z[3] + GEAR_Z[4]) / 2, 32),
    fork("forkC5", "Вилка вторичного вала (5-я)", c, GEAR_Z[5] - GEAR_W / 2 - 1, 34),
    fork("forkC6", "Вилка вторичного вала (6-я)", c, GEAR_Z[6] + GEAR_W / 2 + 1, 34),
    { id: "shiftShaft", name: "Вал переключения", group: "shift", kind: "disc", shaft: "shift", r: 7, z0: -96, z1: 50, mat: "steel" },
    { id: "shiftSector", name: "Сектор переключения", group: "shift", kind: "prism", poly: hull([...circlePts(sh.x, sh.y, 10), ...circlePts(d.x + 8, d.y - 14, 8)]), z0: 42, z1: 46, mat: "steel" },
    { id: "shiftPedal", name: "Педаль переключения", group: "shift", kind: "prism", poly: armPoly(sh.x, sh.y, -8 * DEG, 168, 8, 5), z0: -104, z1: -96, mat: "steel", outer: true }
  ];
}

function buildCrank(): LayoutPart[] {
  return [
    { id: "crankWebL", name: "Щека коленвала (левая)", group: "crank", asm: "crank", kind: "disc", shaft: "crank", r: 56, z0: -25, z1: -9, mat: "steel", spokes: 3 },
    { id: "crankWebR", name: "Щека коленвала (правая)", group: "crank", asm: "crank", kind: "disc", shaft: "crank", r: 56, z0: 9, z1: 25, mat: "steel", spokes: 3 },
    { id: "crankShaftL", name: "Левая полуось коленвала", group: "crank", asm: "crank", kind: "disc", shaft: "crank", r: 12.5, z0: -98, z1: -25, mat: "steel" },
    { id: "crankShaftR", name: "Правая полуось коленвала", group: "crank", asm: "crank", kind: "disc", shaft: "crank", r: 12.5, z0: 25, z1: 76, mat: "steel" },
    { id: "brgCrankL", name: "Коренной подшипник (левый)", group: "crank", asm: "bearingL", kind: "disc", shaft: "crank", r: 26, rIn: 12.5, z0: -41, z1: -26, mat: "steel", spokes: -9 },
    { id: "brgCrankR", name: "Коренной подшипник (правый)", group: "crank", asm: "bearingR", kind: "disc", shaft: "crank", r: 26, rIn: 12.5, z0: 26, z1: 41, mat: "steel", spokes: -9 },
    { id: "sealCrankL", name: "Сальник коленвала (левый)", group: "crank", asm: "sealL", kind: "disc", shaft: "crank", r: 20, rIn: 12.5, z0: -48, z1: -41, mat: "rubber" },
    { id: "sealCrankR", name: "Сальник коленвала (правый)", group: "crank", asm: "sealR", kind: "disc", shaft: "crank", r: 20, rIn: 12.5, z0: 41, z1: 48, mat: "rubber" },
    { id: "primaryDrive", name: `Ведущая шестерня первичной передачи, ${PRIMARY.drive} зуб.`, group: "clutch", kind: "disc", shaft: "crank", r: pitchR(PRIMARY.drive, PRIMARY.module) + PRIMARY.module, rIn: 12.5, z0: 62, z1: 72, teeth: PRIMARY.drive, module: PRIMARY.module, mat: "gear" },
    { id: "pumpDrive", name: "Шестерня привода помпы", group: "cooling", kind: "disc", shaft: "crank", r: 14, rIn: 12.5, z0: 72, z1: 77, teeth: 12, module: 2, mat: "gear" }
  ];
}

function buildClutch(): LayoutPart[] {
  const out: LayoutPart[] = [
    { id: "basketGear", name: `Ведомая шестерня первичной передачи (корзина), ${PRIMARY.driven} зуб.`, group: "clutch", kind: "disc", shaft: "main", r: pitchR(PRIMARY.driven, PRIMARY.module) + PRIMARY.module, rIn: 20, z0: 62, z1: 72, teeth: PRIMARY.driven, module: PRIMARY.module, mat: "gear", spokes: 6 },
    { id: "basket", name: "Корзина сцепления", group: "clutch", kind: "disc", shaft: "main", r: 60, rIn: 54, z0: 64, z1: 98, mat: "machined", spokes: 8 },
    { id: "hub", name: "Ступица сцепления", group: "clutch", kind: "disc", shaft: "main", r: 46, rIn: 10, z0: 70, z1: 94, mat: "steel", spokes: 6 }
  ];
  // Пакет: 8 фрикционных и 7 стальных дисков.
  for (let i = 0; i < 15; i += 1) {
    const z = 72.5 + i * 1.45;
    const fr = i % 2 === 0;
    out.push({ id: `${fr ? "fric" : "plate"}${i}`, name: fr ? "Фрикционный диск (8 шт.)" : "Стальной диск (7 шт.)", group: "clutch", kind: "disc", shaft: "main", r: fr ? 58 : 53, rIn: fr ? 42 : 36, z0: z, z1: z + 1.3, mat: fr ? "fiber" : "steel" });
  }
  out.push({ id: "pressurePlate", name: "Нажимной диск с 5 пружинами", group: "clutch", kind: "disc", shaft: "main", r: 52, rIn: 10, z0: 94.5, z1: 99, mat: "machined", spokes: 5 });
  out.push({ id: "clutchNut", name: "Гайка ступицы", group: "clutch", kind: "disc", shaft: "main", r: 12, z0: 98, z1: 103, mat: "steel" });
  return out;
}

function buildCase(): LayoutPart[] {
  const poly = caseOutline();
  const m = at("main");
  const c = at("counter");
  // Сквозные отверстия в стенках (видны, когда крышки сняты).
  const holesR = [{ x: 0, y: 0, r: 13 }, { x: m.x, y: m.y, r: 11 }];
  const holesL = [{ x: 0, y: 0, r: 13 }, { x: c.x, y: c.y, r: 14 }];
  return [
    { id: "caseL", name: "Левая половина картера", group: "case", kind: "prism", poly, holes: holesL, z0: -58, z1: 0, mat: "alu", outer: true },
    { id: "caseR", name: "Правая половина картера", group: "case", kind: "prism", poly, holes: holesR, z0: 0, z1: 58, mat: "alu", outer: true },
    { id: "caseGasketZ", name: "Прокладка разъёма картера", group: "case", asm: "caseGasket", kind: "prism", poly, z0: -0.25, z1: 0.25, mat: "plastic" },
    { id: "clutchCover", name: "Правая крышка (сцепление, первичка, помпа)", group: "case", kind: "prism", poly: clutchCoverOutline(), z0: 58, z1: 110, mat: "aluDark", outer: true },
    { id: "ignCover", name: "Крышка магнето (левая)", group: "ignition", kind: "prism", poly: ignitionCoverOutline(), z0: -96, z1: -58, mat: "aluDark", outer: true },
    ...boltParts("boltClutchCover", "Болт правой крышки (M6, 10 шт.)", "case", perimeterBolts(clutchCoverOutline(), 10, 6), 110, 114, 4.5, { outer: true }),
    ...boltParts("boltIgnCover", "Болт крышки магнето (M6, 5 шт.)", "ignition", perimeterBolts(ignitionCoverOutline(), 5, 6), -100, -96, 4.5, { outer: true }),
    ...boltParts("boltCase", "Болт стяжки картера (M6, 12 шт., с левой стороны)", "case", perimeterBolts(poly, 12, 7).filter((b) => Math.hypot(b.x, b.y) > 62), -62, -58, 4.5, { outer: true }),
    // Опоры мотора в раме: втулки насквозь через обе половины.
    ...[{ x: 72, y: 54 }, { x: -150, y: 18 }, { x: -60, y: 152 }].map((p, i) => ({
      id: `mount${i}`, name: "Прилив крепления мотора к раме (сквозной болт M10)", group: "case" as GroupId, kind: "disc" as const, shaft: "balancer" as ShaftId,
      at: p, r: 13, rIn: 5.2, z0: -60, z1: 60, mat: "alu" as Mat, outer: true
    }))
  ];
}

function buildIgnition(): LayoutPart[] {
  return [
    { id: "stator", name: "Статор магнето (катушки зажигания и освещения)", group: "ignition", kind: "disc", shaft: "crank", r: 44, rIn: 14, z0: -78, z1: -62, mat: "brass", spokes: 6 },
    { id: "rotor", name: "Ротор магнето (внутренний, с магнитами)", group: "ignition", kind: "disc", shaft: "crank", r: 34, rIn: 0, z0: -90, z1: -62, mat: "magnet", spokes: 4 }
  ];
}

function buildDrive(): LayoutPart[] {
  const c = at("counter");
  const rs = FINAL.pitchMm / (2 * Math.sin(Math.PI / FINAL.front));
  return [
    { id: "sprocket", name: `Ведущая звезда, ${FINAL.front} зуб. (цепь 520)`, group: "gearbox", kind: "disc", shaft: "counter", r: rs + 4, rIn: 12.5, z0: -70, z1: -63, teeth: FINAL.front, module: 5, mat: "steel" },
    { id: "chain", name: "Цепь 520 к задней звезде", group: "gearbox", kind: "tube", pts: [[c.x, c.y - rs, -66.5, 4.5], [c.x - 300, c.y - 60, -66.5, 4.5]], mat: "chain" },
    { id: "chainLow", name: "Цепь 520 (нижняя ветвь)", group: "gearbox", kind: "tube", pts: [[c.x, c.y + rs, -66.5, 4.5], [c.x - 300, c.y + 140, -66.5, 4.5]], mat: "chain" }
  ];
}

function buildKick(): LayoutPart[] {
  const k = at("kick");
  return [
    { id: "kickShaft", name: "Вал кикстартера", group: "kick", kind: "disc", shaft: "kick", r: 9, z0: -10, z1: 124, mat: "steel" },
    { id: "kickGear", name: "Шестерня кикстартера", group: "kick", kind: "disc", shaft: "kick", r: 24, rIn: 9, z0: 100, z1: 108, teeth: 22, module: 2, mat: "gear" },
    { id: "kickLever", name: "Рычаг кикстартера", group: "kick", kind: "prism", poly: armPoly(k.x, k.y, 208 * DEG, 118, 11, 7), z0: 114, z1: 124, mat: "steel", outer: true }
  ];
}

/** Радиатор (правый/левый): стоит по бокам рамы перед цилиндром, верх отклонён назад. */
function radiatorOutline(): Array<[number, number]> {
  return [[96, -222], [150, -214], [190, -52], [140, -40]];
}

function buildCooling(): LayoutPart[] {
  const p = at("pump");
  const [hx, hy] = tilt(26, CYL.headTop + 4);
  const [cx, cy] = tilt(-CYL.halfW + 6, -66);
  const rad = radiatorOutline();
  return [
    { id: "pumpImpeller", name: "Крыльчатка помпы", group: "cooling", kind: "disc", shaft: "pump", r: 20, z0: 112, z1: 120, mat: "plastic", spokes: 6 },
    { id: "pumpCover", name: "Крышка помпы", group: "cooling", kind: "disc", shaft: "pump", r: 27, z0: 110, z1: 124, mat: "aluDark", outer: true, spokes: -3 },
    { id: "radR", name: "Радиатор правый", group: "cooling", kind: "prism", poly: rad, z0: 64, z1: 92, mat: "coolant", outer: true },
    { id: "radL", name: "Радиатор левый (с пробкой)", group: "cooling", kind: "prism", poly: rad, z0: -92, z1: -64, mat: "coolant", outer: true },
    { id: "hoseOut", name: "Шланг: головка → радиаторы (горячий)", group: "cooling", kind: "tube", pts: [[hx, hy, 0, 8], [hx + 26, hy - 26, 0, 8], [112, -206, 20, 8], [112, -206, 66, 8]], mat: "rubber", outer: true },
    { id: "hoseCross", name: "Перемычка между радиаторами", group: "cooling", kind: "tube", pts: [[160, -50, -66, 8], [172, -24, -30, 8], [172, -24, 30, 8], [160, -50, 66, 8]], mat: "rubber", outer: true },
    { id: "hoseIn", name: "Шланг: радиатор → помпа (холодный)", group: "cooling", kind: "tube", pts: [[160, -50, 80, 8], [150, 10, 112, 8], [70, 64, 126, 8], [p.x + 20, p.y, 124, 8]], mat: "rubber", outer: true },
    { id: "hoseCyl", name: "Шланг: помпа → рубашка цилиндра", group: "cooling", kind: "tube", pts: [[p.x - 14, p.y - 20, 120, 7], [-40, 10, 104, 7], [cx, cy + 22, 60, 7], [cx, cy, 47, 7]], mat: "rubber", outer: true }
  ];
}

function buildTop(): LayoutPart[] {
  const [px, py] = tilt(0, CYL.headTop - 4);
  const [qx, qy] = tilt(0, CYL.headTop - 34);
  return [
    { id: "cylinderBlock", name: "Цилиндр с рубашкой охлаждения и клапаном YPVS", group: "top", asm: "cylinder", kind: "prism", poly: cylinderOutline(), z0: -47, z1: 47, mat: "alu", outer: true },
    { id: "ypvsCover", name: "Крышка привода клапана мощности YPVS", group: "top", asm: "cylinder", kind: "prism", poly: ypvsCoverOutline(), z0: 47, z1: 58, mat: "aluDark", outer: true },
    { id: "headBlock", name: "Головка цилиндра", group: "top", asm: "head", kind: "prism", poly: headOutline(), z0: -49, z1: 49, mat: "alu", outer: true },
    { id: "plugTube", name: "Свеча зажигания", group: "top", asm: "plug", kind: "tube", pts: [[px, py, 0, 8], [qx, qy, 0, 9.5]], mat: "plastic" },
    { id: "reedBlock", name: "Лепестковый клапан", group: "intake", asm: "reed", kind: "prism", poly: reedBlockOutline(), z0: -32, z1: 32, mat: "plastic" },
    { id: "carb", name: "Карбюратор Keihin PWK38 (на резиновом патрубке)", group: "intake", kind: "prism", poly: carbOutline(), z0: -24, z1: 24, mat: "aluDark", outer: true },
    { id: "carbTower", name: "Колодец золотника карбюратора", group: "intake", kind: "prism", poly: carbTowerOutline(), z0: -19, z1: 19, mat: "aluDark", outer: true },
    ...boltParts("nutBase", "Гайка шпильки цилиндра (4 шт.)", "top", [tilt(-40, CYL.base - 6), tilt(40, CYL.base - 6)].map(([x, y]) => ({ x, y })), 47, 52, 5, { asm: "cylinder", outer: true }),
    ...boltParts("nutHead", "Гайка головки (5 шт.)", "top", [tilt(-38, CYL.headTop + 8), tilt(38, CYL.headTop + 8)].map(([x, y]) => ({ x, y })), 49, 53, 5, { asm: "head", outer: true })
  ];
}

function buildExhaust(): LayoutPart[] {
  const [ex, ey] = tilt(CYL.halfW + 26, -96);
  // Резонатор YZ125: из окна вперёд и вниз перед мотором, разворот вправо и назад, брюхо
  // идёт по правому боку над крышкой сцепления, конус поднимается к глушителю справа сзади.
  return [{
    id: "pipe", name: "Резонатор (расширительная камера) и глушитель", group: "exhaust", asm: "pipe", kind: "tube", mat: "pipe", outer: true,
    pts: [
      [ex, ey, 0, 19], [ex + 36, ey + 10, 3, 21], [ex + 64, ey + 56, 12, 27], [ex + 58, ey + 112, 30, 36],
      [ex + 14, ey + 140, 56, 44], [ex - 60, ey + 128, 84, 50], [ex - 140, ey + 92, 100, 50],
      [ex - 220, ey + 52, 108, 42], [ex - 290, ey + 18, 110, 26], [ex - 330, ey, 112, 14],
      [ex - 360, ey - 12, 114, 27], [ex - 500, ey - 64, 118, 27], [ex - 514, ey - 69, 118, 11]
    ]
  }];
}

let cachedParts: LayoutPart[] | null = null;

/** Все детали компоновки YZ125 (порядок не важен: ракурс сортирует их по глубине). */
function getYz125Layout(): LayoutPart[] {
  if (!cachedParts) {
    cachedParts = [
      ...buildCase(), ...buildCrank(), ...buildClutch(), ...buildGearbox(), ...buildShift(), ...buildIgnition(),
      ...buildDrive(), ...buildKick(), ...buildCooling(), ...buildTop(), ...buildExhaust()
    ];
  }
  return cachedParts;
}

const GROUP_NAMES: Record<GroupId, string> = {
  case: "Картер и крышки",
  top: "Цилиндр и головка",
  crank: "Коленвал",
  clutch: "Сцепление и первичная передача",
  gearbox: "Коробка передач",
  shift: "Механизм переключения",
  ignition: "Магнето",
  kick: "Кикстартер",
  cooling: "Охлаждение",
  exhaust: "Выпуск",
  intake: "Впуск"
};

export {
  CYLINDER_TILT_DEG, FINAL, GEARBOX_CENTER_MM, GEAR_TEETH, GEAR_W, GEAR_Z, GROUP_NAMES, PRIMARY, SHAFTS,
  gearPairRadii, getGearRatiosFromTeeth, getYz125Layout, hull, tilt
};
export type { DiscPart, GroupId, LayoutPart, Mat, PrismPart, ShaftId, TubePart };
