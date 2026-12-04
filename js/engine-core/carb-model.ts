/**
 * Физическая модель карбюратора с плоским золотником (Keihin PWK у 2Т, Keihin FCR у 4Т).
 *
 * Здесь нет «целевого состава», под который подгоняются сечения. Бензин течёт потому, что у
 * выходов топливных каналов давление ниже, чем над бензином в поплавковой камере (камера
 * сообщается с раструбом), и течёт ровно столько, сколько пропускают реальные детали:
 *
 *   ГЛАВНАЯ СИСТЕМА.  камера ─[главный жиклёр]→ колодец эмульсионной трубки ←[главный воздушный
 *     жиклёр]─ раструб;  колодец ─[кольцевой зазор «распылитель − игла»]→ срез распылителя под
 *     золотником. Разрежение у среза — скоростной напор потока под золотником (Бернулли с учётом
 *     сжимаемости) в сечении над распылителем: щель h + часть среза золотника. Игла висит на
 *     золотнике: прямая часть, затем конус; клипса сдвигает начало конуса на шаг канавки.
 *     Столб бензина инерционен (L/A каналов) — пульсации потока он сглаживает сам.
 *   СИСТЕМА ХХ.  камера ─[жиклёр ХХ]→ эмульсионная камера ←[воздух: винт качества PWK /
 *     воздушный жиклёр ХХ FCR]; из неё эмульсия выходит через выходное отверстие ХХ за
 *     золотником (разрежение во впуске) и байпас под кромкой золотника (у FCR — через топливный
 *     винт). Давление в эмульсионной камере находится из баланса масс (бисекция).
 *   POWER JET (PWK38S).  отдельный жиклёр с распылителем в потолке диффузора перед золотником:
 *     высоко над уровнем, поэтому начинает подавать только при большом расходе воздуха.
 *   ПУСКОВАЯ СИСТЕМА (FCR, подсос).  пусковой жиклёр + колодец с запасом бензина, воздух из
 *     раструба, выход за золотником; работает от разрежения во впуске.
 *   ГОРЯЧИЙ ПУСК (FCR).  воздушный канал в обход золотника (обедняет).
 *   УСКОРИТЕЛЬНЫЙ НАСОС (FCR).  кулачок на оси золотника давит через пружину на диафрагму;
 *     бензин уходит через обратный клапан в форсунку и обратно в камеру через жиклёр утечки.
 *     Медленное открытие — давление мало, клапан форсунки не открывается, всё уходит в утечку.
 *   ПОПЛАВКОВАЯ КАМЕРА.  уровень задаёт высота поплавка; игольчатый клапан прикрывается при
 *     подъёме уровня; закрытый краник — уровень падает, растёт высота подъёма бензина.
 *
 * Свойства бензина зависят от температуры (плотность, вязкость → Cd маленьких жиклёров по
 * числу Рейнольдса, Лихтаровиц). Высота над уровнем моря и температура воздуха действуют сами:
 * разрежение ∝ ρ_воздуха·v², а бензин тот же — карбюратор на высоте богатеет.
 */

const G = 9.81;
const R_AIR = 287.05;
const GAMMA = 1.4;
const PR_CRIT = 0.528;

const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);

/** Сегмент круга под плоской кромкой на высоте h от дна, м². */
export function segArea(bore: number, h: number): number {
  const r = 0.5 * bore;
  if (!(h > 0)) return 0;
  if (h >= bore) return Math.PI * r * r;
  return r * r * Math.acos((r - h) / r) - (r - h) * Math.sqrt(Math.max(0, 2 * r * h - h * h));
}

/** Площадь круга по диаметру. */
export const circleArea = (d: number): number => 0.25 * Math.PI * d * d;
/** Номер жиклёра → диаметр, м (номер ≈ диаметр в сотых мм). */
export const jetD = (num: number): number => Math.max(0, num) * 1e-5;

/** Расход воздуха через отверстие (сжимаемый, с запиранием), кг/с; pu > pd. */
export function airOrifice(cdA: number, pu: number, pd: number, T: number): number {
  if (!(cdA > 0) || !(pu > pd)) return 0;
  const r = pd / pu;
  if (r > 0.995) return cdA * Math.sqrt(2 * (pu / (R_AIR * T)) * (pu - pd));
  const rr = Math.max(r, PR_CRIT);
  const psi = Math.sqrt(((2 * GAMMA) / (GAMMA - 1)) * (Math.pow(rr, 2 / GAMMA) - Math.pow(rr, (GAMMA + 1) / GAMMA)));
  return (cdA * pu * psi) / Math.sqrt(R_AIR * T);
}

/**
 * Разрежение (p0 − p_статич.) в сечении A при расходе m: Бернулли с поправкой на сжимаемость
 * (ρ убывает с давлением), не глубже критического.
 */
export function stationDepression(A: number, m: number, p0: number, T0: number): number {
  if (!(A > 0) || !(m !== 0)) return 0;
  const rho0 = p0 / (R_AIR * T0);
  let rho = rho0;
  let dp = 0;
  for (let i = 0; i < 3; i += 1) {
    const v = Math.abs(m) / (rho * A);
    dp = 0.5 * rho * v * v;
    rho = rho0 * Math.pow(Math.max(PR_CRIT, 1 - dp / p0), 1 / GAMMA);
  }
  return Math.min(dp, p0 * (1 - PR_CRIT));
}

/** Свойства бензина при температуре T (К): плотность и кинематическая вязкость. */
export function fuelProps(T: number): { rho: number; nu: number } {
  const t = clamp(T, 230, 360);
  return { rho: 745 * (1 - 0.00115 * (t - 288)), nu: 0.62e-6 * Math.exp(-0.011 * (t - 293)) };
}

/** Коэффициент расхода короткого жиклёра по числу Рейнольдса (Лихтаровиц): 1/Cd = 1/Cd∞ + 20(1 + 2.25 l/d)/Re. */
export function jetCd(cdMax: number, lOverD: number, Re: number): number {
  return 1 / (1 / cdMax + (20 * (1 + 2.25 * lOverD)) / Math.max(1, Re));
}

/* ───────────────────────────── геометрия карбюраторов ───────────────────────────── */

export interface ScrewSpec {
  /** Ø седла конуса, м. */
  seatD: number;
  /** Ход винта за оборот, м. */
  pitch: number;
  /** Половина угла конуса, рад. */
  half: number;
  /** Наибольшее сечение канала за винтом, м². */
  maxA: number;
}

export interface CarbGeometry {
  kind: "pwk" | "fcr";
  name: string;
  boreM: number;
  /** Толщина золотника вдоль потока и положение иглы от его выходной кромки (м). */
  slideThickM: number;
  needleFromEdgeM: number;
  /** Высота среза золотника на единицу номера (PWK — номер; FCR — мм), м. */
  cutawayUnitM: number;
  /** Доля высоты среза над распылителем (распылитель — посередине золотника). */
  cutawayAtJet: number;
  /** Наибольшая доля сечения диффузора над распылителем (держатель распылителя выступает). */
  jetStationMax: number;
  /** Коэффициент разрежения у среза распылителя (выступ, срыв вихрей за ним). */
  signalCp: number;
  /**
   * Какая доля разрежения во впуске доходит до среза распылителя при открытом золотнике (между ними
   * нет сужения, но есть восстановление давления за распылителем и сглаживание столбом бензина).
   */
  manifoldShare: number;
  /**
   * Постоянная времени, с которой колодец распылителя (воздушная подушка эмульсии) усредняет расход
   * воздуха, прежде чем он станет разрежением у среза. 0 — мгновенный расход (у 2Т впуск 0D-объём
   * и пульсации уже сглажены им); у 4Т впуск 1D, волны в нём разрешены — нужен свой фильтр.
   */
  signalTau: number;
  needleJetD: number;
  needleJetLenM: number;
  mainJetLenM: number;
  wellLenM: number;
  wellAreaM2: number;
  /** Подъём золотника (м), при котором начало конуса иглы выходит из распылителя при клипсе clipRef. */
  taperStartLiftM: number;
  clipRef: number;
  clipPitchM: number;
  clipMax: number;
  needleTipD: number;
  /** Высота среза распылителя над уровнем бензина при штатной высоте поплавка, м. */
  jetHeadM: number;
  floatHeightRefMm: number;
  /** Глубина воздушных отверстий эмульсионной трубки под уровнем, м. */
  bleedDepthM: number;
  /** Насколько воздух эмульсии «скользит» мимо бензина (меньше 1 — меньше влияет на сопротивление). */
  bleedSlip: number;
  pilot: {
    headM: number;
    outletD: number;
    bypassD: number;
    bypassN: number;
    /**
     * Калибровка жиклёра ХХ: доля сечения по номеру, которая работает как отверстие (длинный жиклёр
     * с эмульсионными отверстиями). Подобрана под расход воздуха на холостом этой модели мотора.
     */
    jetCal: number;
    /** Байпас стоит на этой доле толщины золотника от выходной кромки. */
    bypassFrac: number;
    lenM: number;
    tau: number;
    airScrew?: ScrewSpec;
    fuelScrew?: ScrewSpec;
  };
  power?: { headM: number; signalCp: number; openFrom: number; openTo: number; tau: number };
  starter?: { headM: number; airD: number; outletD: number; wellM3: number; jetCal: number };
  hotStartD?: number;
  pump?: {
    strokeM3: number;
    nozzleD: number;
    crackPa: number;
    /** Жёсткость пружины-«перекрытия» привода, Па на м³ недожатия. */
    springPaPerM3: number;
    refillM3s: number;
    /** Рабочая доля сечения жиклёра утечки по номеру (номер у Keihin — расходный, канал длинный). */
    leakCal: number;
    /** Ход кулачка кончается на этой доле подъёма. */
    endFrac: number;
  };
  bowl: {
    areaM2: number;
    /** Уровень (над дном), при котором поплавок закрывает клапан при штатной высоте поплавка, м. */
    closeLevelM: number;
    pickupM: number;
    starveBandM: number;
    valveBandM: number;
    tapFlowMax: number;
  };
}

const deg = Math.PI / 180;

/** Keihin PWK38S (YZ125): распылитель 2.9 мм, срез #7, выход ХХ 0.8, power jet. */
export const PWK38S: CarbGeometry = {
  kind: "pwk",
  name: "Keihin PWK38S",
  boreM: 0.038,
  slideThickM: 0.016,
  needleFromEdgeM: 0.008,
  cutawayUnitM: 0.0005,
  cutawayAtJet: 0.5,
  jetStationMax: 0.8,
  signalCp: 1.3,
  manifoldShare: 0.25,
  signalTau: 0,
  needleJetD: 0.0029,
  needleJetLenM: 0.024,
  mainJetLenM: 0.0045,
  wellLenM: 0.03,
  wellAreaM2: 1.5e-5,
  taperStartLiftM: 0.006,
  clipRef: 2,
  clipPitchM: 0.001,
  clipMax: 5,
  needleTipD: 0.0016,
  jetHeadM: 0.002,
  floatHeightRefMm: 5.5,
  bleedDepthM: 0.006,
  bleedSlip: 0.02,
  pilot: {
    headM: 0.011,
    outletD: 0.0008,
    bypassD: 0.001,
    bypassN: 2,
    jetCal: 0.088,
    bypassFrac: 0.15,
    lenM: 0.05,
    tau: 0.012,
    airScrew: { seatD: 0.002, pitch: 0.0005, half: 15 * deg, maxA: circleArea(0.0018) }
  },
  power: { headM: 0.05, signalCp: 2.2, openFrom: 0.5, openTo: 0.85, tau: 0.02 },
  bowl: { areaM2: 2.5e-4, closeLevelM: 0.012, pickupM: 0.0025, starveBandM: 0.0012, valveBandM: 0.0008, tapFlowMax: 8e-3 }
};

/** Keihin FCR-MX37 (YZ250F): воздушные жиклёры #100/#200, топливный винт, насос, подсос, горячий пуск. */
export const FCR_MX37: CarbGeometry = {
  kind: "fcr",
  name: "Keihin FCR-MX37",
  boreM: 0.037,
  slideThickM: 0.015,
  needleFromEdgeM: 0.0075,
  cutawayUnitM: 0.001,
  cutawayAtJet: 0.5,
  jetStationMax: 0.8,
  signalCp: 2.6,
  manifoldShare: 0.25,
  signalTau: 0.012,
  needleJetD: 0.0028,
  needleJetLenM: 0.022,
  mainJetLenM: 0.0045,
  wellLenM: 0.03,
  wellAreaM2: 1.5e-5,
  taperStartLiftM: 0.0065,
  clipRef: 4,
  clipPitchM: 0.001,
  clipMax: 7,
  needleTipD: 0.0015,
  jetHeadM: 0.003,
  floatHeightRefMm: 8,
  bleedDepthM: 0.009,
  bleedSlip: 0.015,
  pilot: {
    headM: 0.017,
    outletD: 0.0009,
    bypassD: 0.0008,
    bypassN: 2,
    jetCal: 0.165,
    bypassFrac: 0.15,
    lenM: 0.05,
    tau: 0.012,
    fuelScrew: { seatD: 0.0012, pitch: 0.0005, half: 12 * deg, maxA: circleArea(0.0011) }
  },
  starter: { headM: 0.02, airD: 0.003, outletD: 0.0025, wellM3: 0.12e-6, jetCal: 0.18 },
  hotStartD: 0.0045,
  pump: { strokeM3: 0.16e-6, nozzleD: 0.0005, crackPa: 5e3, springPaPerM3: 1.5e12, refillM3s: 0.6e-6, leakCal: 0.15, endFrac: 0.75 },
  bowl: { areaM2: 3.0e-4, closeLevelM: 0.012, pickupM: 0.0025, starveBandM: 0.0012, valveBandM: 0.0008, tapFlowMax: 8e-3 }
};

/* ───────────────────────────── настройки ───────────────────────────── */

export interface CarbTune {
  pilotJet: number;
  mainJet: number;
  mainAirJet: number;
  needleClip: number;
  /** Ø прямой части иглы, мм. */
  needleD: number;
  /** Угол конуса иглы на сторону, °. */
  needleTaper: number;
  /** Срез золотника (номер PWK или мм FCR). */
  cutaway: number;
  /** Высота поплавка, мм (больше — уровень ниже, беднее). */
  floatHeight: number;
  /** PWK: воздушный винт, обороты. */
  airScrew?: number;
  /** FCR: топливный винт, обороты. */
  fuelScrew?: number;
  pilotAirJet?: number;
  powerJet?: number;
  starterJet?: number;
  leakJet?: number;
  /** Подъём золотника, с которого кулачок насоса начинает давить (0…0.3). */
  pumpStart?: number;
}

/* ───────────────────────────── состояние ───────────────────────────── */

export interface CarbFlows {
  pilot: number;
  main: number;
  power: number;
  starter: number;
  pump: number;
}

export interface CarbState {
  tapOpen: boolean;
  bowlFuel: number;
  inflow: number;
  /** Главная система: расход бензина через главный жиклёр, кг/с (состояние столба). */
  mainFlow: number;
  pilotFlow: number;
  powerFlow: number;
  starterFlow: number;
  starterWell: number;
  pumpV: number;
  pumpFlow: number;
  pumpLeak: number;
  pumpP: number;
  /** Сумма, кг/с. */
  fuelFlow: number;
  avgFuelFlow: number;
  /** Сглаженное для индикации. */
  avg: CarbFlows;
  /** Воздух эмульсий, кг/с (для рисунка пузырьков). */
  mainBleedAir: number;
  pilotAir: number;
  /** Разрежения, Па: у среза распылителя, за золотником, в эмульсионной камере ХХ. */
  signal: number;
  signalAvg: number;
  manifoldDep: number;
  pilotDep: number;
  /** Сечения сейчас, м². */
  needleAnnulus: number;
  needleDiam: number;
  jetStationA: number;
  /** Расход воздуха, усреднённый колодцем распылителя (signalTau), кг/с. */
  mAirF: number;
  /** Высота подъёма бензина до среза распылителя сейчас, м. */
  liftHead: number;
  pilotSolveT: number;
  reCache: { main: number; needle: number; pilot: number; power: number };
  initialized: boolean;
}

export function createCarbState(): CarbState {
  return {
    tapOpen: true,
    bowlFuel: 0,
    inflow: 0,
    mainFlow: 0,
    pilotFlow: 0,
    powerFlow: 0,
    starterFlow: 0,
    starterWell: 0,
    pumpV: 0,
    pumpFlow: 0,
    pumpLeak: 0,
    pumpP: 0,
    fuelFlow: 0,
    avgFuelFlow: 0,
    avg: { pilot: 0, main: 0, power: 0, starter: 0, pump: 0 },
    mainBleedAir: 0,
    pilotAir: 0,
    signal: 0,
    signalAvg: 0,
    manifoldDep: 0,
    pilotDep: 0,
    needleAnnulus: 0,
    needleDiam: 0,
    jetStationA: 0,
    liftHead: 0,
    mAirF: 0,
    pilotSolveT: 1,
    reCache: { main: 2000, needle: 2000, pilot: 300, power: 500 },
    initialized: false
  };
}

/** Уровень, на котором поплавок закрывает клапан (над дном камеры), м. */
export function floatCloseLevel(geo: CarbGeometry, tune: CarbTune): number {
  return geo.bowl.closeLevelM - (tune.floatHeight - geo.floatHeightRefMm) * 1e-3;
}

export function bowlLevel(geo: CarbGeometry, st: CarbState, rhoF = 740): number {
  return st.bowlFuel / (rhoF * geo.bowl.areaM2);
}

export function fillBowl(geo: CarbGeometry, tune: CarbTune, st: CarbState, rhoF = 740): void {
  st.bowlFuel = rhoF * geo.bowl.areaM2 * floatCloseLevel(geo, tune);
  st.mainFlow = 0;
  st.pilotFlow = 0;
  st.powerFlow = 0;
  st.starterFlow = 0;
  st.starterWell = geo.starter ? geo.starter.wellM3 * rhoF : 0;
  st.pumpV = 0;
  st.initialized = true;
}

/** Ø иглы в срезе распылителя при подъёме золотника liftM, м. */
export function needleDiameterAt(geo: CarbGeometry, tune: CarbTune, liftM: number): number {
  const d0 = clamp(tune.needleD, 2.4, 3.0) * 1e-3;
  const start = geo.taperStartLiftM - (tune.needleClip - geo.clipRef) * geo.clipPitchM;
  const along = Math.max(0, liftM - start);
  const d = d0 - 2 * Math.tan(clamp(tune.needleTaper, 0.2, 4) * deg) * along;
  return Math.max(geo.needleTipD, d);
}

/** Кольцевой зазор «распылитель − игла», м². */
export function needleAnnulusAt(geo: CarbGeometry, tune: CarbTune, liftM: number): number {
  const d = Math.min(needleDiameterAt(geo, tune, liftM), geo.needleJetD - 2e-5);
  return circleArea(geo.needleJetD) - circleArea(d);
}

/** Сечение потока над срезом распылителя при подъёме liftM, м². */
export function jetStationArea(geo: CarbGeometry, tune: CarbTune, liftM: number): number {
  const h = liftM + geo.cutawayAtJet * tune.cutaway * geo.cutawayUnitM;
  return Math.min(geo.jetStationMax * circleArea(geo.boreM), segArea(geo.boreM, h));
}

/** Открытое сечение у конического винта: π·d·x·sin(α), не больше канала. */
export function screwArea(s: ScrewSpec, turns: number): number {
  const x = Math.max(0, turns) * s.pitch;
  return Math.min(s.maxA, Math.PI * s.seatD * x * Math.sin(s.half) * (1 - 0.5 * x * Math.sin(s.half) * Math.cos(s.half) / s.seatD));
}

/* ───────────────────────────── эмульсионный узел (ХХ, подсос) ───────────────────────────── */

interface EmulsionSink {
  /** Эффективное сечение (Cd·A), м². */
  cdA: number;
  /** Разрежение у выхода относительно раструба, Па. */
  dep: number;
}

/**
 * Установившийся расход бензина через эмульсионный узел: бензин из камеры через жиклёр
 * (Cd по Рейнольдсу), воздух из раструба через воздушное сечение, эмульсия уходит к выходам
 * (каждый — со своим разрежением; если в камере разрежение глубже, чем у выхода, через него
 * засасывается воздух). Возвращает расход бензина и воздуха; dep — разрежение в узле.
 */
function solveEmulsion(fuelA: number, fuelLd: number, headPa: number, airCdA: number, sinks: EmulsionSink[], p0: number, T0: number, rhoF: number, nu: number, reRef: { v: number }) {
  let maxDep = 0;
  for (const s of sinks) if (s.dep > maxDep) maxDep = s.dep;
  const out = { fuel: 0, air: 0, dep: 0 };
  if (!(maxDep > 0)) return out;
  const rhoA = p0 / (R_AIR * T0);
  const d = Math.sqrt((4 * fuelA) / Math.PI);
  const cdF = jetCd(0.8, fuelLd, reRef.v);
  let lo = 0;
  let hi = maxDep;
  let fuel = 0;
  let air = 0;
  for (let it = 0; it < 26; it += 1) {
    const dep = 0.5 * (lo + hi);
    fuel = dep > headPa ? cdF * fuelA * Math.sqrt(2 * rhoF * (dep - headPa)) : 0;
    air = airOrifice(airCdA, p0, p0 - dep, T0);
    let airIn = air;
    let outCap = 0;
    for (const s of sinks) {
      const dd = s.dep - dep;
      if (dd < 0) airIn += s.cdA * Math.sqrt(2 * rhoA * -dd);
    }
    const mIn = fuel + airIn;
    const rhoE = mIn > 0 ? mIn / (fuel / rhoF + airIn / rhoA) : rhoA;
    for (const s of sinks) {
      const dd = s.dep - dep;
      if (dd > 0) outCap += s.cdA * Math.sqrt(2 * rhoE * dd);
    }
    if (mIn > outCap) hi = dep;
    else lo = dep;
    out.dep = dep;
  }
  if (fuel > 0) reRef.v = (4 * fuel) / (rhoF * Math.PI * d * nu);
  out.fuel = fuel;
  out.air = air;
  return out;
}

/* ───────────────────────────── шаг ───────────────────────────── */

export interface CarbEnv {
  /** Полное давление и температура воздуха перед карбюратором (в раструбе), Па, К. */
  p0: number;
  T0: number;
  /** Статическое давление за золотником (у выхода ХХ), Па. */
  pMan: number;
  /** Расход воздуха через щель золотника, кг/с (+ к мотору). */
  mAir: number;
  /** Подъём золотника, доля диаметра 0…1. */
  lift: number;
  /** Температура бензина (корпуса карбюратора), К. */
  fuelT: number;
  choke?: boolean;
  hotStart?: boolean;
}

export interface CarbStepOut {
  /** Бензин к мотору за шаг, кг. */
  fuel: number;
  /** Сколько из него — каплями из форсунки насоса (не через эмульсию). */
  pumpFuel: number;
}

/** Эффективное сечение для воздуха мимо золотника (подсос, горячий пуск), м². */
export function bypassAirArea(geo: CarbGeometry, env: { choke?: boolean; hotStart?: boolean }): number {
  let a = 0;
  if (env.choke && geo.starter) a += 0.75 * circleArea(geo.starter.airD);
  if (env.hotStart && geo.hotStartD) a += 0.7 * circleArea(geo.hotStartD);
  return a;
}

export function carbStep(geo: CarbGeometry, tune: CarbTune, st: CarbState, env: CarbEnv, dt: number): CarbStepOut {
  const { rho: rhoF, nu } = fuelProps(env.fuelT);
  if (!st.initialized) fillBowl(geo, tune, st, rhoF);
  const p0 = env.p0;
  const T0 = env.T0;
  const B = geo.bowl;
  const level = bowlLevel(geo, st, rhoF);
  const closeLvl = floatCloseLevel(geo, tune);
  // Уровень ниже штатного (высота поплавка, расход из камеры) — бензин поднимать выше.
  const drop = B.closeLevelM - level;
  const pickup = clamp((level - B.pickupM) / B.starveBandM, 0, 1);
  const liftM = clamp(env.lift, 0, 1) * geo.boreM;

  // ── Сигнал у среза распылителя: скорость воздуха над ним (в обе стороны — Бернулли
  //    не знает направления; обратный выброс тоже тянет бензин, и он уходит в раструб). ──
  const Aj = jetStationArea(geo, tune, liftM);
  const manDep = Math.max(-5e4, p0 - env.pMan);
  st.manifoldDep = manDep;
  // Когда щель под кромкой почти равна сечению над распылителем (золотник высоко), между
  // распылителем и впуском нет сужения: давление у среза не выше, чем во впуске (там оно
  // пульсирует от волн картера/клапана). На малых открытиях щель много меньше — распылитель
  // стоит «до» сужения, и разрежение впуска до него почти не доходит.
  const gapRatio = Math.min(1, segArea(geo.boreM, liftM) / Math.max(1e-9, Aj));
  // Пока щель заметно уже сечения над распылителем, он стоит перед сужением — разрежение впуска
  // до него не доходит; «пол» включается, только когда щель почти сравнялась с этим сечением.
  const open = clamp((gapRatio - 0.7) / 0.3, 0, 1);
  st.mAirF = geo.signalTau > 0 ? st.mAirF + (env.mAir - st.mAirF) * Math.min(1, dt / geo.signalTau) : env.mAir;
  // Выступающий держатель распылителя даёт добавочный подсос (срыв за ним), только когда щель
  // выше выступа; в узкой щели под золотником срез распылителя — просто отверстие в стенке.
  const cp = 1 + (geo.signalCp - 1) * clamp((liftM - 0.001) / 0.003, 0, 1);
  const signal = Math.max(cp * stationDepression(Aj, st.mAirF, p0, T0), geo.manifoldShare * manDep * open * open);
  st.signal = signal;
  st.jetStationA = Aj;

  // ── Главная система: столб бензина с инерцией, сопротивления жиклёра и зазора иглы,
  //    воздух главного воздушного жиклёра в эмульсию. ──
  const Amj = circleArea(jetD(tune.mainJet));
  const An = Math.max(1e-9, needleAnnulusAt(geo, tune, liftM));
  st.needleAnnulus = An;
  st.needleDiam = needleDiameterAt(geo, tune, liftM);
  const Amaj = circleArea(jetD(tune.mainAirJet));
  st.liftHead = geo.jetHeadM + drop;
  const rc = st.reCache;
  const cdMj = jetCd(0.8, geo.mainJetLenM / Math.max(1e-4, jetD(tune.mainJet)), rc.main);
  // Кольцевой зазор: гидравлический диаметр = Dр − dи, длинный канал.
  const dh = Math.max(2e-5, geo.needleJetD - st.needleDiam);
  const cdN = jetCd(0.75, Math.min(8, 0.006 / dh), rc.needle);
  const rhoA = p0 / (R_AIR * T0);
  const bleedRho = rhoA / Math.max(1e-3, geo.bleedSlip);
  let bleedAir = 0;
  const required = (mf: number): number => {
    const a = cdMj * Amj;
    const dpJet = (mf * mf) / (2 * rhoF * a * a);
    const dAir = Math.max(0, dpJet - rhoF * G * geo.bleedDepthM);
    const ma = dAir > 0 ? airOrifice(0.7 * Amaj, p0, p0 - dAir, T0) : 0;
    bleedAir = ma;
    const m = mf + ma;
    const rhoE = m > 0 ? m / (mf / rhoF + ma / bleedRho) : rhoF;
    const b = cdN * An;
    const dpN = (m * m) / (2 * rhoE * b * b);
    const head = G * (geo.jetHeadM + drop) * (ma > 0 ? 0.5 * (rhoF + Math.min(rhoF, rhoE)) : rhoF);
    return head + dpJet + dpN;
  };
  // Инерция: Δp = (Σ L/A)·dṁ/dt.
  const inert = geo.mainJetLenM / Amj + geo.needleJetLenM / An + geo.wellLenM / geo.wellAreaM2;
  {
    const m0 = st.mainFlow;
    const r0 = required(m0);
    const eps = Math.max(1e-7, 0.01 * m0);
    const dr = (required(m0 + eps) - r0) / eps;
    const drive = (signal - r0) * (pickup > 0 ? 1 : 0);
    let m1 = m0 + (dt * drive) / (inert + dt * Math.max(0, dr));
    if (signal * pickup <= required(0) && m1 < 0) m1 = 0;
    st.mainFlow = Math.max(0, m1);
    required(st.mainFlow);
    st.mainBleedAir = bleedAir;
    if (st.mainFlow > 0) {
      rc.main = (4 * st.mainFlow) / (rhoF * Math.PI * jetD(tune.mainJet) * nu);
      rc.needle = (st.mainFlow / rhoF) * dh / (An * nu);
    }
  }

  // ── Система ХХ (эмульсионная камера, выход за золотником, байпас под кромкой). ──
  st.pilotSolveT += dt;
  if (st.pilotSolveT >= 1e-4) {
    const hdt = st.pilotSolveT;
    st.pilotSolveT = 0;
    const P = geo.pilot;
    const Apj = P.jetCal * circleArea(jetD(tune.pilotJet));
    // Байпас под золотником: отверстие заподлицо в дне, видит разрежение потока в своём сечении.
    const hB = liftM + P.bypassFrac * tune.cutaway * geo.cutawayUnitM;
    const depBypass = 1.3 * stationDepression(Math.max(1e-7, segArea(geo.boreM, hB)), env.mAir, p0, T0);
    const sinks: EmulsionSink[] = [];
    let air: number;
    const Aout = 0.75 * circleArea(P.outletD);
    if (P.fuelScrew) {
      // FCR: эмульсия идёт через топливный винт к выходу ХХ; байпас — до винта.
      const As = 0.7 * screwArea(P.fuelScrew, tune.fuelScrew ?? 1.75);
      const ser = As > 0 ? 1 / Math.sqrt(1 / (As * As) + 1 / (Aout * Aout)) : 0;
      sinks.push({ cdA: ser, dep: manDep });
      air = 0.7 * circleArea(jetD(tune.pilotAirJet ?? 100));
    } else {
      sinks.push({ cdA: Aout, dep: manDep });
      air = 0.7 * screwArea(P.airScrew as ScrewSpec, tune.airScrew ?? 1.5);
    }
    sinks.push({ cdA: 0.7 * P.bypassN * circleArea(P.bypassD), dep: depBypass });
    const re = { v: rc.pilot };
    const headP = rhoF * G * (P.headM + drop);
    const sol = solveEmulsion(Apj, 8, headP, air, sinks, p0, T0, rhoF, nu, re);
    rc.pilot = re.v;
    const target = sol.fuel * pickup;
    st.pilotFlow += (target - st.pilotFlow) * Math.min(1, hdt / P.tau);
    st.pilotDep = sol.dep;
    st.pilotAir = sol.air;

    // ── Пусковая система (подсос): свой жиклёр и колодец, выход за золотником. ──
    if (geo.starter) {
      const S = geo.starter;
      if (env.choke) {
        const solS = solveEmulsion(S.jetCal * circleArea(jetD(tune.starterJet ?? 72)), 8, rhoF * G * (S.headM + drop), 0.75 * circleArea(S.airD), [{ cdA: 0.75 * circleArea(S.outletD), dep: manDep }], p0, T0, rhoF, nu, { v: 400 });
        // Колодец: запас бензина высасывается первым — богатая «порция» на первых оборотах.
        const wellOut = manDep > 2000 ? st.starterWell * Math.min(1, hdt / 0.35) : 0;
        st.starterWell -= wellOut;
        st.starterFlow = solS.fuel * pickup + wellOut / hdt;
      } else {
        st.starterFlow = 0;
        // Колодец доливается из камеры через пусковой жиклёр (секунды).
        const cap = S.wellM3 * rhoF;
        st.starterWell = Math.min(cap, st.starterWell + hdt * cap * 0.25 * pickup);
      }
    }
    // ── Power jet: распылитель в потолке перед золотником, открыт потоку при высоком подъёме. ──
    if (geo.power && (tune.powerJet ?? 0) > 0) {
      const W = geo.power;
      const expo = clamp((env.lift - W.openFrom) / (W.openTo - W.openFrom), 0, 1);
      const sigP = W.signalCp * expo * stationDepression(circleArea(geo.boreM), env.mAir, p0, T0) - rhoF * G * (W.headM + drop);
      const Apw = circleArea(jetD(tune.powerJet ?? 0));
      const cd = jetCd(0.8, 3, rc.power);
      const tgt = sigP > 0 ? cd * Apw * Math.sqrt(2 * rhoF * sigP) * pickup : 0;
      st.powerFlow += (tgt - st.powerFlow) * Math.min(1, hdt / W.tau);
      if (st.powerFlow > 0) rc.power = (4 * st.powerFlow) / (rhoF * Math.PI * jetD(tune.powerJet ?? 1) * nu);
    } else st.powerFlow = 0;
  }

  // ── Ускорительный насос: кулачок → пружина → диафрагма. ──
  let pumpOut = 0;
  if (geo.pump) {
    const U = geo.pump;
    const t0 = clamp(tune.pumpStart ?? 0, 0, 0.5);
    const cam = U.strokeM3 * clamp((env.lift - t0) / Math.max(0.05, U.endFrac - t0), 0, 1);
    if (cam < st.pumpV) {
      // Ручку сбросили: пружина возвращает диафрагму, камера насоса доливается через впускной клапан.
      st.pumpV = Math.max(cam, st.pumpV - U.refillM3s * dt);
      st.pumpP = 0;
      st.pumpFlow = 0;
      st.pumpLeak = 0;
    } else {
      const p = U.springPaPerM3 * (cam - st.pumpV);
      const noz = p > U.crackPa ? 0.7 * circleArea(U.nozzleD) * Math.sqrt((2 * (p - U.crackPa)) / rhoF) : 0;
      const leak = 0.7 * U.leakCal * circleArea(jetD(tune.leakJet ?? 70)) * Math.sqrt((2 * p) / rhoF);
      let dV = (noz + leak) * dt;
      const room = cam - st.pumpV;
      const k = dV > room ? room / dV : 1;
      dV *= k;
      st.pumpV += dV;
      st.pumpP = p;
      st.pumpFlow = noz * k * rhoF;
      st.pumpLeak = leak * k * rhoF;
      pumpOut = st.pumpFlow * dt;
    }
  }

  // ── Итог, камера. ──
  const flow = st.mainFlow + st.pilotFlow + st.powerFlow + st.starterFlow;
  let dm = Math.max(0, flow * dt);
  dm = Math.min(st.bowlFuel, dm);
  pumpOut = Math.min(Math.max(0, st.bowlFuel - dm), pumpOut);
  st.bowlFuel -= dm + pumpOut;
  st.fuelFlow = flow + pumpOut / Math.max(dt, 1e-9);
  // Игольчатый клапан поплавка: открыт тем сильнее, чем ниже уровень.
  const valve = clamp((closeLvl - bowlLevel(geo, st, rhoF)) / B.valveBandM, 0, 1);
  st.inflow = st.tapOpen ? B.tapFlowMax * valve : 0;
  st.bowlFuel += st.inflow * dt;
  const k = Math.min(1, dt / 0.15);
  const a = st.avg;
  a.pilot += (st.pilotFlow - a.pilot) * k;
  a.main += (st.mainFlow - a.main) * k;
  a.power += (st.powerFlow - a.power) * k;
  a.starter += (st.starterFlow - a.starter) * k;
  a.pump += (st.pumpFlow - a.pump) * Math.min(1, dt / 0.05);
  st.signalAvg += (signal - st.signalAvg) * k;
  return { fuel: dm + pumpOut, pumpFuel: pumpOut };
}

/** Эквивалентный жиклёр (номер) для сечения, м² — для индикации. */
export function areaToJetNumber(a: number): number {
  return Math.round(Math.sqrt((4 * Math.max(0, a)) / Math.PI) * 1e5);
}
