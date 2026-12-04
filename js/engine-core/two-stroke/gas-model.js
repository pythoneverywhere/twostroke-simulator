import { REG } from "../registry.ts";
import { engineSound } from "../sound-sink.ts";
import { getExhaustOpenAreaM2, getExhaustWindowSpec } from "./cylinder-section.js";
import { CARB_CALIBRATION_AFR, addBellFuel, carbState, initCarburetor, stepCarburetor } from "./carburetor.ts";
import { addThermalHeat, getBearingFmep, getCylinderHeatTransferCoeff, getFilmEvapRate, getFuelDepositFraction, getHohenbergSpeedFactor, getKnockDelaySec, getLeanLimitPhi, getOilViscosityFactor, getRingLeakArea, getScuffFmep, initEngineThermal, readThermalSettings, stepEngineThermal, thermalSpec, updateSeizure } from "./thermal.js";
import { engineWear, getWearGasketLeakM2, getWearKnockAmp, getWearPlugFactor, getWearReedLeakM2, getWearSealLeakM2, isEngineWearLocked, stepEngineWear } from "./wear.js";
import { ambientPressure, engine, engineGeom, isKillSwitchActive } from "./engine-state.ts";
import { engineBuild, onEngineBuildChange } from "../parts/engine-build.ts";
import { EXHAUST_PORT_HALF_WIDTH, TRANSFER_SIDE_DUCT_DEPTH_MM, angleToDegrees, clamp01, getPassThroughOpenings, getPistonY, getTransferPortLayout, getTransferWindowBounds } from "./engine-geometry.ts";
import { getThrottle, kickStarterTorque, recordChamberRatioSample } from "./controls.ts";
import { getIgnitionAdvanceDeg } from "./ignition.ts";
import { EngineModel } from "../geometry/engine-model.js";
import { PhysicsRng } from "../physics-rng.ts";
import { coreClock, coreSim, coreTune } from "../env.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "P_AMB_SEA", { get: () => P_AMB_SEA, configurable: true, enumerable: true });
Object.defineProperty(REG, "P_AMB", { get: () => P_AMB, set: (v) => { P_AMB = v; }, configurable: true, enumerable: true });
Object.defineProperty(REG, "RHO_AMB", { get: () => RHO_AMB, configurable: true, enumerable: true });
Object.defineProperty(REG, "AFR_STOICH", { get: () => AFR_STOICH, configurable: true, enumerable: true });
Object.defineProperty(REG, "engineSpec", { get: () => engineSpec, configurable: true, enumerable: true });
Object.defineProperty(REG, "gasModel", { get: () => gasModel, configurable: true, enumerable: true });
REG.getThrottleArea = getThrottleArea;
REG.getEngineDimensions = getEngineDimensions;
REG.getTimeScale = getTimeScale;
REG.prepareGasModel = prepareGasModel;

/**
 * Термодинамическая модель двухтактного двигателя (filling & emptying, 0D).
 *
 * Каждый объём (впуск, картер, цилиндр, выпуск) хранит массу воздуха / топлива / продуктов
 * сгорания и внутреннюю энергию. Давление НЕ задаётся вручную, а следует из состояния газа:
 *     p = m·R·T / V,   T = U / (m·cv)
 * Газ перетекает между объёмами через окна по уравнению истечения сжимаемого газа
 * (с запиранием потока при критическом перепаде). Площади окон берутся из геометрии:
 * насколько поршень открыл окно в нарисованном цилиндре.
 *
 *   атмосфера ─[золотник карбюратора; топливо из жиклёров — carburetor.js]→ впуск ─[лепестки]→ картер ─[перепуск]→ цилиндр ─[окно выпуска]→ канал выпуска + резонатор (1D, exhaust-pipe.js) → атмосфера
 *
 * Лепестки — пружина с массой, которую открывает перепад давлений.
 * Сгорание — функция Вибе (тепловыделение растянуто по углу), с пропусками при плохой смеси.
 * Коленвал — I·dω/dt = (p_цил − p_картер)·S_поршня·dx/dθ − трение.
 * Выпуск — резонатор: нестационарная 1D-газодинамика трубы переменного сечения (exhaust-pipe.js).
 *
 * Интегрирование мелким шагом (≈0.6° коленвала, 10–25 мкс), т.е. сотни подшагов на кадр —
 * фазы газораспределения больше не "проскакиваются".
 */

// Постоянные «среднего» газа: ими пользуются 1D-труба (выхлоп при 600–1000 К, где γ ≈ 1.33–1.35)
// и функция истечения. Объёмы 0D-модели считают свойства по составу и температуре (ниже).
const GAS_R = 287.0;
const GAS_GAMMA = 1.35;
const GAS_CV = GAS_R / (GAS_GAMMA - 1);
const GAS_CP = GAS_CV + GAS_R;
// Атмосферное давление на уровне моря; текущее (с высотой над уровнем моря) — P_AMB,
// его обновляет readThermalSettings (thermal.js).
const P_AMB_SEA = 101325;
let P_AMB = P_AMB_SEA;
const T_AMB = 293;
// Плотность воздуха при стандартных условиях: опорная величина калибровки карбюратора
// (сечения жиклёров — «железо», от погоды не зависят).
const RHO_AMB = P_AMB_SEA / (GAS_R * T_AMB);

/*
 * Рабочее тело: три компонента — воздух (a), пары бензина (f), продукты сгорания (b).
 * У каждого своя газовая постоянная и теплоёмкость cv(T) = A + B·T (линейная аппроксимация
 * таблиц JANAF в диапазоне 300–3000 К). Внутренняя энергия всех компонентов при 298 К
 * одинакова (на килограмм) — тогда превращение смеси в продукты при 298 К выделяет ровно
 * низшую теплоту сгорания, а сама теплота добавляется отдельно (LHV).
 *   воздух:   cv 718 Дж/(кг·К) при 298 К → 962 при 2000 К (γ 1.40 → 1.30);
 *   пары бензина (M ≈ 100): R = 83, cv 1540 → 2820 при 800 К (выше 1000 К не растёт);
 *   продукты стехиометрического сгорания (M ≈ 28.7): R = 290, «замороженный» состав
 *   cv 797 → 1215 при 2500 К, плюс диссоциация CO₂ и H₂O выше ~1800 К: эффективная добавка
 *   к внутренней энергии k·(T − 1800)², которая на расширении возвращается (рекомбинация).
 * Итог: свежая смесь γ ≈ 1.36 (300 К) → 1.31 (700 К); продукты γ ≈ 1.32 (800 К), 1.25 (2000 К),
 * 1.20 (2500 К). Адиабатное сгорание при V = const из 700 К с 15% остаточных газов ≈ 2800 К.
 */
const GAS_SP_R = { a: 287.0, f: 83.0, b: 290.0 };
const GAS_SP_A = { a: 675, f: 780, b: 740 };
const GAS_SP_B = { a: 0.1435, f: 2.55, b: 0.19 };
const GAS_FUEL_CV_CAP_T = 1000;
const GAS_DISSOC_T0 = 1800;
const GAS_DISSOC_K = 0.15;
const GAS_U_REF = 718 * 298;
const GAS_T_REF = 298;

/** Внутренняя энергия компонента на кг при T, Дж/кг. */
function gasSpeciesU(A, B, T) {
  return GAS_U_REF + A * (T - GAS_T_REF) + 0.5 * B * (T * T - GAS_T_REF * GAS_T_REF);
}
function gasFuelU(T) {
  if (T <= GAS_FUEL_CV_CAP_T) return gasSpeciesU(GAS_SP_A.f, GAS_SP_B.f, T);
  return gasSpeciesU(GAS_SP_A.f, GAS_SP_B.f, GAS_FUEL_CV_CAP_T) + (GAS_SP_A.f + GAS_SP_B.f * GAS_FUEL_CV_CAP_T) * (T - GAS_FUEL_CV_CAP_T);
}
function gasBurnedU(T) {
  const d = T > GAS_DISSOC_T0 ? GAS_DISSOC_K * (T - GAS_DISSOC_T0) * (T - GAS_DISSOC_T0) : 0;
  return gasSpeciesU(GAS_SP_A.b, GAS_SP_B.b, T) + d;
}
function gasFuelCv(T) {
  return GAS_SP_A.f + GAS_SP_B.f * Math.min(T, GAS_FUEL_CV_CAP_T);
}
function gasBurnedCv(T) {
  return GAS_SP_A.b + GAS_SP_B.b * T + (T > GAS_DISSOC_T0 ? 2 * GAS_DISSOC_K * (T - GAS_DISSOC_T0) : 0);
}

/** Внутренняя энергия смеси масс a, f, b (кг) при T, Дж. */
function gasMixU(a, f, b, T) {
  return a * gasSpeciesU(GAS_SP_A.a, GAS_SP_B.a, T) + f * gasFuelU(T) + b * gasBurnedU(T);
}
/** Теплоёмкость смеси при постоянном объёме, Дж/К. */
function gasMixCv(a, f, b, T) {
  return a * (GAS_SP_A.a + GAS_SP_B.a * T) + f * gasFuelCv(T) + b * gasBurnedCv(T);
}
/** Σ m_k·R_k, Дж/К: p·V = (Σ m_k·R_k)·T. */
function gasMixMR(a, f, b) {
  return a * GAS_SP_R.a + f * GAS_SP_R.f + b * GAS_SP_R.b;
}
/** Удельная энтальпия смеси с массовыми долями fa, ff, fb при T, Дж/кг. */
function gasMixH(fa, ff, fb, T) {
  return gasMixU(fa, ff, fb, T) + gasMixMR(fa, ff, fb) * T;
}
/** Показатель адиабаты смеси при T. */
function gasMixGamma(a, f, b, T) {
  return 1 + gasMixMR(a, f, b) / Math.max(1e-15, gasMixCv(a, f, b, T));
}
const GAS_T_MIN = 150;
const GAS_T_MAX = 4500;
/** Температура по внутренней энергии (метод Ньютона от прошлой температуры), К. */
function gasSolveT(a, f, b, U, Tguess) {
  let T = Tguess > GAS_T_MIN && Tguess < GAS_T_MAX ? Tguess : 600;
  for (let it = 0; it < 8; it += 1) {
    const g = gasMixU(a, f, b, T) - U;
    const d = gasMixCv(a, f, b, T);
    const dT = g / Math.max(1e-15, d);
    T -= dT;
    if (T < GAS_T_MIN) T = GAS_T_MIN;
    else if (T > GAS_T_MAX) T = GAS_T_MAX;
    if (Math.abs(dT) < 0.02) break;
  }
  return T;
}
function getAmbientTempK() {
  return typeof REG.engineThermal !== "undefined" && REG.engineThermal.initialized ? REG.engineThermal.ambientK : T_AMB;
}
const FUEL_LHV = 43.5e6;
const FUEL_LATENT_HEAT = 350e3;
const AFR_STOICH = 14.7;
// Шаг ≈ 0.6° коленвала, но не крупнее 2.5e-5 с (устойчивость явной схемы для малых объёмов).
const PHYS_DT = 1e-5;
const PHYS_DT_MAX = 2.5e-5;
const PHYS_STEP_DEG = 0.6;
const MAX_PHYS_STEPS_PER_FRAME = 4000;
// «Упрощённая физика» (слабые устройства): шаг по углу вдвое крупнее. Предел 2.5e-5 с тот же,
// что и в полной: крупнее явная схема в малых объёмах неустойчива (на 2500 об/мин при 4e-5 с
// модель разваливается), поэтому выигрыш — на средних и высоких оборотах. У стоящего мотора
// шаг ещё крупнее (вал не вращается, в объёмах идут только медленные утечки и остывание).
const PHYS_STEP_DEG_SIMPLIFIED = 1.2;
const PHYS_DT_SIMPLIFIED = 1.6e-5;
const PHYS_DT_MAX_SIMPLIFIED = PHYS_DT_MAX;
const PHYS_DT_STOPPED_SIMPLIFIED = 1e-4;

function isSimplifiedPhysics() {
  return coreSim().simplifiedPhysics;
}

/** Целевой шаг физики, с, при угловой скорости omega (рад/с). */
function getPhysStepTarget(omega) {
  if (!isSimplifiedPhysics()) {
    return Math.max(PHYS_DT, Math.min(PHYS_DT_MAX, ((PHYS_STEP_DEG * Math.PI) / 180) / Math.max(1, omega)));
  }
  // Стоит, давления не меняются, и не крутится стартером (кик сам поднимает engine.rpm до начала
  // кадра). Сразу после остановки идёт перераспределение топлива — там шаг обычный.
  if (!(omega > 0) && gasModel.stoppedSec > 1 && isGasQuiescent()
    && !(typeof REG.isElectricStarterEnabled === "function" && REG.isElectricStarterEnabled())) {
    return PHYS_DT_STOPPED_SIMPLIFIED;
  }
  return Math.max(PHYS_DT_SIMPLIFIED, Math.min(PHYS_DT_MAX_SIMPLIFIED, ((PHYS_STEP_DEG_SIMPLIFIED * Math.PI) / 180) / Math.max(1, omega)));
}

/**
 * Газ в двигателе успокоился: давления во впуске, картере и цилиндре за прошлый кадр почти не
 * менялись (< 2 кПа/с). Запертый горячий газ после остановки остывает минутами — это медленный
 * процесс, его крупный шаг считает так же; переток между объёмами — быстрый, там шаг обычный.
 */
const GAS_QUIET_RATE_PA_S = 2000;
function isGasQuiescent() {
  const q = gasModel.quiet;
  return Boolean(q && q.rate < GAS_QUIET_RATE_PA_S);
}

/** Скорость изменения давлений за кадр (для isGasQuiescent). */
function trackGasQuietness(dt) {
  const v = gasModel.vol;
  const q = gasModel.quiet || (gasModel.quiet = { pi: v.intake.p, pk: v.crank.p, pc: v.cyl.p, rate: Infinity });
  if (dt > 0) {
    const d = Math.max(Math.abs(v.intake.p - q.pi), Math.abs(v.crank.p - q.pk), Math.abs(v.cyl.p - q.pc));
    q.rate = d / dt;
  }
  q.pi = v.intake.p;
  q.pk = v.crank.p;
  q.pc = v.cyl.p;
}
const ORIFICE_PR_CRIT = Math.pow(2 / (GAS_GAMMA + 1), GAS_GAMMA / (GAS_GAMMA - 1));
const ORIFICE_PSI_CHOKED = Math.sqrt(GAS_GAMMA * Math.pow(2 / (GAS_GAMMA + 1), (GAS_GAMMA + 1) / (GAS_GAMMA - 1)));
const ORIFICE_PR_LINEAR = 0.99;

// Параметры "железа", которых нет в 2D-рисунке (третье измерение и т.п.).
const engineSpec = {
  strokeM: 0.0545,                 // ход поршня YZ125; задаёт масштаб px → м
  intakeVolume: 90e-6,             // карбюратор + патрубок + reed-блок, м³
  carbBoreM: 0.038,                // диффузор карбюратора (Keihin PWK 38, как на YZ125)
  // Проходное сечение лепестков — у лепесткового клапана из каталога (engineBuild.reed.maxAreaM2).
  ringLeakAreaM2: 0.12e-6,         // прорыв газов через кольца
  cd: { throttle: 0.82, reed: 0.62, transfer: 0.66, exhaust: 0.72, ring: 0.6 },
  // Температуры стенок не заданы: их считает тепловая модель (thermal.js).
  wallH: { intake: 40 },
  // Момент инерции вращающихся частей на оси коленвала — у коленвала из каталога
  // (engineBuild.crankInertiaKgM2; штатный YZ125: щёки Ø112 ≈19 мм с облегчениями и шейки ≈0.0034,
  // внутренний ротор магнето ≈0.0008 — итого 0.0042 кг·м²). Корзина сцепления крутится от первички
  // всегда — она добавляется приведённой (÷ передаточное²) в трансмиссии (drivetrain.js) и здесь,
  // в упрощённой модели.
  // Ограничитель CDI (отсечка искры) — опция в «Зажигании», по умолчанию выключен:
  // без него обороты ограничивает физика (наполнение падает, трение растёт, IMEP = FMEP).
  revLimiterDefaultRpm: 12000,
  // Скорость сгорания: S_T ∝ u′^¾ (Зимонт), u′ ∝ оборотам → угол сгорания ∝ n^¼.
  burnRefRpm: 6000,
  burnRpmExp: 0.25,
  minSparkRpm: 120,                // магнето не даёт искру ниже этих оборотов
  wiebeA: 5.0,
  wiebeM: 2.0
};

// Собранный двигатель: ничего не открыто, всё на месте (engine-assembly.js может отсутствовать).
const ASSEMBLY_PHYSICS_COMPLETE = Object.freeze({
  noSpark: false, cylVentArea: 0, crankVentArea: 0, noPiston: false, noCylinder: false, crankLocked: false, reedOut: false, plugOut: false
});

function makeGasVolume(name, V, T = getAmbientTempK()) {
  const m = (P_AMB * V) / (GAS_SP_R.a * T);
  return { name, V, a: m, f: 0, b: 0, m, U: gasMixU(m, 0, 0, T), p: P_AMB, T, R: GAS_SP_R.a, wallArea: 6 * Math.pow(V, 2 / 3) };
}

/** Внутренняя энергия объёма по его составу при температуре T (после смены состава «вручную»). */
function setGasVolumeTemperature(v, T) {
  v.T = T;
  v.U = gasMixU(v.a, v.f, v.b, T);
  refreshGasVolume(v);
}

function refreshGasVolume(v) {
  v.a = Math.max(0, v.a);
  v.f = Math.max(0, v.f);
  v.b = Math.max(0, v.b);
  v.m = v.a + v.f + v.b;
  if (v.m < 1e-12) {
    v.m = 1e-12;
    v.a = 1e-12;
  }
  const T = gasSolveT(v.a, v.f, v.b, v.U, v.T);
  // Упёрлись в предел — энергию приводим к нему (иначе T «застрянет» вне таблиц).
  if (T <= GAS_T_MIN || T >= GAS_T_MAX) v.U = gasMixU(v.a, v.f, v.b, T);
  v.T = T;
  const mR = gasMixMR(v.a, v.f, v.b);
  v.R = mR / v.m;
  v.p = (mR * T) / Math.max(1e-9, v.V);
}

function computeOrificePsi(r) {
  if (r <= ORIFICE_PR_CRIT) return ORIFICE_PSI_CHOKED;
  const g = GAS_GAMMA;
  return Math.sqrt(Math.max(0, (2 * g / (g - 1)) * (Math.pow(r, 2 / g) - Math.pow(r, (g + 1) / g))));
}
// Таблица функции истечения ψ(pr): Math.pow на каждом из ~10⁵ шагов в секунду слишком дорог.
const ORIFICE_PSI_TABLE_N = 2048;
const ORIFICE_PSI_TABLE = (() => {
  const t = new Float64Array(ORIFICE_PSI_TABLE_N + 1);
  const psiLin = computeOrificePsi(ORIFICE_PR_LINEAR);
  for (let i = 0; i <= ORIFICE_PSI_TABLE_N; i += 1) {
    const r = i / ORIFICE_PSI_TABLE_N;
    // Около pr→1 функция ведёт себя как √(1−pr) (бесконечная производная) — линеаризуем,
    // чтобы явная схема оставалась устойчивой при малых перепадах.
    t[i] = r > ORIFICE_PR_LINEAR ? psiLin * (1 - r) / (1 - ORIFICE_PR_LINEAR) : computeOrificePsi(r);
  }
  return t;
})();

/**
 * Массовый расход через отверстие, кг/с. >0 — из стороны 1 в сторону 2.
 * R1, R2 — газовые постоянные газа по сторонам (у паров бензина и продуктов она своя).
 * Функция истечения ψ — при γ = 1.35 (от γ в диапазоне 1.25–1.4 она меняется на ~2%).
 */
function orificeMassFlow(cdA, p1, T1, p2, T2, R1 = GAS_R, R2 = GAS_R) {
  if (!(cdA > 0)) return 0;
  let sign = 1;
  let pu = p1;
  let Tu = T1;
  let Ru = R1;
  let pd = p2;
  if (p2 > p1) {
    sign = -1;
    pu = p2;
    Tu = T2;
    Ru = R2;
    pd = p1;
  }
  const fi = Math.max(0, pd / pu) * ORIFICE_PSI_TABLE_N;
  const i0 = Math.min(ORIFICE_PSI_TABLE_N - 1, Math.floor(fi));
  const psi = ORIFICE_PSI_TABLE[i0] + (ORIFICE_PSI_TABLE[i0 + 1] - ORIFICE_PSI_TABLE[i0]) * (fi - i0);
  return sign * cdA * pu / Math.sqrt(Ru * Tu) * psi;
}

function makeFlowAccumulator() {
  return { m: 0, a: 0, f: 0, b: 0 };
}

const gasModel = {
  initialized: false,
  // Модель создана до первого тика (prepareGasModel): первый тик пересоздаёт её из состояния
  // на тот момент — прогрев, условия, кик между init и первым тиком учитываются как раньше.
  provisional: false,
  mPerPx: 0.0004,
  boreM: 0.058,
  pistonArea: 0.0026,
  displacement: 1.45e-4,
  strokeM: 0.0545,
  clearanceVolume: 2e-5,
  crankcaseMinVolume: 3.6e-4,
  theta: 0,
  totalAngle: 0,
  stepDt: PHYS_DT,
  omega: 0,
  vol: null,
  reed: { x: 0, v: 0 },
  // Свежий заряд, вошедший через перепуск за текущее открытие окна, — он стоит у окон
  // и при обратном потоке уходит в картер первым (двухзонная модель вместо идеального смешения).
  // Свой «стек» у каждого перепускного канала (A, B, бустер C) — см. trDucts.
  trDucts: [],
  // Продувка по геометрии окон (getScavengeSpec): показатель вытеснения и короткое замыкание.
  scav: null,
  scShortMdot: 0,     // свежий заряд, идущий от окон прямо в выпуск, кг/с (прошлый шаг)
  exMdotPrev: 0,      // расход в окно выпуска на прошлом шаге, кг/с
  tumble: 0,          // интенсивность петлевого вихря для визуализации (0…1, flow-field.js)
  burn: { active: false, start: 0, duration: 1, fuelTotal: 0, xbPrev: 0, lastStartRev: -1, knockI: 0, knocked: false,
    prog: 0, lastAngle: 0, slRef: 1, ccv: 1, residual: 0, quenched: false },
  // Обратная вспышка в картер: пламя, не догоревшее к открытию перепуска, поджигает
  // свежую смесь в каналах и картере («чихает в карбюратор»).
  crankBurn: { active: false, prog: 0, heatTotal: 0, fuelTotal: 0, airTotal: 0, xbPrev: 0, events: 0, lastRev: -1 },
  // Статистика пропусков/недожогов за последние циклы (для HUD).
  // Скользящие доли за ~10 циклов (для HUD): пропуски, недогорание, обратные вспышки,
  // недогоревшая к открытию выпуска доля заряда.
  combustionStats: { misfires: 0, quenched: 0, backfires: 0, cycles: 0,
    misRate: 0, quenchRate: 0, backfireRate: 0, lateBurn: 0, eoSampled: true, backfiredThisCycle: false },
  knockBoost: 1,                 // всплеск теплоотдачи после детонационной волны
  ports: { exTop: 0, exBottom: 0, trTop: 0, trBottom: 0, tr: [], areas: { throttle: 0, reed: 0, transfer: 0, trSide: 0, exhaust: 0 } },
  frame: null,
  // Суммы за текущий тик (обнуляются в начале каждого тика): физика берёт приращения тика
  // отсюда, а не разностью кадровых сумм — иначе результат зависел бы в последних знаках от
  // того, сколько тиков пришлось на кадр (повтор и сервер — ТЗ Э1.11).
  tickSums: { throttle: makeFlowAccumulator(), fuelIn: 0, filmDrain: 0 },
  cycle: null,
  lastTrappedAfr: null,
  lastResidualFraction: 0,
  lastMisfire: false,
  lastSparkP: 0,
  lastSparkT: 0,
  lastIgnitionMargin: 0,
  // «Компрессометр»: максимум давления за оборот НМТ→НМТ без вспышки (прокрутка).
  compression: { peak: 0, fired: false, gaugePa: null },
  // Жидкий бензин: плёнка тяжёлых фракций в перепускных каналах и капли в цилиндре, кг.
  liquid: { duct: 0, cyl: 0, atSpark: 0 },
  lastImep: 0,
  portWave: { min: P_AMB, max: P_AMB },
  soundExQ: { a: 0, b: 0 },       // сглаженный расход из стингера для звука
  avgTorque: 0,
  avgPower: 0,
  // Диностенд: если задано (рад/с), вал вращается с этой скоростью — идеальный тормоз с
  // регулятором оборотов. Момент, который он поглощает, = эффективный момент двигателя.
  fixedOmega: null,
  // Накопительные счётчики с пуска (не сбрасываются): по их приращениям за окно измерения
  // стенд считает средние эффективный и индикаторный момент, расходы воздуха и топлива.
  totals: { brakeWork: 0, indicatedWork: 0, angle: 0, time: 0, air: 0, fuel: 0 },
  deliveryRatio: 0,
  trappingEfficiency: 0,
  geometricCompressionRatio: 0,
  trappedCompressionRatio: 0,
  primaryCompressionRatio: 1.38
};

function resetFrameAccumulators() {
  gasModel.frame = {
    dt: 0,
    throttle: makeFlowAccumulator(),
    reed: makeFlowAccumulator(),
    transfer: makeFlowAccumulator(),   // бустер C — окно в плоскости разреза
    trSide: makeFlowAccumulator(),     // боковые окна A и B (за плоскостью разреза)
    exhaust: makeFlowAccumulator(),
    outlet: makeFlowAccumulator(),
    // Разобранный мотор (engine-assembly.js): что ушло наружу через отверстие свечи / открытый
    // цилиндр и через раскрытый картер (+ наружу, − внутрь).
    cylVent: makeFlowAccumulator(),
    crankVent: makeFlowAccumulator(),
    burnedFuel: 0,
    fuelIn: 0,
    filmDrain: 0,
    pistonYStart: getPistonY(),
    pistonYEnd: getPistonY()
  };
}

function resetCycleAccumulators() {
  gasModel.cycle = {
    work: 0,
    angle: 0,
    time: 0,
    airInducted: 0,
    freshDelivered: 0,
    fuelDelivered: 0,
    fuelEscaped: 0,
    fuelReturned: 0,
    freshEscaped: 0,
    pPortMin: Infinity,
    pPortMax: 0
  };
}

// Третье измерение картера (на рисунке его нет): ширина полости и щёк коленвала
// в долях диаметра цилиндра, глубина перепускного канала, пустота внутри поршня.
const crankcaseSpec = {
  caseWidthPerBore: 1.1,       // внутренняя ширина картера между коренными подшипниками
  // Щёки (радиус, толщина в долях Ø цилиндра, зазор до картера, доля металла в диске) — у
  // коленвала из каталога: engineBuild.webRadiusM / webThickPerBore / webGapM / webFillFrac.
  rodVolumeM3: 10e-6,          // шатун, нижняя головка, палец
  pistonHollowFrac: 0.45       // доля объёма юбки, свободная внутри поршня
};

/**
 * Объём картера в НМТ, м³, из нарисованной геометрии: полость картера (эллипс × ширина)
 * минус две полноразмерные щёки и шатун, плюс перепускной канал и полость под днищем
 * поршня. Отсюда степень сжатия картера (Vнмт + Vh) / Vнмт.
 */
function getCrankcaseMinVolumeM3(dims) {
  const cs = crankcaseSpec;
  const M = dims.mPerPx;
  const rx = engineGeom.crankcaseRx * M;
  const ry = engineGeom.crankcaseRy * M;
  const caseW = cs.caseWidthPerBore * dims.boreM;
  const vCase = Math.PI * rx * ry * caseW;
  const B = engineBuild;
  const webR = Math.max(0, Math.min(B.webRadiusM, Math.min(rx, ry) - B.webGapM));
  const vWebs = 2 * Math.PI * webR * webR * Math.min(0.45 * caseW, B.webThickPerBore * dims.boreM) * B.webFillFrac;
  let vDuct = 0;
  for (const d of getTransferDuctSpecs(dims)) vDuct += d.L * d.A;
  const vPiston = dims.pistonArea * engineGeom.pistonHeight * M * cs.pistonHollowFrac;
  // Не меньше половины рабочего объёма: иначе явная схема картера теряет устойчивость.
  return Math.max(0.5 * dims.displacement, vCase - vWebs - cs.rodVolumeM3 + vDuct + vPiston);
}

/** Порог ограничителя CDI, об/мин, или Infinity, если ограничитель выключен. */
function getRevLimiterRpm() {
  const ign = coreTune().ignition;
  if (!ign.revLimiterOn) return Infinity;
  const v = ign.revLimiterRpm;
  return Number.isFinite(v) ? v : engineSpec.revLimiterDefaultRpm;
}

/**
 * Инерция на оси коленвала для шага газовой модели. В полной модели корзину сцепления
 * добавляет drivetrain.js; в упрощённой (мотор без трансмиссии) — добавляем её здесь.
 */
function getEngineInertiaKgM2() {
  const full = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const basket = !full && typeof REG.drivetrainSpec !== "undefined" ? REG.drivetrainSpec.basketInertia / (REG.drivetrainSpec.primary * REG.drivetrainSpec.primary) : 0;
  return engineBuild.crankInertiaKgM2 + basket;
}

function getExhaustPortWidthM() {
  const hw = EXHAUST_PORT_HALF_WIDTH;
  return gasModel.boreM * (0.5 + 0.35 * clamp01((hw - 12) / 28));
}

/**
 * Проходное сечение под плоским золотником, м². Ручка газа поднимает золотник линейно
 * (throttle — доля полного подъёма), а открытая часть круглого диффузора — сегмент круга
 * высотой h: A = R²·acos(1 − h/R) − (R − h)·√(2Rh − h²). Поэтому на малых открытиях сечение
 * растёт быстро (≈ h^1.5), а у верха — медленно. Закрытый золотник оставляет щель ≈0.8 мм².
 */
function getThrottleArea(throttle) {
  const R = 0.5 * engineSpec.carbBoreM;
  const h = 2 * R * clamp01(throttle);
  const leak = 0.8e-6;
  const seg = R * R * Math.acos(Math.max(-1, Math.min(1, 1 - h / R))) - (R - h) * Math.sqrt(Math.max(0, 2 * R * h - h * h));
  return leak + seg;
}

/**
 * Размеры двигателя по нарисованной геометрии. Масштаб px → м фиксирован (по геометрии
 * по умолчанию ход = engineSpec.strokeM), поэтому диаметр, ход, кубатура и степень сжатия
 * следуют за редактором геометрии.
 */
function getEngineDimensions() {
  const mPerPx = engineSpec.strokeM / EngineModel.DEFAULT_STROKE_PX;
  const boreM = Math.max(1, engineGeom.cylinderW - 32) * mPerPx;
  const strokeM = Math.max(1, engineGeom.pistonTravel) * mPerPx;
  const pistonArea = Math.PI * 0.25 * boreM * boreM;
  const displacement = pistonArea * strokeM;
  // Объём камеры сгорания: вытеснитель + чаша в головке над выпуклым днищем в ВМТ
  // (cylinder-section.js). Чаша подобрана под зазор «поршень в ВМТ — потолок cylinderY + 18»,
  // поэтому степень сжатия по-прежнему задаётся редактором геометрии.
  const chamberPx3 = REG.getCylinderSectionGeom().chamber.volumePx3;
  const clearanceVolume = Math.max(pistonArea * 2 * mPerPx, chamberPx3 * mPerPx * mPerPx * mPerPx);
  const exTop = getPassThroughOpenings().exhaust.y1;
  const trappedStrokePx = Math.max(0, exTop - engineGeom.pistonMinY);
  return {
    mPerPx,
    boreM,
    strokeM,
    pistonArea,
    displacement,
    clearanceVolume,
    geometricCompressionRatio: (clearanceVolume + displacement) / clearanceVolume,
    trappedCompressionRatio: 1 + (trappedStrokePx * mPerPx * pistonArea) / clearanceVolume
  };
}

/** Положение поршня и производная по углу (аналитически), px и px/рад. */
function getPistonKinematics(theta) {
  const crankOffsetRad = ((engineGeom.crankPinAngleOffsetDeg ?? 0) * Math.PI) / 180;
  const a = theta + crankOffsetRad;
  const R = engineGeom.crankRadius;
  const rodX = engineGeom.cylinderX + engineGeom.cylinderW * 0.5 + (engineGeom.rodXOffset ?? 0);
  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const pinX = engineGeom.crankcaseCx + sinA * R;
  const pinY = engineGeom.crankcaseCy - cosA * R;
  const dx = rodX - pinX;
  const reach = Math.sqrt(Math.max(1, engineGeom.rodLength * engineGeom.rodLength - dx * dx));
  const y = pinY - reach - (engineGeom.pistonPinH ?? engineGeom.pistonHeight); // днище = палец − компрессионная высота
  // d(pinY)/da = R·sin a;  d(reach)/da = dx·R·cos a / reach
  const dydth = R * sinA - (dx * R * cosA) / reach;
  return { y, dydth };
}

function updatePortWindowGeometry() {
  const tr = getTransferWindowBounds();
  const ex = getPassThroughOpenings().exhaust;
  const layout = getTransferPortLayout();
  gasModel.ports.trTop = layout.topMin;
  gasModel.ports.trBottom = tr.bottom;
  gasModel.ports.tr = layout.ports;
  gasModel.ports.exTop = ex.y1;
  gasModel.ports.exBottom = ex.y2;
  // Окна выпуска: главное (по хорде, скруглённые углы) и два дополнительных (cylinder-section.js).
  gasModel.ports.exSpec = getExhaustWindowSpec(engineSpec.strokeM / EngineModel.DEFAULT_STROKE_PX);
}

function initGasModel() {
  if (!REG.engineThermal.initialized) initEngineThermal();
  updatePortWindowGeometry();
  const dims = getEngineDimensions();
  gasModel.mPerPx = dims.mPerPx;
  gasModel.boreM = dims.boreM;
  gasModel.strokeM = dims.strokeM;
  gasModel.pistonArea = dims.pistonArea;
  gasModel.displacement = dims.displacement;
  // Зазор между поршнем в ВМТ и головкой — прямо из нарисованной геометрии.
  gasModel.clearanceVolume = dims.clearanceVolume;
  gasModel.geometricCompressionRatio = dims.geometricCompressionRatio;
  gasModel.trappedCompressionRatio = dims.trappedCompressionRatio;
  applyCrankcaseCompressionRatio();

  gasModel.theta = engine.crankAngle;
  gasModel.totalAngle = engine.totalAngle;
  gasModel.omega = (engine.rpm * 2 * Math.PI) / 60;
  const kin = getPistonKinematics(gasModel.theta);
  const x = (kin.y - engineGeom.pistonMinY) * gasModel.mPerPx;
  gasModel.vol = {
    intake: makeGasVolume("intake", engineSpec.intakeVolume),
    crank: makeGasVolume("crank", gasModel.crankcaseMinVolume + gasModel.pistonArea * (gasModel.strokeM - x)),
    cyl: makeGasVolume("cyl", gasModel.clearanceVolume + gasModel.pistonArea * x),
    exhaust: makeGasVolume("exhaust", 1e-4) // канал выпуска — первые ячейки 1D-трубы (syncExhaustDuctVolume)
  };
  gasModel.vol.cyl.wallArea = 0;
  // Заглушенный мотор: во впуске и картере осталась смесь от прошлой работы (как после
  // остановки/подсоса), в цилиндре и выпуске — воздух.
  const afr0 = CARB_CALIBRATION_AFR;
  for (const v of [gasModel.vol.intake, gasModel.vol.crank]) {
    // Смесь при атмосферном давлении: пары бензина легче по числу молей — масса чуть больше.
    const m = (P_AMB * v.V) / (((afr0 * GAS_SP_R.a + GAS_SP_R.f) / (afr0 + 1)) * v.T);
    v.f = m / (afr0 + 1);
    v.a = m - v.f;
    setGasVolumeTemperature(v, v.T);
  }
  // Газ в резонаторе: горячий выхлоп, если труба прогрета, иначе воздух.
  REG.initExhaustPipe(REG.engineThermal.T.pipe > 400 ? Math.max(400, REG.engineThermal.T.pipe + 80) : getAmbientTempK());
  REG.syncExhaustDuctVolume(gasModel.vol.exhaust);
  gasModel.reed.x = 0;
  gasModel.reed.v = 0;
  gasModel.burn.active = false;
  gasModel.burn.lastStartRev = -1;
  gasModel.crankBurn.active = false;
  gasModel.liquid.duct = 0;
  gasModel.liquid.cyl = 0;
  gasModel.liquid.atSpark = 0;
  gasModel.knockBoost = 1;
  initCarburetor();
  resetFrameAccumulators();
  resetCycleAccumulators();
  gasModel.initialized = true;
  gasModel.provisional = false;
}

/**
 * Газовая модель до первого тика (EngineCore.init, запуск экрана, сброс под новую геометрию):
 * объёмы, давления и труба есть сразу — выход ядра читается без исключений, рисование тоже.
 * До первого тика модель предварительная: первый тик создаёт её заново (initGasModel), как
 * раньше, когда она создавалась только там, — поэтому физика бит в бит прежняя, даже если
 * до первого тика мотор прогрели, сменили условия или провернули киком. Тепловая модель,
 * если её ещё не было, тоже остаётся несозданной: её создаст первый тик с актуальными условиями.
 */
function prepareGasModel() {
  if (gasModel.initialized) return;
  const thermalWasReady = REG.engineThermal.initialized;
  initGasModel();
  if (!thermalWasReady) REG.engineThermal.initialized = false;
  gasModel.provisional = true;
}

/**
 * Перепускные каналы как «газовые трубы» с инерцией — у каждой группы окон свой канал.
 * Бустер C: длина и толщина по нарисованному каналу, ширина = ширина окна. Боковые A и B:
 * огибают зеркало цилиндра, поэтому длиннее нарисованного канала (×1.15); сечение пары =
 * 2 × ширина окна × радиальная глубина канала в отливке.
 */
function getTransferDuctSpecs(dims) {
  const M = dims.mPerPx;
  let lenPx = 0;
  const path = engineGeom.purgePath || [];
  for (let i = 1; i < path.length; i += 1) lenPx += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  const halfW = engineGeom.purgeHalfWidth ?? engineGeom.transferHalfWidth ?? 15;
  const Lc = Math.max(0.03, lenPx * M);
  const depthSide = TRANSFER_SIDE_DUCT_DEPTH_MM * 1e-3;
  const out = [];
  for (const p of getTransferPortLayout().ports) {
    const w = p.widthMm * 1e-3;
    if (p.inPlane) out.push({ key: p.key, L: Lc, A: Math.max(1e-5, 2 * halfW * M * w) });
    else out.push({ key: p.key, L: 1.15 * Lc, A: Math.max(1e-5, p.count * w * depthSide) });
  }
  return out;
}

const smoothstep01 = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Продувка по направлению струй (петлевая продувка Шнюрле). Оценки по качественным
 * результатам продувочных стендов (Jante, Blair: «Design and Simulation of Two-Stroke Engines», гл. 3):
 * — боковые струи должны сходиться у задней стенки (напротив выпуска) и подниматься по ней
 *   к головке; струя, у которой горизонтальная составляющая смотрит к выпуску, уходит в него
 *   напрямую (короткое замыкание);
 * — бустер с подъёмом ≈50–60° заполняет «мёртвую» зону под свечой у задней стенки; плоский
 *   бустер бьёт через цилиндр прямо в окно выпуска;
 * — подъём боковых струй ≈10–20°: плоские стелются по днищу, крутые — сразу вверх у своей стенки.
 * Результат: доля короткого замыкания sc каждого окна (часть его потока сразу в выпуск, пока
 * выпуск открыт) и показатель k профиля вытеснения: доля свежего в уходящем газе = x^k.
 * Эффективная площадь окна = высота × ширина × cos(разворот) × cos(подъём): струя выходит
 * под углом к стенке, сечение поперёк потока меньше окна.
 */
function getScavengeSpec(ports) {
  let wSum = 0;
  let qAim = 0;
  let qUp = 0;
  const sc = {};
  const eff = {};
  let boost = null;
  for (const p of ports) {
    const aim = (p.aimDeg * Math.PI) / 180;
    const up = (p.upDeg * Math.PI) / 180;
    eff[p.key] = Math.max(0, Math.cos(aim)) * Math.max(0.05, Math.cos(up));
    if (p.inPlane) {
      boost = p;
      // Горизонтальная составляющая бустера смотрит прямо в выпуск.
      sc[p.key] = 0.01 + 0.35 * (1 - smoothstep01(20, 50, p.upDeg));
      continue;
    }
    // Направление струи в плане: внутренняя нормаль (азимут + 180°), развёрнутая на aim к задней
    // стенке. ux — проекция на ось к выпуску (−1 — прямо к задней стенке).
    const theta = ((p.azDeg + 180 - p.aimDeg) * Math.PI) / 180;
    const ux = Math.cos(theta) * Math.cos(up);
    sc[p.key] = 0.02 + 0.3 * smoothstep01(-0.55, 0.45, ux) + 0.08 * smoothstep01(30, 70, p.upDeg);
    const w = p.count * p.widthMm;
    wSum += w;
    qAim += w * smoothstep01(0.1, -0.8, ux);
    qUp += w * Math.exp(-(((p.upDeg - 14) / 25) ** 2));
  }
  qAim = wSum > 0 ? qAim / wSum : 0;
  qUp = wSum > 0 ? qUp / wSum : 0;
  const bore = gasModel.boreM * 1000 || 54;
  const qBoost = boost && boost.widthMm > 0
    ? 0.4 + 0.6 * Math.exp(-(((boost.upDeg - 55) / 22) ** 2)) * Math.min(1, Math.sqrt(boost.widthMm / (0.25 * bore)))
    : 0.4;
  const quality = clamp01(0.5 * qAim + 0.2 * qUp + 0.3 * qBoost);
  return { sc, eff, quality, kMix: 1.2 + 1.8 * quality };
}

function applyCrankcaseCompressionRatio() {
  const dims = getEngineDimensions();
  updatePortWindowGeometry();
  gasModel.trDucts = getTransferDuctSpecs(dims).map(d => ({ ...d, mdot: 0, stack: { a: 0, f: 0, b: 0 } }));
  gasModel.scav = getScavengeSpec(gasModel.ports.tr);
  gasModel.scShortMdot = 0;
  gasModel.exMdotPrev = 0;
  gasModel.crankcaseMinVolume = getCrankcaseMinVolumeM3(dims);
  gasModel.primaryCompressionRatio = (gasModel.crankcaseMinVolume + gasModel.displacement) / gasModel.crankcaseMinVolume;
}

function getVolumeFractions(v) {
  const inv = 1 / Math.max(1e-12, v.m);
  return { a: v.a * inv, f: v.f * inv, b: v.b * inv };
}

/**
 * Перенос массы dm (>0) из from в to с составом и энтальпией источника. acc — накопитель
 * потока (кадровый, для картинки), tickAcc — второй, суммы тика (их берёт физика).
 */
function transferGas(from, to, dm, comp, Tsrc, acc, sign, tickAcc = null) {
  if (!(dm > 0)) return;
  const da = dm * comp.a;
  const df = dm * comp.f;
  const db = dm * comp.b;
  const H = dm * gasMixH(comp.a, comp.f, comp.b, Tsrc);
  if (from) {
    from.a -= da;
    from.f -= df;
    from.b -= db;
    from.U -= H;
  }
  if (to) {
    to.a += da;
    to.f += df;
    to.b += db;
    to.U += H;
  }
  if (acc) {
    acc.m += sign * dm;
    acc.a += sign * da;
    acc.f += sign * df;
    acc.b += sign * db;
  }
  if (tickAcc) {
    tickAcc.m += sign * dm;
    tickAcc.a += sign * da;
    tickAcc.f += sign * df;
    tickAcc.b += sign * db;
  }
}

/**
 * Состав газа, уходящего из цилиндра в выпуск: модель продувки (не идеальное смешение).
 * Две части: (1) короткое замыкание — часть струй из перепусков идёт к окну выпуска сразу,
 * с составом картера; (2) остальное — вытеснение: пока свежего в цилиндре мало, в выпуск уходит
 * почти чистый выхлоп, доля свежего в уходящем потоке = x^k (k — по геометрии окон).
 */
function getCylinderExhaustComposition(cyl, crankComp, dt) {
  const fr = getVolumeFractions(cyl);
  const freshFrac = fr.a + fr.f;
  const kMix = gasModel.scav ? gasModel.scav.kMix : 2.5;
  let base;
  if (freshFrac <= 1e-9) base = { a: 0, f: 0, b: 1 };
  else {
    const outFresh = Math.pow(freshFrac, kMix);
    const k = outFresh / freshFrac;
    base = { a: fr.a * k, f: fr.f * k, b: 1 - outFresh };
  }
  const sc = gasModel.scShortMdot;
  const mEx = gasModel.exMdotPrev;
  if (!(sc > 0) || !(mEx > 0) || !crankComp) return base;
  // Короткое замыкание не может унести больше свежего, чем есть в цилиндре.
  const wCap = (0.5 * (cyl.a + cyl.f)) / Math.max(1e-12, mEx * dt);
  const w = Math.min(0.85, sc / mEx, wCap);
  return {
    a: w * crankComp.a + (1 - w) * base.a,
    f: w * crankComp.f + (1 - w) * base.f,
    b: w * crankComp.b + (1 - w) * base.b
  };
}

/**
 * Расход через перепускные каналы с инерцией столба, кг/с (>0 — из картера в цилиндр):
 *   (L/A)·dṁ/dt = Δp − ṁ·|ṁ| / (2·ρ·(Cd·A_окна)²).
 * Неявно по ṁ (квадратное уравнение) — устойчиво и при едва приоткрытом окне. В установившемся
 * потоке это истечение несжимаемого газа через окно; сверху ограничено расходом при запирании.
 */
function stepTransferDuctFlow(dt, cdA, crank, cyl, d) {
  const m0 = d.mdot || 0;
  const dp = crank.p - cyl.p;
  const K = d.A / d.L;
  const c = m0 + dt * K * dp;
  const up = c >= 0 ? crank : cyl;
  const rho = up.p / (up.R * up.T);
  const k = (dt * K) / (2 * rho * cdA * cdA);
  const ac = Math.abs(c);
  let m1 = k > 1e-12 ? (-1 + Math.sqrt(1 + 4 * k * ac)) / (2 * k) : ac;
  const mChoked = orificeMassFlow(cdA, up.p, up.T, 0, up.T, up.R, up.R);
  if (m1 > mChoked) m1 = mChoked;
  m1 = c >= 0 ? m1 : -m1;
  d.mdot = m1;
  return m1;
}

/**
 * Отверстие в атмосферу (снята свеча, головка, цилиндр, половина картера). Расход — по формуле
 * отверстия, но за подшаг не больше той массы, что выравнивает давление с атмосферой: большое
 * отверстие на маленьком объёме в явной схеме иначе перескакивает через p_атм и раскачивается
 * (давление «звенит», через карбюратор гуляет поток и шипит).
 */
function ventMassFlow(cdA, v, dt, Tamb) {
  let m = orificeMassFlow(cdA, v.p, v.T, P_AMB, Tamb, v.R, GAS_SP_R.a);
  if (m === 0) return 0;
  const T = m > 0 ? v.T : Tamb;
  const dmEq = (Math.abs(v.p - P_AMB) * v.V) / (1.35 * GAS_SP_R.a * T);
  const cap = (0.6 * dmEq) / dt;
  if (Math.abs(m) > cap) m = Math.sign(m) * cap;
  return m;
}

/**
 * Расход через отверстие между объёмами a → b (null — атмосфера) не больше, чем за подшаг
 * выравнивает их давления (половина массы выравнивания). Формула отверстия у почти равных
 * давлений очень «жёсткая» (∝ √Δp): при большом окне на малых объёмах явная схема каждый подшаг
 * перескакивает через равновесие, расход меняет знак — в звуке это треск и щелчки (дроссель при
 * снятых лепестках или раскрытом картере). Вдали от равновесия ограничение не действует.
 */
function capEqualizingFlow(m, dt, a, b, Tamb) {
  if (!m) return 0;
  const inv = (a ? 1 / a.V : 0) + (b ? 1 / b.V : 0);
  if (!(inv > 0)) return m;
  const up = m > 0 ? a : b;
  const RT = up ? up.R * up.T : GAS_SP_R.a * Tamb;
  const dmEq = Math.abs((a ? a.p : P_AMB) - (b ? b.p : P_AMB)) / (1.35 * RT * inv);
  const cap = (0.5 * dmEq) / dt;
  return Math.abs(m) > cap ? Math.sign(m) * cap : m;
}

function limitFlow(mdot, dt, up) {
  const maxDm = up ? up.m * 0.25 : Infinity;
  const dm = Math.abs(mdot) * dt;
  return dm > maxDm ? Math.sign(mdot) * maxDm / dt : mdot;
}

function wiebe(t) {
  if (t <= 0) return 0;
  return 1 - Math.exp(-engineSpec.wiebeA * Math.pow(t, engineSpec.wiebeM + 1));
}

/**
 * Динамика лепестка по детали каталога: жёсткость пакета s (0…1), масса относительно штатной,
 * демпфирование, натяг. Собственная частота ω = √(k/m): растёт с жёсткостью, падает с массой.
 */
function getReedParams(reed) {
  const s = reed.stiffness;
  return {
    omega: (2 * Math.PI * (180 + 520 * s)) / Math.sqrt(reed.massFactor), // собственная частота лепестка
    pFull: (0.06 + 0.22 * s) * 1e5,        // перепад, при котором лепесток открыт полностью
    pPreload: 0.004e5 * reed.preloadFactor,
    xMax: 1 - 0.35 * s,                    // жёсткие лепестки открываются меньше
    zeta: reed.zeta
  };
}

function updateReed(dt, prm) {
  const r = gasModel.reed;
  const dp = gasModel.vol.intake.p - gasModel.vol.crank.p;
  const drive = dp > prm.pPreload ? (dp - prm.pPreload) / prm.pFull : (dp < 0 ? dp / prm.pFull : 0);
  const w2 = prm.omega * prm.omega;
  const acc = w2 * (drive - r.x) - 2 * prm.zeta * prm.omega * r.v;
  const wasOpen = r.x > 0 && r.x < prm.xMax;
  r.v += acc * dt;
  r.x += r.v * dt;
  if (r.x <= 0) {
    r.x = 0;
    // Удар лепестка о седло — щелчок со стороны впуска (engine-sound.js).
    if (r.v < 0) { if (wasOpen) engineSound.impulse(0, -r.v / 2000); r.v = 0; }
  } else if (r.x >= prm.xMax) {
    r.x = prm.xMax;
    if (r.v > 0) { if (wasOpen) engineSound.impulse(0, (0.35 * r.v) / 2000); r.v = 0; } // ограничитель мягче
  }
}

// ───────────────────── жидкое топливо: плёнка в перепусках и капли в цилиндре ─────────────────────
const dropletSpec = {
  d0: 40e-6,            // капли, сорванные потоком с плёнки на кромках перепускных окон, м
  rhoL: 740,            // плотность бензина, кг/м³
  cpVap: 1200,          // теплоёмкость газа у капли (смесь воздуха и паров), Дж/(кг·К)
  // Стекает тяжёлая часть бензина (то, что не испарилось в картере): T кипения ≈ 400–440 K
  // при 1 атм. Поверхность капли держится на температуре мокрого термометра (≈0.78·T_кип:
  // пары уносятся в бедный по топливу газ) и растёт с давлением (Клапейрон — Клаузиус):
  // Ts ≈ 330 K + 18 K·ln(p/1 атм).
  tsAtm: 330,
  tsPerLnP: 18,
  convection: 1.5,      // обдув капель турбулентным зарядом (Ранц — Маршалл)
  ductSweep: 4          // во сколько раз быстрее газа поток перепуска уносит жидкость из каналов
};

/**
 * Скорость испарения капель, 1/с, по закону d²: d² = d0² − K·t,
 * K = 8·λ/(ρ_ж·c_p)·ln(1 + B), B = c_p·(T_газа − T_s)/L (число Сполдинга).
 * Для облака капель m ∝ d³ → dm/dt ≈ −1.5·K/d0²·m.
 */
function getDropletEvapRate(Tg, pPa) {
  const ds = dropletSpec;
  const Ts = ds.tsAtm + ds.tsPerLnP * Math.log(Math.max(0.2, pPa / P_AMB));
  if (!(Tg > Ts)) return 0;
  const B = (ds.cpVap * (Tg - Ts)) / FUEL_LATENT_HEAT;
  const lambda = 0.026 * Math.pow((0.5 * (Tg + Ts)) / 300, 0.8); // теплопроводность газа, Вт/(м·К)
  const K = ((8 * lambda) / (ds.rhoL * ds.cpVap)) * Math.log(1 + B) * ds.convection;
  return (1.5 * K) / (ds.d0 * ds.d0);
}

/** Жидкость в перепусках и цилиндре за шаг: унос потоком, испарение, выброс в выпуск. */
function stepLiquidFuel(dt, mTr, mEx, crank, cyl) {
  const L = gasModel.liquid;
  // Поток перепуска срывает плёнку с каналов и кромок окон каплями в цилиндр; при обратном
  // потоке капли отбрасывает обратно в каналы.
  if (mTr > 0 && L.duct > 0) {
    const move = L.duct * Math.min(1, (dropletSpec.ductSweep * mTr * dt) / Math.max(1e-7, crank.m));
    L.duct -= move;
    L.cyl += move;
  } else if (mTr < 0 && L.cyl > 0) {
    const back = L.cyl * Math.min(1, (-mTr * dt) / Math.max(1e-7, cyl.m));
    L.cyl -= back;
    L.duct += back;
  }
  if (!(L.cyl > 1e-13)) return;
  // Капли в газе уходят в выпуск вместе с ним (сырой бензин в выхлопе).
  if (mEx > 0) {
    const out = L.cyl * Math.min(1, (mEx * dt) / Math.max(1e-7, cyl.m));
    L.cyl -= out;
    gasModel.cycle.fuelEscaped += out;
    gasModel.cycle.fuelDelivered += out;
  }
  // Испарение: пар становится топливом заряда, теплота испарения берётся у газа.
  const k = getDropletEvapRate(cyl.T, cyl.p);
  if (k > 0) {
    const maxByHeat = (0.3 * Math.max(0, cyl.U)) / FUEL_LATENT_HEAT;
    const dm = Math.min(L.cyl * Math.min(1, k * dt), maxByHeat);
    if (dm > 0) {
      L.cyl -= dm;
      transferGas(null, cyl, dm, { a: 0, f: 1, b: 0 }, cyl.T, null, 1);
      cyl.U -= dm * FUEL_LATENT_HEAT;
      if (!gasModel.burn.active) gasModel.cycle.fuelDelivered += dm;
    }
  }
}

// ───────────────────── воспламенение: скорость пламени и энергия искры ─────────────────────
const ignitionSpec = {
  // Минимальная энергия зажигания стехиометрической бензо-воздушной смеси при 1 атм, 298 К
  // (неподвижная смесь, оптимальный зазор) ≈ 0.8 мДж.
  mieRefJ: 0.8e-3,
  // Энергия, которую искра реально отдаёт ядру пламени (с потерями на электроды и сдув
  // потоком), при полной отдаче магнето.
  sparkKernelJ: 6e-3,
  // Магнето на маховике: ЭДС ∝ оборотам, энергия катушки растёт до насыщения.
  magnetoFullRpm: 700,
  magnetoExp: 1.0,
  // Разброс от цикла к циклу (локальный состав и турбулентность у свечи), σ ln(энергии).
  cycleSigma: 0.4,
  // Состояние на искре, при котором откалибрована длительность сгорания 42°
  // (обычный рабочий режим): масштаб для турбулентной скорости пламени.
  refTu: 520,
  refP: 5e5,
  // σ ln(скорости выгорания) от цикла к циклу у хорошо продутого стехиометрического заряда.
  burnSigma: 0.08,
  // Ламинарная скорость (с разбавлением), ниже которой турбулентный фронт гаснет, м/с.
  quenchSl: 0.07,
  // Доля среднего разбавления остаточными газами, которая приходится на зону у свечи.
  plugResidualFactor: 0.8
};
const RHO_REF_298 = P_AMB / (GAS_R * 298);

/**
 * Ламинарная скорость пламени бензин–воздух, м/с (Metghalchi & Keck 1982, бензин-индолен:
 * Bm = 0.305, B₂ = −0.549, φm = 1.21; для изооктана было бы 0.263 / −0.847 / 1.13).
 * Разбавление остаточными газами: множитель (1 − 2.06·x^0.77).
 */
function laminarFlameSpeed(phi, Tu, pPa, residual) {
  // Корреляция Метгалчи — Кека справедлива до φ≈1.4; дальше вниз к богатому пределу (φ≈2)
  // скорость падает так же параболически, поэтому φ не обрезается на 1.6.
  const ph = Math.max(0.45, Math.min(2.1, phi));
  const sl0 = Math.max(0.02, 0.305 - 0.549 * (ph - 1.21) * (ph - 1.21));
  const a = 2.18 - 0.8 * (ph - 1);
  const b = -0.16 + 0.22 * (ph - 1);
  const x = Math.max(0, residual);
  const dil = Math.max(0.05, 1 - 2.06 * Math.pow(x, 0.77));
  return sl0 * Math.pow(Math.max(250, Tu) / 298, a) * Math.pow(Math.max(0.05, pPa / P_AMB_SEA), b) * dil;
}

/**
 * Минимальная энергия зажигания, Дж. Ядро пламени выживает, если искра нагрела шар
 * диаметром порядка толщины гашения d_q до температуры горения:
 *   MIE ∝ ρ·c_p·(T_ад − T_u)·d_q³,  d_q ∝ a/S_L,  a = λ/(ρ c_p) ∝ T^0.75/ρ.
 * Отсюда MIE ∝ ρ⁻²·S_L⁻³ — у мотора с плохой компрессией плотность на искре мала,
 * и предел воспламенения сужается (бедная смесь прокрутки перестаёт поджигаться).
 */
function getMinIgnitionEnergyJ(phi, Tu, pPa, residual) {
  const rhoR = pPa / (GAS_R * Math.max(200, Tu)) / RHO_REF_298;
  const slR = laminarFlameSpeed(phi, Tu, pPa, residual) / laminarFlameSpeed(1, 298, P_AMB, 0);
  const dq = Math.pow(Math.max(200, Tu) / 298, 0.75) / Math.max(1e-3, rhoR * slR);
  // Подогрев смеси (T_ад − T_u) ∝ теплоте на единицу массы заряда.
  const heat = (phi <= 1 ? phi : Math.max(0.3, 1 - 0.4 * (phi - 1))) * Math.max(0.05, 1 - residual);
  return ignitionSpec.mieRefJ * dq * dq * dq * rhoR / Math.max(0.05, heat);
}

/** Энергия искры магнето, отданная ядру пламени, Дж. */
function getSparkKernelEnergyJ(rpm) {
  const x = clamp01((rpm - engineSpec.minSparkRpm) / (ignitionSpec.magnetoFullRpm - engineSpec.minSparkRpm));
  return ignitionSpec.sparkKernelJ * Math.pow(x, ignitionSpec.magnetoExp);
}

/** Нормальная случайная величина (Бокс — Мюллер). */
function gaussRandom() {
  const u = Math.max(1e-9, PhysicsRng.random());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * PhysicsRng.random());
}

/**
 * Начало горения. sparkJ — энергия искры ядру пламени, Дж; null — калильное зажигание
 * (раскалённое днище поджигает смесь по большой поверхности, энергия не ограничена).
 */
function startCombustion(sparkJ = null) {
  const cyl = gasModel.vol.cyl;
  const fresh = cyl.a + cyl.f;
  const residual = cyl.b / Math.max(1e-12, cyl.m);
  const afr = cyl.f > 1e-12 ? cyl.a / cyl.f : Infinity;
  const phi = Number.isFinite(afr) ? AFR_STOICH / afr : 0;
  gasModel.lastTrappedAfr = Number.isFinite(afr) ? afr : null;
  gasModel.lastResidualFraction = residual;
  gasModel.lastSparkP = cyl.p;
  gasModel.lastSparkT = cyl.T;
  gasModel.liquid.atSpark = gasModel.liquid.cyl / Math.max(1e-12, gasModel.liquid.cyl + cyl.f);
  // Пределы воспламеняемости и разбавления остаточными газами (у 2Т на малых нагрузках — пропуски).
  // Нижний предел зависит от температуры стенок: у холодных стенок бедное пламя гаснет.
  // Петлевая продувка: свежий заряд поднимается по задней стенке, проходит под головкой
  // и опускается к выпуску — у свечи в центре головки газ свежее, чем в среднем по цилиндру.
  const plugResidual = residual * ignitionSpec.plugResidualFactor;
  let ignitable = fresh > 1e-9 && phi > getLeanLimitPhi() && phi < 1.9 && plugResidual < 0.55;
  // Ядро пламени от искры: энергии искры должно хватить на MIE при текущих p, T, φ.
  if (ignitable && sparkJ !== null) {
    const mie = getMinIgnitionEnergyJ(phi, cyl.T, cyl.p, plugResidual);
    gasModel.lastIgnitionMargin = sparkJ / Math.max(1e-12, mie);
    ignitable = Math.log(gasModel.lastIgnitionMargin) + ignitionSpec.cycleSigma * gaussRandom() > 0;
  }
  gasModel.lastMisfire = !ignitable;
  const cs = gasModel.combustionStats;
  cs.cycles += 1;
  if (!ignitable) cs.misfires += 1;
  // Итоги прошлого цикла → скользящие доли.
  const ema = 0.1;
  cs.misRate += ((ignitable ? 0 : 1) - cs.misRate) * ema;
  cs.quenchRate += ((gasModel.burn.quenched ? 1 : 0) - cs.quenchRate) * ema;
  cs.backfireRate += ((cs.backfiredThisCycle ? 1 : 0) - cs.backfireRate) * ema;
  if (!cs.eoSampled) cs.lateBurn += (0 - cs.lateBurn) * ema;
  cs.eoSampled = !ignitable;
  cs.backfiredThisCycle = false;
  gasModel.burn.quenched = false;
  if (!ignitable) return 0;
  gasModel.compression.fired = true;
  // Недогорание богатой смеси учтено в теплоте (getRichHeatFactor): топливо окисляется до
  // CO и H₂ — оно не остаётся «бензином» для следующего цикла.
  const efficiency = 0.96 - Math.max(0, residual - 0.3) * 0.5;
  const lambdaPenalty = 1 + 2.5 * Math.pow(phi - 1.1, 2);
  // Турбулентное пламя: S_T ∝ √(S_L·u′) (Зимонт), u′ ∝ оборотам — угол сгорания почти
  // не зависит от оборотов, но зависит от состояния заряда: холодный, слабо сжатый
  // (низкая степень сжатия, прокрутка) горит дольше. Разбавление учтено отдельно.
  // Состояние заряда (T, p) учитывается не один раз на искре, а на каждом шаге горения
  // (stepCombustion): пламя, начатое поздно, догорает в расширяющемся и остывающем газе.
  const slRef = laminarFlameSpeed(phi, ignitionSpec.refTu, ignitionSpec.refP, 0);
  // Время сгорания ∝ 1/S_T ∝ n^-¾, значит в градусах ∝ n^¼: на верхах пламя отстаёт от поршня.
  const rpmNow = (gasModel.omega * 60) / (2 * Math.PI);
  const rpmFactor = Math.max(0.8, Math.min(1.4, Math.pow(Math.max(1, rpmNow) / engineSpec.burnRefRpm, engineSpec.burnRpmExp)));
  const durationDeg = Math.max(30, Math.min(140, 42 * (1 + 1.6 * residual) * lambdaPenalty * rpmFactor));
  gasModel.burn.active = true;
  gasModel.burn.start = gasModel.totalAngle;
  gasModel.burn.lastAngle = gasModel.totalAngle;
  gasModel.burn.prog = 0;
  gasModel.burn.slRef = slRef;
  gasModel.burn.residual = residual;
  gasModel.burn.quenched = false;
  // Разброс от цикла к циклу: развитие ядра пламени зависит от случайной турбулентности и
  // состава у свечи. Разбавленный остаточными газами и бедный/богатый заряд — нестабильнее.
  const ccvSigma = ignitionSpec.burnSigma * (1 + 2.2 * residual + 2.5 * Math.abs(phi - 1.05));
  gasModel.burn.ccv = Math.exp(Math.max(-2.5, Math.min(2.5, gaussRandom())) * ccvSigma);
  gasModel.burn.duration = (durationDeg * Math.PI) / 180;
  // Сгорает доля заряда eff. В богатой смеси всё топливо этой доли превращается в продукты
  // (CO, H₂ — частичное окисление), но тепло ограничено кислородом: Q = LHV · m_воздуха / 14.7.
  const eff = Math.max(0.3, Math.min(1, efficiency));
  const fuelTotal = cyl.f * eff;
  const airTotal = Math.min(cyl.a, fuelTotal * AFR_STOICH);
  gasModel.burn.fuelTotal = fuelTotal;
  gasModel.burn.airTotal = airTotal;
  // Богатая смесь: кислорода не хватает на CO₂ и H₂O, часть углерода уходит в CO, водорода —
  // в H₂. Тепло на килограмм воздуха растёт до φ≈1.1, затем падает (CO несёт ~70% теплоты
  // сгорания углерода).
  gasModel.burn.heatTotal = FUEL_LHV * Math.min(fuelTotal, airTotal / AFR_STOICH) * getRichHeatFactor(phi);
  gasModel.burn.xbPrev = 0;
  // Детонация: несгоревшая смесь сжимается фронтом пламени адиабатно от состояния на искре.
  gasModel.burn.p0 = cyl.p;
  gasModel.burn.T0 = cyl.T;
  // Показатель адиабаты несгоревшей смеси (с парами бензина и остаточными газами) на искре.
  gasModel.burn.gammaU = gasMixGamma(cyl.a, cyl.f, cyl.b, cyl.T);
  gasModel.burn.phi = phi;
  gasModel.burn.knockI = 0;
  gasModel.burn.knocked = false;
  return gasModel.burn.fuelTotal;
}

/** Доля теплоты стехиометрического сгорания на единицу воздуха для богатой смеси. */
function getRichHeatFactor(phi) {
  if (!(phi > 1)) return 1;
  const d = phi - 1;
  return Math.max(0.35, 1 + 0.2 * d - 0.5 * d * d);
}

function stepCombustion(dt) {
  const burn = gasModel.burn;
  if (!burn.active) return 0;
  const cyl = gasModel.vol.cyl;
  // Скорость фронта по состоянию несгоревшей смеси сейчас: она сжата/расширена адиабатно
  // от состояния на искре. S_T ∝ √(S_L·u′) → скорость выгорания ∝ √S_L.
  const dTheta = Math.max(0, gasModel.totalAngle - burn.lastAngle);
  burn.lastAngle = gasModel.totalAngle;
  const gU = burn.gammaU || GAS_GAMMA;
  const Tu = burn.T0 * Math.pow(Math.max(1e-3, cyl.p / burn.p0), (gU - 1) / gU);
  const slNow = laminarFlameSpeed(burn.phi, Tu, cyl.p, 0);
  const rate = Math.max(0.2, Math.min(1.3, Math.sqrt(slNow / Math.max(1e-4, burn.slRef)))) * burn.ccv;
  burn.prog += (dTheta / burn.duration) * rate;
  let xb = wiebe(burn.prog);
  // Гашение пламени: в расширяющемся (особенно после открытия выпуска) разбавленном газе
  // ламинарная скорость падает настолько, что турбулентность рвёт фронт — заряд недогорает.
  if (!burn.knocked && xb > 0.03 && xb < 0.97) {
    // Горячие остаточные газы разбавляют фронт слабее холодной рециркуляции, по которой
    // снята поправка Метгалчи — Кека: берём 70% её разбавляющего действия.
    const slDil = laminarFlameSpeed(burn.phi, Tu, cyl.p, 0.7 * burn.residual);
    if (slDil < ignitionSpec.quenchSl) {
      burn.quenched = true;
      burn.active = false;
      gasModel.combustionStats.quenched += 1;
      return 0;
    }
  }
  if (burn.knocked) xb = 1;
  else if (xb > 0 && xb < 0.97) {
    // Интеграл Ливенгуда — Ву: ∫dt/τ(p, T_несгор) ≥ 1 → остаток заряда самовоспламеняется.
    burn.knockI += dt / getKnockDelaySec(cyl.p, Tu, burn.phi, burn.residual);
    // Самовоспламенение последних 2–3% заряда не даёт ударной волны — просто догорает.
    if (burn.knockI >= 1 && 1 - xb > 0.03) {
      const K = 1 - xb;
      burn.knocked = true;
      xb = 1;
      gasModel.knockBoost = Math.max(gasModel.knockBoost, 1 + 8 * K);
      REG.engineThermal.knockLevel = Math.max(REG.engineThermal.knockLevel, Math.min(1, K * 1.6));
      REG.engineThermal.knockEvents += 1;
      // Ударная волна звенит на первой окружной моде камеры: f = 1.84·c / (π·D).
      const cGas = Math.sqrt(gasMixGamma(cyl.a, cyl.f, cyl.b, cyl.T) * cyl.R * Math.max(800, cyl.T));
      engineSound.setParam("knockHz", Math.round((1.84 * cGas) / (Math.PI * gasModel.boreM) / 100) * 100);
      engineSound.impulse(2, K * (cyl.p / 4e6));
    }
  }
  const dx = xb - burn.xbPrev;
  burn.xbPrev = xb;
  if (xb > 0.999) burn.active = false;
  if (!(dx > 0)) return 0;
  const dmf = Math.min(cyl.f, burn.fuelTotal * dx);
  const dma = Math.min(cyl.a, burn.airTotal * dx);
  if (!(dmf > 0)) return 0;
  cyl.f -= dmf;
  cyl.a -= dma;
  cyl.b += dmf + dma;
  cyl.U += burn.heatTotal * dx * (dmf / Math.max(1e-15, burn.fuelTotal * dx));
  return Math.min(dmf, dma / AFR_STOICH);
}

/**
 * Обратная вспышка: несгоревший к открытию перепуска фронт поджигает смесь в каналах.
 * Вероятность растёт с недогоревшей долей; смесь картера должна быть в пределах
 * воспламенения. Давление в картере подскакивает, лепестки захлопываются, свежий заряд
 * этого цикла сгорает в картере — следующий цикл пропускает.
 */
function tryCrankcaseBackfire(crank) {
  const xb = wiebe(gasModel.burn.prog);
  const chance = clamp01((0.92 - xb) / 0.45);
  if (!(PhysicsRng.random() < chance)) return;
  const phiC = crank.a > 1e-12 ? (AFR_STOICH * crank.f) / crank.a : 0;
  if (!(phiC > getLeanLimitPhi() && phiC < 1.9)) return;
  const cb = gasModel.crankBurn;
  const fuel = crank.f * 0.85;
  const air = Math.min(crank.a, fuel * AFR_STOICH);
  cb.active = true;
  cb.prog = 0;
  cb.xbPrev = 0;
  cb.fuelTotal = fuel;
  cb.airTotal = air;
  cb.heatTotal = FUEL_LHV * Math.min(fuel, air / AFR_STOICH) * 0.8 * getRichHeatFactor(phiC);
  cb.events += 1;
  gasModel.combustionStats.backfires += 1;
  gasModel.combustionStats.backfiredThisCycle = true;
  engineSound.impulse(0, Math.min(2, cb.heatTotal / 120));
}

function stepCrankcaseBurn(dt, crank) {
  const cb = gasModel.crankBurn;
  if (!cb.active) return;
  // Пламя проходит каналы и картер за ~4 мс (медленное горение в большом объёме).
  cb.prog += dt / 0.004;
  const xb = wiebe(cb.prog);
  const dx = xb - cb.xbPrev;
  cb.xbPrev = xb;
  if (xb > 0.999) cb.active = false;
  if (!(dx > 0)) return;
  const dmf = Math.min(crank.f, cb.fuelTotal * dx);
  const dma = Math.min(crank.a, cb.airTotal * dx);
  crank.f -= dmf;
  crank.a -= dma;
  crank.b += dmf + dma;
  crank.U += cb.heatTotal * dx;
}

function applyWallHeat(v, area, h, Tw, dt) {
  if (area <= 0) return;
  const q = h * area * (v.T - Tw) * dt;
  v.U -= Math.max(-0.5 * v.U, Math.min(0.5 * v.U, q));
}

/**
 * Теплообмен газа со стенками за подшаг. Знак: тепло, ушедшее из газа, приходит в деталь.
 * Цилиндр — по Хоэнбергу (h растёт с давлением и скоростью поршня, после детонации — всплеск),
 * картер — стенки, днище снизу и юбка (свежая смесь охлаждает поршень и сама греется),
 * выпуск — стенка окна в цилиндре и труба.
 */
function exchangeWallHeat(dt, Vcyl, omega, P) {
  const { intake, crank, cyl } = gasModel.vol;
  const T = REG.engineThermal.T;
  const Ap = gasModel.pistonArea;
  const ts = thermalSpec;

  const hCyl = getCylinderHeatTransferCoeff(Vcyl, cyl.p, cyl.T, P.hohenbergSpeed) * gasModel.knockBoost;
  const hA = hCyl * dt;
  let qHead = hA * ts.headAreaFactor * Ap * (cyl.T - T.head);
  let qCrown = hA * Ap * (cyl.T - T.crown);
  let qLiner = hA * Math.PI * gasModel.boreM * (Vcyl / Ap) * (cyl.T - T.barrel);
  let qSum = qHead + qCrown + qLiner;
  const qCap = 0.5 * cyl.U;
  if (Math.abs(qSum) > qCap) {
    const k = qCap / Math.abs(qSum);
    qHead *= k;
    qCrown *= k;
    qLiner *= k;
    qSum *= k;
  }
  cyl.U -= qSum;
  addThermalHeat("head", qHead);
  addThermalHeat("crown", qCrown);
  addThermalHeat("barrel", qLiner);
  if (gasModel.knockBoost > 1) gasModel.knockBoost = 1 + (gasModel.knockBoost - 1) * Math.exp(-(Math.abs(omega) * dt) / 0.6);

  let qCrankWall = ts.crankH * crank.wallArea * (crank.T - T.crank) * dt;
  let qUnder = ts.pistonUnderH * Ap * (crank.T - T.crown) * dt;
  let qSkirt = ts.pistonUnderH * 0.8 * Ap * (crank.T - T.skirt) * dt;
  const qCrankSum = qCrankWall + qUnder + qSkirt;
  const crankCap = 0.5 * crank.U;
  if (Math.abs(qCrankSum) > crankCap) {
    const k = crankCap / Math.abs(qCrankSum);
    qCrankWall *= k;
    qUnder *= k;
    qSkirt *= k;
  }
  crank.U -= qCrankWall + qUnder + qSkirt;
  addThermalHeat("crank", qCrankWall);
  addThermalHeat("crown", qUnder);
  addThermalHeat("skirt", qSkirt);

  applyWallHeat(intake, intake.wallArea, engineSpec.wallH.intake, P.intakeWallT, dt);

  // Канал выпуска и труба отдают тепло по 1D-модели (exhaust-pipe.js, Диттус — Боэлтер).
}

/** Стекание плёнки, 1/с: поток в перепуске уносит жидкость, на стоящем моторе она лежит. */
function engineThermalDrainRate(omega) {
  return thermalSpec.filmDrainPerS * clamp01(Math.abs(omega) / 50);
}

/**
 * Источники звука за подшаг (engine-sound.js): расходы через срез трубы и раструб карбюратора,
 * струя в щели золотника, давление в цилиндре, трение задира, удары поршня в ВМТ/НМТ.
 */
function emitEngineSoundSources(dt, mTh, A_th, P, kin, prevTotal, nextTotal) {
  // Срез стингера резонатора: объёмный расход газа (1D-модель трубы). Труба шагает своим шагом
  // (раз в 2–3 подшага, интервал плавает), расход между её шагами — ступеньки неровной длины;
  // продифференцированные звуком, они давали свистящие «птичьи» тоны. Два фильтра 1-го порядка
  // на 4.5 кГц (модельное время) сглаживают ступеньки, слышимый спектр выпуска не трогают.
  const ks = 1 - Math.exp(-2 * Math.PI * 4500 * dt);
  const sm = gasModel.soundExQ;
  sm.a += (REG.exhaustPipe.outletQ - sm.a) * ks;
  sm.b += (sm.a - sm.b) * ks;
  const qEx = sm.b;
  const rhoAmb = P_AMB / (GAS_R * P.ambientT);
  const qIn = -mTh / rhoAmb; // всасывание — сток у раструба
  const uTh = A_th > 0 ? Math.min(340, Math.abs(mTh) / (rhoAmb * engineSpec.cd.throttle * A_th)) : 0;
  const cyl = gasModel.vol.cyl;
  const omega = gasModel.omega;
  const vPiston = Math.abs(kin.dydth * gasModel.mPerPx * omega);
  const scrape = P.scuffFmep > 0 ? (P.scuffFmep / 1e5) * vPiston : 0;
  // Разобранный мотор: газ «пыхает» из отверстия свечи / открытого цилиндра — тоже монополь.
  const qVent = (gasModel.ventMdot || 0) / rhoAmb;
  engineSound.step(dt, qEx + qVent, qIn, uTh, cyl.p - P_AMB, scrape);
  // Перекладка поршня: в ВМТ меняет знак боковая сила (газ − инерция), в НМТ — инерция.
  const TAU = 2 * Math.PI;
  const crossedTdc = Math.floor(nextTotal / TAU) > Math.floor(prevTotal / TAU);
  const crossedBdc = Math.floor((nextTotal - Math.PI) / TAU) > Math.floor((prevTotal - Math.PI) / TAU);
  // Без цилиндра поршню не во что бить (стук шатуна о картер — assembly-physics.js).
  if ((crossedTdc || crossedBdc) && !P.asm.noCylinder && !P.asm.noPiston) {
    const r = gasModel.strokeM * 0.5;
    const fInertia = 0.11 * omega * omega * r * (crossedTdc ? 1.25 : 0.75); // поршень ≈ 110 г
    const fGas = crossedTdc ? (cyl.p - gasModel.vol.crank.p) * gasModel.pistonArea : 0;
    const F = Math.abs(fGas - fInertia);
    const clearance = Math.max(5e-6, REG.engineThermal.clearanceSkirtM || 4.5e-5);
    // Энергия удара ~ F·зазор; амплитуда ~ √энергии. Норма: 10 кН × 0.05 мм.
    engineSound.impulse(1, Math.sqrt((F * clearance) / (1e4 * 5e-5)));
    // Разбитые подшипники шатуна и коленвала стучат на перекладке нагрузки (wear.js).
    if (typeof getWearKnockAmp === "function") engineSound.impulse(1, getWearKnockAmp(crossedTdc, (omega * 60) / (2 * Math.PI)));
  }
}

function gasModelPhysicsStep(dt, sparkCtx, P) {
  const vol = gasModel.vol;
  const { intake, crank, cyl } = vol;
  const Ap = gasModel.pistonArea;
  const M = gasModel.mPerPx;

  // 1) Кинематика → объёмы; работа сжатия/расширения −p·dV.
  const kin = getPistonKinematics(gasModel.theta);
  // Без поршня объёмы не меняются: шатун болтается в открытом картере и ничего не вытесняет.
  const x = P.asm.noPiston ? 0.5 * gasModel.strokeM : (kin.y - engineGeom.pistonMinY) * M;
  const Vcyl = gasModel.clearanceVolume + Ap * x;
  const Vcrank = gasModel.crankcaseMinVolume + Ap * (gasModel.strokeM - x);
  cyl.U -= cyl.p * (Vcyl - cyl.V);
  crank.U -= crank.p * (Vcrank - crank.V);
  cyl.V = Vcyl;
  crank.V = Vcrank;
  refreshGasVolume(cyl);
  refreshGasVolume(crank);
  refreshGasVolume(intake);

  // 2) Лепестковый клапан (снятый пакет не хлопает).
  if (P.asm.reedOut) {
    gasModel.reed.x = 0;
    gasModel.reed.v = 0;
  } else updateReed(dt, P.reed);

  // 3) Площади окон: сколько окна открыл поршень (в px → м) × ширина окна.
  const ports = gasModel.ports;
  // Перепуск: у каждой группы окон (A, B, бустер C) своя высота открытия и своя эффективная
  // площадь (ширина × число окон × косинусы разворота и подъёма струи).
  const ducts = gasModel.trDucts;
  const scav = gasModel.scav;
  let A_tr = 0;
  let A_trSide = 0;
  for (let i = 0; i < ducts.length; i += 1) {
    const p = ports.tr[i];
    const d = ducts[i];
    // Снятый цилиндр — окон нет вовсе (каналы перепуска в нём).
    const openM = p && !P.asm.noCylinder ? Math.max(0, Math.min(p.bottom - p.top, kin.y - p.top)) * M : 0;
    d.area = openM * (p ? p.count * p.widthMm * 1e-3 * scav.eff[p.key] : 0);
    d.inPlane = Boolean(p && p.inPlane);
    A_tr += d.area;
    if (!d.inPlane) A_trSide += d.area;
  }
  const A_ex = P.asm.noCylinder ? 0 : getExhaustOpenAreaM2(ports.exSpec, kin.y, M);
  const A_th = P.throttleArea;
  // Сколотые/отломанные лепестки (wear.js) не закрывают пакет полностью.
  // Снятый лепестковый пакет (engine-assembly.js) — открытое окно впуска в картер.
  const reedArea = engineBuild.reed.maxAreaM2;
  const A_reed = P.asm.reedOut ? reedArea * 1.4 : reedArea * gasModel.reed.x + P.reedLeakArea;
  ports.areas.throttle = A_th;
  ports.areas.reed = A_reed;
  ports.areas.transfer = A_tr - A_trSide; // окно бустера в плоскости разреза (поле течения)
  ports.areas.trSide = A_trSide;
  ports.areas.exhaust = A_ex;
  const cd = engineSpec.cd;

  // 4) Расходы (все считаются по состоянию начала шага — явная схема).
  const Tamb = P.ambientT;
  let mTh = orificeMassFlow(cd.throttle * A_th, P_AMB, Tamb, intake.p, intake.T, GAS_SP_R.a, intake.R);
  let mReed = orificeMassFlow(cd.reed * A_reed, intake.p, intake.T, crank.p, crank.T, intake.R, crank.R);
  // Перепуск: столб газа в каждом канале разгоняется перепадом давлений и тормозится потерями
  // на своём окне (уравнение импульса), а не мгновенно следует перепаду.
  let mTr = 0;
  for (const d of ducts) {
    let m = d.area > 0 ? stepTransferDuctFlow(dt, cd.transfer * d.area, crank, cyl, d) : (d.mdot = 0);
    m = limitFlow(m, dt, m > 0 ? crank : cyl);
    if (d.area > 0) d.mdot = m;
    d.flow = m;
    mTr += m;
  }
  // Прорыв газов: замок кольца (зависит от температуры), задиры, прогар — thermal.js.
  let mRing = orificeMassFlow(cd.ring * P.ringLeakArea, cyl.p, cyl.T, crank.p, crank.T, cyl.R, crank.R);
  mTh = limitFlow(mTh, dt, mTh > 0 ? null : intake);
  mReed = limitFlow(mReed, dt, mReed > 0 ? intake : crank);
  mTh = capEqualizingFlow(mTh, dt, null, intake, Tamb);
  mReed = capEqualizingFlow(mReed, dt, intake, crank, Tamb);
  mRing = limitFlow(mRing, dt, mRing > 0 ? cyl : crank);
  // Износ (wear.js): подсос воздуха через сальники коленвала (+ к картеру) и прорыв газа
  // через прокладку головки (+ из цилиндра наружу).
  let mSeal = P.sealLeakArea > 0 ? orificeMassFlow(cd.ring * P.sealLeakArea, P_AMB, Tamb, crank.p, crank.T, GAS_SP_R.a, crank.R) : 0;
  let mGasket = P.gasketLeakArea > 0 ? orificeMassFlow(cd.ring * P.gasketLeakArea, cyl.p, cyl.T, P_AMB, Tamb, cyl.R, GAS_SP_R.a) : 0;
  mSeal = limitFlow(mSeal, dt, mSeal > 0 ? null : crank);
  mGasket = limitFlow(mGasket, dt, mGasket > 0 ? cyl : null);
  // Разобранный мотор (engine-assembly.js): цилиндр открыт в атмосферу через отверстие свечи или
  // целиком (нет головки/цилиндра), картер — через снятый цилиндр или раскрытые половины.
  let mCylVent = 0;
  let mCrankVent = 0;
  if (P.asm.cylVentArea > 0) mCylVent = ventMassFlow(0.8 * P.asm.cylVentArea, cyl, dt, Tamb);
  if (P.asm.crankVentArea > 0) mCrankVent = ventMassFlow(0.8 * P.asm.crankVentArea, crank, dt, Tamb);

  // 5) Перенос массы и энтальпии.
  const fr = gasModel.frame;
  const tk = gasModel.tickSums;
  const cyc = gasModel.cycle;
  if (mTh > 0) {
    // Через щель под золотником идёт воздух.
    const dmAir = mTh * dt;
    transferGas(null, intake, dmAir, { a: 1, f: 0, b: 0 }, Tamb, fr.throttle, 1, tk.throttle);
    cyc.airInducted += dmAir;
    gasModel.totals.air += dmAir;
  } else if (mTh < 0) {
    const back = getVolumeFractions(intake);
    transferGas(intake, null, -mTh * dt, back, intake.T, fr.throttle, -1, tk.throttle);
    // Обратный выброс из карбюратора уносит и воздух, и топливо — в счётчиках расхода это минус.
    gasModel.totals.air += mTh * dt * back.a;
    gasModel.totals.fuel += mTh * dt * back.f;
    // Бензин выброшенной смеси повисает облаком у раструба (carburetor.ts) — часть вернётся.
    addBellFuel(-mTh * dt * back.f);
  }
  // Топливо подсасывает разрежение у распылителя (carburetor.js), а не "доля от воздуха".
  const dmFuel = stepCarburetor(dt, intake, mTh, P);
  const th = REG.engineThermal;
  if (dmFuel > 0) {
    // На холодных стенках часть бензина не испаряется в потоке, а оседает плёнкой.
    const dmFilm = dmFuel * P.fuelDeposit;
    const dmVapor = dmFuel - dmFilm;
    transferGas(null, intake, dmVapor, { a: 0, f: 1, b: 0 }, Tamb, fr.throttle, 1, tk.throttle);
    intake.U -= dmVapor * FUEL_LATENT_HEAT; // испарение бензина охлаждает заряд
    th.film += dmFilm;
    fr.fuelIn += dmFuel;
    tk.fuelIn += dmFuel;
    gasModel.totals.fuel += dmFuel;
  }
  // Плёнка испаряется в картер, забирая теплоту испарения у стенок; тяжёлые фракции стекают
  // в перепускные каналы жидкими, оттуда поток срывает их каплями в цилиндр. Испарятся ли
  // капли до искры, решает температура сжатия (stepLiquidFuel).
  if (th.film > 0) {
    const dmEv = th.film * Math.min(1, P.filmEvapRate * dt);
    const dmDrain = th.film * Math.min(1, engineThermalDrainRate(gasModel.omega) * dt);
    th.film = Math.max(0, th.film - dmEv - dmDrain);
    transferGas(null, crank, dmEv, { a: 0, f: 1, b: 0 }, crank.T, null, 1);
    addThermalHeat("crank", -dmEv * FUEL_LATENT_HEAT);
    fr.filmDrain += dmDrain;
    tk.filmDrain += dmDrain;
    gasModel.liquid.duct += dmDrain;
  }
  const intakeComp = getVolumeFractions(intake);
  const crankComp = getVolumeFractions(crank);
  const cylComp = getVolumeFractions(cyl);
  if (mReed > 0) transferGas(intake, crank, mReed * dt, intakeComp, intake.T, fr.reed, 1);
  else if (mReed < 0) transferGas(crank, intake, -mReed * dt, crankComp, crank.T, fr.reed, -1);
  let scShort = 0;
  for (const d of ducts) {
    const m = d.flow;
    const acc = d.inPlane ? fr.transfer : fr.trSide;
    const st = d.stack;
    if (m > 0) {
      transferGas(crank, cyl, m * dt, crankComp, crank.T, acc, 1);
      cyc.freshDelivered += m * dt * (crankComp.a + crankComp.f);
      cyc.fuelDelivered += m * dt * crankComp.f;
      st.a += m * dt * crankComp.a;
      st.f += m * dt * crankComp.f;
      st.b += m * dt * crankComp.b;
      // Часть струи, которая при открытом выпуске идёт прямо в него (короткое замыкание).
      if (A_ex > 0) scShort += m * scav.sc[d.key];
    } else if (m < 0) {
      // Обратный поток: сначала уходит свежий заряд, который этот канал только что подал
      // (он стоит у своих окон), потом — газ цилиндра.
      const dm = -m * dt;
      const stackM = st.a + st.f + st.b;
      const fromStack = Math.min(dm, stackM);
      if (fromStack > 0) {
        const comp = { a: st.a / stackM, f: st.f / stackM, b: st.b / stackM };
        transferGas(cyl, crank, fromStack, comp, cyl.T, acc, -1);
        st.a -= fromStack * comp.a;
        st.f -= fromStack * comp.f;
        st.b -= fromStack * comp.b;
      }
      if (dm > fromStack) transferGas(cyl, crank, dm - fromStack, cylComp, cyl.T, acc, -1);
    }
    if (d.area <= 0) {
      st.a = 0;
      st.f = 0;
      st.b = 0;
    }
  }
  gasModel.scShortMdot = scShort;
  // Окно выпуска → канал → резонатор: нестационарная 1D-газодинамика (exhaust-pipe.js).
  // Из цилиндра уходит газ по модели продувки; запирающая волна возвращает из канала то, что в
  // нём есть, — в том числе выброшенную при продувке свежую смесь (возврат топлива).
  const outComp = getCylinderExhaustComposition(cyl, crankComp, dt);
  const pipeFlow = REG.stepExhaustPipe(dt, cyl, cd.exhaust * A_ex, outComp, P_AMB, Tamb, P.pipeWallT, P.portWallT);
  gasModel.exMdotPrev = Math.max(0, pipeFlow.m / dt);
  cyl.a -= pipeFlow.a;
  cyl.f -= pipeFlow.f;
  cyl.b -= pipeFlow.b;
  cyl.U -= pipeFlow.H;
  const mEx = pipeFlow.m / dt;
  const fe = fr.exhaust;
  fe.m += pipeFlow.m; fe.a += pipeFlow.a; fe.f += pipeFlow.f; fe.b += pipeFlow.b;
  if (pipeFlow.f > 0) cyc.fuelEscaped += pipeFlow.f;
  else cyc.fuelReturned -= pipeFlow.f;
  if (pipeFlow.a + pipeFlow.f > 0) cyc.freshEscaped += pipeFlow.a + pipeFlow.f;
  const pPort = REG.exhaustPipe.wp[0];
  if (pPort < cyc.pPortMin) cyc.pPortMin = pPort;
  if (pPort > cyc.pPortMax) cyc.pPortMax = pPort;
  const fl = REG.exhaustPipe.flange;
  fr.outlet.m += fl.m; fr.outlet.a += fl.a; fr.outlet.f += fl.f; fr.outlet.b += fl.b;
  if (mRing > 0) transferGas(cyl, crank, mRing * dt, cylComp, cyl.T, null, 1);
  else if (mRing < 0) transferGas(crank, cyl, -mRing * dt, crankComp, crank.T, null, 1);
  if (mSeal > 0) transferGas(null, crank, mSeal * dt, { a: 1, f: 0, b: 0 }, Tamb, null, 1);
  else if (mSeal < 0) transferGas(crank, null, -mSeal * dt, crankComp, crank.T, null, 1);
  if (mGasket > 0) {
    transferGas(cyl, null, mGasket * dt, cylComp, cyl.T, null, 1);
    // Струя через прокладку — для эффектов (пламя из стыка головки).
    if (typeof engineWear !== "undefined") engineWear.gasketJet += mGasket * dt * (gasModel.burn.active ? 1 : 0.3);
  } else if (mGasket < 0) transferGas(null, cyl, -mGasket * dt, { a: 1, f: 0, b: 0 }, Tamb, null, 1);
  if (typeof engineWear !== "undefined" && mSeal !== 0) engineWear.sealFlow += Math.abs(mSeal) * dt;
  // Струя из отверстия свечи / открытого цилиндра / картера (частицы и звук — по этим счётчикам).
  if (mCylVent > 0) transferGas(cyl, null, mCylVent * dt, getVolumeFractions(cyl), cyl.T, fr.cylVent, 1);
  else if (mCylVent < 0) transferGas(null, cyl, -mCylVent * dt, { a: 1, f: 0, b: 0 }, Tamb, fr.cylVent, -1);
  if (mCrankVent > 0) transferGas(crank, null, mCrankVent * dt, getVolumeFractions(crank), crank.T, fr.crankVent, 1);
  else if (mCrankVent < 0) transferGas(null, crank, -mCrankVent * dt, { a: 1, f: 0, b: 0 }, Tamb, fr.crankVent, -1);
  gasModel.ventMdot = mCylVent + mCrankVent;
  stepLiquidFuel(dt, mTr, mEx, crank, cyl);

  // 6) Искра → горение по Вибе.
  const prevTotal = gasModel.totalAngle;
  const omega = gasModel.omega;
  const nextTotal = prevTotal + omega * dt;
  const sparkRad = sparkCtx.sparkRad;
  const sparkHit = Math.floor((nextTotal - sparkRad) / (2 * Math.PI)) - Math.floor((prevTotal - sparkRad) / (2 * Math.PI));
  // Номер цикла считается от НМТ до НМТ: искра (от 50° до ВМТ до 20° после) и калильное
  // зажигание всегда попадают в один и тот же цикл.
  const revIndex = Math.floor((nextTotal - Math.PI) / (2 * Math.PI));
  const tdcRevIndex = Math.floor(nextTotal / (2 * Math.PI));
  // Калильное зажигание: перегретое днище поджигает смесь раньше искры.
  if (P.preIgnitionRad !== null && !gasModel.burn.active && gasModel.burn.lastStartRev !== revIndex) {
    const preHit = Math.floor((nextTotal - P.preIgnitionRad) / (2 * Math.PI)) - Math.floor((prevTotal - P.preIgnitionRad) / (2 * Math.PI));
    if (preHit > 0 && P.preIgnitionRad < sparkRad) {
      gasModel.burn.lastStartRev = revIndex;
      const fuel = startCombustion(null);
      REG.engineThermal.preIgnition = true;
      if (!gasModel.lastMisfire) sparkCtx.sparks.push({ fuel, afr: gasModel.lastTrappedAfr, misfire: false, step: sparkCtx.stepIndex, pre: true });
    }
  }
  if (sparkHit > 0) {
    const rpm = (omega * 60) / (2 * Math.PI);
    // Свеча выкручена, но на проводе: искра проскакивает на массу на верстаке (проверка искры).
    if (P.asm.plugOut && !P.killSwitch && rpm >= engineSpec.minSparkRpm && rpm <= P.revLimitRpm) engine.benchSpark = coreClock.uiMs(); // вспышка на картинке
    if (!P.killSwitch && !P.asm.noSpark && rpm >= engineSpec.minSparkRpm && rpm <= P.revLimitRpm && gasModel.burn.lastStartRev !== revIndex) {
      gasModel.burn.lastStartRev = revIndex;
      const fuel = startCombustion(getSparkKernelEnergyJ(rpm) * P.plugFactor);
      sparkCtx.sparks.push({ fuel, afr: gasModel.lastTrappedAfr, misfire: gasModel.lastMisfire, step: sparkCtx.stepIndex });
    }
  }
  const burned = stepCombustion(dt);
  fr.burnedFuel += burned;
  if (typeof engineWear !== "undefined" && cyl.p > engineWear.framePeakP) engineWear.framePeakP = cyl.p;
  // Сколько заряда ещё не сгорело, когда поршень открыл выпуск: при поздней искре пламя
  // уходит в трубу (раскалённый выхлоп, потеря мощности).
  const cstat = gasModel.combustionStats;
  if (A_ex > 0 && !cstat.eoSampled) {
    cstat.eoSampled = true;
    const unburnt = gasModel.burn.active ? 1 - wiebe(gasModel.burn.prog) : 0;
    cstat.lateBurn += (unburnt - cstat.lateBurn) * 0.1;
  }
  // Пламя ещё живо, а поршень открыл перепуск: огонь уходит в каналы навстречу свежей смеси.
  if (A_tr > 0 && gasModel.burn.active && !gasModel.crankBurn.active && gasModel.crankBurn.lastRev !== tdcRevIndex) {
    gasModel.crankBurn.lastRev = tdcRevIndex;
    tryCrankcaseBackfire(crank);
  }
  stepCrankcaseBurn(dt, crank);

  // 7) Теплообмен газа со стенками; тепло уходит в детали тепловой модели (thermal.js).
  exchangeWallHeat(dt, Vcyl, omega, P);
  refreshGasVolume(cyl);
  refreshGasVolume(crank);
  refreshGasVolume(intake);
  REG.syncExhaustDuctVolume(vol.exhaust);

  // 9) Коленвал: момент от давления газа на поршень минус трение.
  // dx/dθ (м/рад): поршень вниз = x растёт. Сила вниз = (p_цил − p_картер)·S.
  const dxdth = kin.dydth * M;
  // Без поршня давление некуда прикладывать.
  const torqueGas = P.asm.noPiston ? 0 : (cyl.p - crank.p) * Ap * dxdth;
  const rpm = (omega * 60) / (2 * Math.PI);
  const krpm = rpm / 1000;
  // Среднее давление трения, Па: вязкостная часть растёт на холодном масле, задиры — сухое трение.
  // Без поршня остаются только подшипники коленвала (≈30 % трения).
  const fmepVisc = (0.4 + 0.012 * krpm + 0.0085 * krpm * krpm) * 1e5 * P.oilFactor * (P.asm.noPiston ? 0.3 : 1);
  const fmep = fmepVisc + P.scuffFmep + P.bearingFmep;
  const torqueFriction = (fmep * gasModel.displacement) / (2 * Math.PI);
  let inertia = P.inertia;
  let torqueDrive = torqueGas;
  let omegaStart = omega;
  // Кикстартер: момент ноги через храповик (main.js).
  if (typeof kickStarterTorque === "function") torqueDrive += kickStarterTorque(dt, omega);
  // Электростартер (electric-starter.js): момент через обгонную муфту и инерция якоря.
  if (P.starter) {
    const st = REG.electricStarterSubstep(dt, P.starter, omega, torqueGas - (omega > 0 ? torqueFriction : 0), inertia, P.seized || P.asm.crankLocked);
    torqueDrive += st.torque;
    inertia += st.inertia;
    omegaStart = st.omegaE;
  }
  let newOmega;
  if (P.drivetrain) {
    // Полная модель: коленвал связан через сцепление и коробку с колесом (drivetrain.js).
    newOmega = gasModel.fixedOmega != null ? gasModel.fixedOmega
      : REG.drivetrainCrankStep(dt, omegaStart, torqueDrive, torqueFriction, inertia, P.seized || P.asm.crankLocked);
  } else {
    newOmega = omegaStart + (torqueDrive / inertia) * dt;
    if (newOmega > 0) newOmega = Math.max(0, newOmega - (torqueFriction / inertia) * dt);
    else newOmega = 0; // обратного вращения нет (храповик кикстартера / остановка)
    if (gasModel.fixedOmega != null) newOmega = gasModel.fixedOmega;
  }
  if (P.seized || P.asm.crankLocked) newOmega = 0;
  gasModel.omega = newOmega;
  if (P.starter) REG.electricStarterAfterSubstep(dt, newOmega);
  // Тепло трения: поршень, кольцо и гильза (сухое трение задира — целиком в пару поршень–цилиндр), подшипники — в картер.
  const wVisc = ((fmepVisc * gasModel.displacement) / (2 * Math.PI)) * newOmega * dt;
  const wScuff = ((P.scuffFmep * gasModel.displacement) / (2 * Math.PI)) * newOmega * dt;
  const wBearing = ((P.bearingFmep * gasModel.displacement) / (2 * Math.PI)) * newOmega * dt;
  if (wBearing > 0) addThermalHeat("crank", wBearing); // разбитый шатунный подшипник греет картер
  if (wVisc > 0 || wScuff > 0) {
    // Тепло сдвига масляной плёнки уходит в основном в массивную стенку цилиндра.
    addThermalHeat("skirt", 0.08 * wVisc + 0.45 * wScuff);
    addThermalHeat("ring", 0.05 * wVisc + 0.1 * wScuff);
    addThermalHeat("barrel", 0.37 * wVisc + 0.45 * wScuff);
    // Подшипники коленвала — в картер; остальное (сальники, сцепление, коробка) уходит с маслом трансмиссии.
    addThermalHeat("crank", 0.12 * wVisc);
  }
  gasModel.totalAngle = prevTotal + newOmega * dt;
  trackCompressionGauge(prevTotal, gasModel.totalAngle, cyl.p);
  if (engineSound.active) emitEngineSoundSources(dt, mTh, A_th, P, kin, prevTotal, gasModel.totalAngle);
  gasModel.theta = ((gasModel.totalAngle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  cyc.work += torqueGas * newOmega * dt;
  cyc.angle += newOmega * dt;
  cyc.time += dt;
  const tot = gasModel.totals;
  tot.indicatedWork += torqueGas * newOmega * dt;
  tot.brakeWork += (torqueGas - (newOmega > 0 ? torqueFriction : 0)) * newOmega * dt;
  tot.angle += newOmega * dt;
  tot.time += dt;
}

/** Компрессометр: пик давления за оборот от НМТ до НМТ, если в этом обороте не было вспышки. */
function trackCompressionGauge(prevTotal, nextTotal, pCyl) {
  const c = gasModel.compression;
  if (pCyl > c.peak) c.peak = pCyl;
  const crossedBdc = Math.floor((nextTotal - Math.PI) / (2 * Math.PI)) > Math.floor((prevTotal - Math.PI) / (2 * Math.PI));
  if (!crossedBdc) return;
  if (!c.fired && c.peak > P_AMB * 1.2) c.gaugePa = c.peak - P_AMB;
  c.peak = 0;
  c.fired = false;
}

function finishEngineRevolution() {
  const cyc = gasModel.cycle;
  const smooth = 0.25;
  if (cyc.time > 0) {
    const torque = cyc.work / Math.max(1e-6, cyc.angle) - 0; // индикаторный момент за оборот
    gasModel.avgTorque += (torque - gasModel.avgTorque) * smooth;
    const power = cyc.work / cyc.time;
    gasModel.avgPower += (power - gasModel.avgPower) * smooth;
    gasModel.lastImep = cyc.work / gasModel.displacement;
  }
  const dr = cyc.airInducted / (RHO_AMB * gasModel.displacement);
  gasModel.deliveryRatio += (dr - gasModel.deliveryRatio) * smooth;
  const trapping = cyc.freshDelivered > 1e-9 ? clamp01(1 - cyc.freshEscaped / cyc.freshDelivered) : 0;
  gasModel.trappingEfficiency += (trapping - gasModel.trappingEfficiency) * smooth;
  const lost = cyc.fuelDelivered > 1e-12 ? clamp01((cyc.fuelEscaped - cyc.fuelReturned) / cyc.fuelDelivered) : 0;
  const returned = cyc.fuelEscaped > 1e-12 ? clamp01(cyc.fuelReturned / cyc.fuelEscaped) : 0;
  engine.uiLostFuel += (lost - engine.uiLostFuel) * smooth;
  engine.uiReturnedFuel += (returned - engine.uiReturnedFuel) * smooth;
  // Размах волны у окна выпуска за оборот (HUD резонатора).
  if (cyc.pPortMax > 0) {
    const w = gasModel.portWave;
    w.min += (cyc.pPortMin - w.min) * smooth;
    w.max += (cyc.pPortMax - w.max) * smooth;
  }
  resetCycleAccumulators();
}

/** Шаг двигателя на один кадр: много физических подшагов. Возвращает угол, град. */
/**
 * Один тик физики длительностью dt (модельное время). continueFrame — это не первый тик кадра
 * отрисовки: тогда кадровые суммы (потоки через окна, искры, скорость газа в трубе — их читают
 * картинка и звук) не обнуляются, а копятся за весь кадр. Сама физика берёт только приращения
 * своего тика, поэтому результат не зависит от того, сколько тиков пришлось на кадр.
 */
function updateEngineCycle(dt, simStepStart = 0, continueFrame = false) {
  if (!gasModel.initialized || gasModel.provisional) initGasModel();
  updatePortWindowGeometry();
  readThermalSettings();
  // Кикстартер меняет engine.rpm напрямую — синхронизируем угловую скорость.
  gasModel.omega = Math.max(0, (engine.rpm * 2 * Math.PI) / 60);
  // Задиры / заклинивание по зазорам, посчитанным на прошлом кадре.
  // Поломка деталей (wear.js) — коленвал заклинен до ремонта.
  const seized = updateSeizure(gasModel.omega, dt) || (typeof isEngineWearLocked === "function" && isEngineWearLocked());
  if (seized) gasModel.omega = 0;
  // Разборка двигателя (engine-assembly.js): что снято — то и влияет на физику.
  const asm = typeof REG.getAssemblyPhysics === "function" ? REG.getAssemblyPhysics() : ASSEMBLY_PHYSICS_COMPLETE;
  if (asm.crankLocked) gasModel.omega = 0;
  if (!continueFrame || !gasModel.frame) resetFrameAccumulators();
  if (!REG.exhaustPipe.initialized) REG.initExhaustPipe();
  else if (REG.exhaustPipe.simplified !== isSimplifiedPhysics() || REG.exhaustPipe.removed !== REG.isExhaustPipeRemoved()) {
    // Переключили «Упрощённую физику» — сетка трубы другая; газ в ней — по температуре стенки.
    REG.initExhaustPipe(Math.max(300, REG.engineThermal.T.pipe || 600));
  }
  if (!continueFrame) REG.resetExhaustPipeFrameVelocity();
  REG.exhaustPipe.heatToWall = 0;
  REG.exhaustPipe.heatToPort = 0;
  REG.exhaustPipe.fuelOut = 0;
  REG.exhaustPipe.afterburnJ = 0;
  if (!continueFrame) engine.justSparked = false;
  engine.sparkFlash = Math.max(0, engine.sparkFlash - dt * 7.5 / Math.max(0.01, getTimeScale()));

  const ignitionAdvanceDeg = getIgnitionAdvanceDeg();
  // 360° − опережение: при искре после ВМТ угол больше 360° (сравнение периодическое).
  const sparkRad = ((360 - ignitionAdvanceDeg) * Math.PI) / 180;
  const sparkCtx = { sparkRad, sparks: [], stepIndex: 0 };
  // Параметры органов управления читаются из DOM один раз за кадр, а не на каждом подшаге.
  const throttlePos = Math.max(getThrottle(), REG.getIdleThrottleBase());
  const frameParams = {
    reed: getReedParams(engineBuild.reed),
    exhaustPortWidth: getExhaustPortWidthM(),
    throttleArea: getThrottleArea(throttlePos),
    carbTune: REG.getCarbSettings(),
    lift: throttlePos,
    // Бензин в камере греется от корпуса карбюратора (тот на патрубке у картера).
    fuelT: REG.engineThermal.ambientK + 0.2 * (REG.engineThermal.T.crank - REG.engineThermal.ambientK),
    pipeWallT: REG.engineThermal.T.pipe,
    portWallT: REG.engineThermal.T.barrel,
    inertia: getEngineInertiaKgM2(),
    ambientT: REG.engineThermal.ambientK,
    intakeWallT: REG.engineThermal.ambientK + 0.35 * (REG.engineThermal.T.crank - REG.engineThermal.ambientK),
    ringLeakArea: getRingLeakArea(),
    oilFactor: getOilViscosityFactor(),
    scuffFmep: getScuffFmep(),
    bearingFmep: getBearingFmep(),
    // Износ деталей (wear.js).
    reedLeakArea: typeof getWearReedLeakM2 === "function" ? getWearReedLeakM2() : 0,
    sealLeakArea: typeof getWearSealLeakM2 === "function" ? getWearSealLeakM2() : 0,
    gasketLeakArea: typeof getWearGasketLeakM2 === "function" ? getWearGasketLeakM2() : 0,
    plugFactor: typeof getWearPlugFactor === "function" ? getWearPlugFactor() : 1,
    revLimitRpm: getRevLimiterRpm(),
    killSwitch: isKillSwitchActive(), // искра прервана кнопкой глушения
    seized,
    asm,
    fuelDeposit: getFuelDepositFraction(),
    filmEvapRate: getFilmEvapRate(),
    preIgnitionRad: getPreIgnitionRad(),
    hohenbergSpeed: getHohenbergSpeedFactor((gasModel.strokeM * gasModel.omega) / Math.PI), // средняя скорость поршня 2·S·n
    drivetrain: REG.isFullDrivetrainActive(),
    starter: typeof REG.beginElectricStarterFrame === "function" ? REG.beginElectricStarterFrame() : null
  };
  if (frameParams.drivetrain) REG.beginDrivetrainFrame(dt);
  REG.engineThermal.preIgnition = false;
  engineSound.beginFrame(getTimeScale());
  // Гидравлический диаметр щели под золотником — масштаб турбулентного шипения впуска.
  engineSound.setParam("dHiss", Math.round(Math.min(engineSpec.carbBoreM, (2 * frameParams.throttleArea) / engineSpec.carbBoreM) * 1e4) / 1e4);
  // Срез выпуска — стингер резонатора (или конец прямой трубы): его диаметр задаёт скорость
  // струи (шум ∝ u³) и частоту, выше которой излучение насыщается.
  const dOut = REG.getExhaustPipeDiameterAt(REG.exhaustPipe.length * 1000) / 1000;
  engineSound.setParam("dEx", dOut);
  engineSound.setParam("aEx", 0.5 * dOut);
  gasModel.stoppedSec = gasModel.omega > 0 ? 0 : (gasModel.stoppedSec || 0) + dt;
  const stepTarget = getPhysStepTarget(gasModel.omega);
  const steps = Math.min(MAX_PHYS_STEPS_PER_FRAME, Math.max(1, Math.round(dt / stepTarget)));
  const stepDt = dt / steps;
  gasModel.stepDt = stepDt;
  const prevRevs = Math.floor(gasModel.totalAngle / (2 * Math.PI));
  // Суммы тика: физике нужны приращения только за тик.
  const tk = gasModel.tickSums;
  tk.throttle = makeFlowAccumulator();
  tk.fuelIn = 0;
  tk.filmDrain = 0;
  for (let i = 0; i < steps; i += 1) {
    sparkCtx.stepIndex = i;
    const revBefore = Math.floor(gasModel.totalAngle / (2 * Math.PI));
    gasModelPhysicsStep(stepDt, sparkCtx, frameParams);
    if (Math.floor(gasModel.totalAngle / (2 * Math.PI)) > revBefore) finishEngineRevolution();
  }
  void prevRevs;
  if (frameParams.drivetrain) REG.endDrivetrainFrame(dt);
  if (frameParams.starter) REG.endElectricStarterFrame(dt / Math.max(1e-3, getTimeScale()));
  addThermalHeat("pipe", REG.exhaustPipe.heatToWall);
  // Канал выпуска в отливке цилиндра: тепло в стенку окна (и местный перегрев стороны выпуска).
  addThermalHeat("barrel", REG.exhaustPipe.heatToPort);
  REG.engineThermal.portHeatJ += REG.exhaustPipe.heatToPort;
  REG.updateExhaustPipeAverages(dt);
  if (dt > 0) REG.exhaustPipe.afterburnW += (REG.exhaustPipe.afterburnJ / dt - REG.exhaustPipe.afterburnW) * Math.min(1, dt * 10);
  stepEngineThermal(dt);
  if (typeof stepEngineWear === "function") stepEngineWear(dt);
  // Масло в бензине: его подача пропорциональна топливу на единицу воздуха (норма — состав калибровки).
  const airIn = tk.throttle.a;
  const fuelTick = tk.fuelIn;
  if (airIn > 1e-7) {
    const oil = Math.max(0, Math.min(1.6, ((fuelTick / airIn) * CARB_CALIBRATION_AFR)));
    REG.engineThermal.oilSupply += (oil - REG.engineThermal.oilSupply) * Math.min(1, dt * REG.engineThermal.accel / 3);
  }
  // Сглаживания для индикации — с постоянной времени (не «на вызов»): не зависят от числа тиков.
  if (fuelTick > 0) {
    const lost = tk.filmDrain / fuelTick;
    REG.engineThermal.filmLostFrac += (Math.min(1, lost) - REG.engineThermal.filmLostFrac) * (1 - Math.exp(-dt / 0.325));
  }
  if (dt > 0) carbState.avgFuelFlow += (fuelTick / dt - carbState.avgFuelFlow) * (1 - Math.exp(-dt / 0.2));
  gasModel.frame.dt = continueFrame ? gasModel.frame.dt + dt : dt;
  trackGasQuietness(dt);
  gasModel.frame.pistonYEnd = getPistonKinematics(gasModel.theta).y;

  // Экспорт состояния в общий объект engine (его читают UI, звук, отрисовка).
  engine.crankAngle = gasModel.theta;
  engine.totalAngle = gasModel.totalAngle;
  engine.rpm = (gasModel.omega * 60) / (2 * Math.PI);
  engine.chamberPressure = gasModel.vol.cyl.p / P_AMB;
  engine.crankcasePressure = gasModel.vol.crank.p / P_AMB;
  engine.portWavePressure = gasModel.vol.exhaust.p / P_AMB - ambientPressure;
  REG.reedValveLift = gasModel.reed.x;

  for (const spark of sparkCtx.sparks) {
    engine.sparkedThisCycle = true;
    engine.justSparked = true;
    engine.lastCombustedFuel = spark.fuel;
    if (!spark.pre) engine.sparkFlash = Math.max(engine.sparkFlash, spark.misfire ? 0.25 : 0.6 + Math.min(1.2, spark.fuel / 8e-6));
    if (Number.isFinite(spark.afr)) recordChamberRatioSample(spark.afr, coreClock.uiMs()); // окно AFR индикатора
  }
  return angleToDegrees(engine.crankAngle);
}

/** Угол калильного зажигания (рад, как sparkRad) или null, если днище не перегрето. */
/**
 * Калильное зажигание: смесь поджигает горячая точка, а не средняя стенка. Чаще всего это
 * центральный электрод и тепловой конус свечи (выше ~830 °C — слишком «горячая» свеча на
 * полном газу), реже — кромка днища с нагаром, когда днище в среднем перегрето до ~500 °C.
 * Чем горячее точка, тем раньше вспышка.
 */
function getPreIgnitionRad() {
  const Tc = REG.engineThermal.T.crown;
  const Tp = typeof engineWear !== "undefined" && Number.isFinite(engineWear.plugT) ? engineWear.plugT : 0;
  const excess = Math.max(Tc - thermalSpec.preIgnitionK, 0.5 * (Tp - thermalSpec.plugPreIgnitionK));
  if (!(excess > 0)) return null;
  const advDeg = Math.min(60, 20 + excess * 0.4);
  return ((360 - advDeg) * Math.PI) / 180;
}

function getTimeScale() {
  const v = coreSim().timeScale;
  if (!Number.isFinite(v)) return 1;
  // 100 → реальное время, 50 → ×0.1, 0 → ×0.01 (логарифмическая шкала).
  return 0.01 * Math.pow(10, Math.max(0, Math.min(100, v)) / 50);
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.gasModel = gasModel;

Object.defineProperty(REG, "P_AMB_SEA", { value: P_AMB_SEA, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "RHO_AMB", { value: RHO_AMB, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "AFR_STOICH", { value: AFR_STOICH, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "engineSpec", { value: engineSpec, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "gasModel", { value: gasModel, writable: false, configurable: true, enumerable: true });

// Другой коленвал (щёки) — другой объём картера и степень сжатия в нём.
onEngineBuildChange(() => {
  if (gasModel.initialized) applyCrankcaseCompressionRatio();
});

export { AFR_STOICH, ASSEMBLY_PHYSICS_COMPLETE, FUEL_LATENT_HEAT, FUEL_LHV, GAS_CP, GAS_CV, GAS_DISSOC_K, GAS_DISSOC_T0, GAS_FUEL_CV_CAP_T, GAS_GAMMA, GAS_QUIET_RATE_PA_S, GAS_R, GAS_SP_A, GAS_SP_B, GAS_SP_R, GAS_T_MAX, GAS_T_MIN, GAS_T_REF, GAS_U_REF, MAX_PHYS_STEPS_PER_FRAME, ORIFICE_PR_CRIT, ORIFICE_PR_LINEAR, ORIFICE_PSI_CHOKED, ORIFICE_PSI_TABLE, ORIFICE_PSI_TABLE_N, PHYS_DT, PHYS_DT_MAX, PHYS_DT_MAX_SIMPLIFIED, PHYS_DT_SIMPLIFIED, PHYS_DT_STOPPED_SIMPLIFIED, PHYS_STEP_DEG, PHYS_STEP_DEG_SIMPLIFIED, P_AMB, P_AMB_SEA, RHO_AMB, RHO_REF_298, T_AMB, applyCrankcaseCompressionRatio, applyWallHeat, capEqualizingFlow, computeOrificePsi, crankcaseSpec, dropletSpec, emitEngineSoundSources, engineSpec, engineThermalDrainRate, exchangeWallHeat, finishEngineRevolution, gasBurnedCv, gasBurnedU, gasFuelCv, gasFuelU, gasMixCv, gasMixGamma, gasMixH, gasMixMR, gasMixU, gasModel, gasModelPhysicsStep, gasSolveT, gasSpeciesU, gaussRandom, getAmbientTempK, getCrankcaseMinVolumeM3, getCylinderExhaustComposition, getDropletEvapRate, getEngineDimensions, getEngineInertiaKgM2, getExhaustPortWidthM, getMinIgnitionEnergyJ, getPhysStepTarget, getPistonKinematics, getPreIgnitionRad, getReedParams, getRevLimiterRpm, getRichHeatFactor, getScavengeSpec, getSparkKernelEnergyJ, getThrottleArea, getTimeScale, getTransferDuctSpecs, getVolumeFractions, ignitionSpec, initGasModel, isGasQuiescent, prepareGasModel, isSimplifiedPhysics, laminarFlameSpeed, limitFlow, makeFlowAccumulator, makeGasVolume, orificeMassFlow, refreshGasVolume, resetCycleAccumulators, resetFrameAccumulators, setGasVolumeTemperature, smoothstep01, startCombustion, stepCombustion, stepCrankcaseBurn, stepLiquidFuel, stepTransferDuctFlow, trackCompressionGauge, trackGasQuietness, transferGas, tryCrankcaseBackfire, updateEngineCycle, updatePortWindowGeometry, updateReed, ventMassFlow, wiebe };
