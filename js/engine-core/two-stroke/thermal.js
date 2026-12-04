import { REG } from "../registry.ts";
import { clamp01 } from "./engine-geometry.ts";
import { coreAmbient, coreSim, coreTune } from "../env.ts";
import { engineBuild, onEngineBuildChange } from "../parts/engine-build.ts";
import { MATERIALS } from "../parts/catalog-2t.ts";
import { setAmbientPressure } from "./gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "engineThermal", { get: () => engineThermal, configurable: true, enumerable: true });
REG.warmUpEngineThermal = warmUpEngineThermal;
REG.coolDownEngineThermal = coolDownEngineThermal;

/**
 * Тепловая модель двигателя воздушного охлаждения (сосредоточенные теплоёмкости).
 *
 *   газ в цилиндре ──(Хоэнберг: h ~ p^0.8·T^-0.4·(Sp+1.4)^0.8)──→ головка, гильза, днище поршня
 *   газ в выпуске  ──→ стенка выпускного окна (гильза) и выпускная труба
 *   газ в картере  ←── картер, днище поршня снизу, юбка (свежая смесь охлаждает поршень)
 *   трение         ──→ юбка, кольцо, гильза, картер
 *   днище ─ кольцо ─ гильза,  днище ─ юбка ─ гильза,  головка ─ гильза ─ картер (теплопроводность)
 *   рёбра головки и цилиндра, картер, труба ──(конвекция от обдува + излучение)──→ воздух
 *
 * Из температур следуют:
 *   - рабочий зазор поршня: c = c₀ + D·[α_цил·(T_цил − 20°C) − α_поршня·(T_поршня − 20°C)]
 *     (у юбки и у днища отдельно, у днища на холодную зазор больше на CROWN_EXTRA);
 *   - зазор в замке кольца: g = g₀ + π·D·[α_цил·ΔT_цил − α_кольца·ΔT_кольца];
 *   - задиры, когда зазор выбран (сухое трение → ещё больше тепла → заклинивание);
 *   - вязкость масла (трение холодного мотора), испаряемость топлива (плёнка на холодных
 *     стенках, бедная смесь при холодном пуске), предел воспламенения у холодных стенок;
 *   - детонация (интеграл Ливенгуда — Ву по задержке самовоспламенения несгоревшей смеси)
 *     и калильное зажигание от перегретого днища, прогар днища выше ~560 °C.
 *
 * Тепловые процессы идут в масштабированном времени (×thermalAccel): реальный прогрев мотора
 * занимает минуты, ускорение сжимает это время, не меняя установившихся температур.
 */

const THERMAL_T_REF = 293; // температура сборки, при которой заданы холодные зазоры
const STEFAN_BOLTZMANN = 5.67e-8;

const thermalSpec = {
  // Теплоёмкости, Дж/К (масса × удельная теплоёмкость). Головка и цилиндр — детали каталога
  // (engine-core/parts/catalog-2t.ts): их теплоёмкость и площадь рёбер берутся из engineBuild.
  C: {
    crown: 0.05 * 900,    // днище поршня (вместе с зоной колец)
    skirt: 0.07 * 900,    // юбка поршня
    ring: 0.012 * 460,    // чугунное кольцо + канавка
    crank: 3.5 * 650,     // картер, коленвал, коробка с маслом
    pipe: 1.9 * 480       // стальной резонатор (≈1.9 кг)
  },
  // Теплопроводности между деталями, Вт/К.
  G: {
    headBarrel: 6,
    barrelCrank: 2.5,
    crownSkirt: 2.5,
    crownRing: 6,
    ringBarrel: 12,       // через масляную плёнку; ×вязкостный множитель не вводим
    skirtBarrel: 7,         // юбка прижата к стенке через масляную плёнку (контакт пятнами, не по всей окружности)
    pipeBarrel: 1.5
  },
  // Наружное охлаждение: эффективная площадь (с учётом КПД рёбер), м², и степень черноты.
  cool: {
    head: { eps: 0.85 },     // площадь рёбер — engineBuild.headCoolAreaM2 (штатная ГБЦ 0.12 м²)
    barrel: { eps: 0.85 },   // площадь рёбер — engineBuild.barrelCoolAreaM2 (штатный цилиндр 0.26 м²)
    crank: { A: 0.3, eps: 0.6 },     // картер с коробкой передач и сцеплением
    pipe: { A: 0.22, eps: 0.75, hFactor: 0.55 } // резонатор ≈0.22 м², под двигателем — в тени от потока
  },
  // Теплообмен газа внутри.
  headAreaFactor: 1.15,       // площадь камеры сгорания в головке / площадь поршня
  hohenbergMult: 0.6,
  crankH: 250,              // быстрые струи смеси в картере
  pistonUnderH: 350,          // днище снизу и юбка изнутри: обдув свежей смесью в картере
  // Канал выпуска и труба: теплоотдача газа по 1D-модели трубы (exhaust-pipe.js).
  // Тепловое расширение, 1/К. Поршня и зеркала цилиндра — по материалам деталей (MATERIALS в
  // engine-core/parts/catalog-2t.ts): никасил 22·10⁻⁶, чугун 11·10⁻⁶, поршень 4032 19.5·10⁻⁶,
  // со стальными вставками в юбке 15·10⁻⁶, кованый 2618 22.3·10⁻⁶.
  alphaRing: 11e-6,
  ironLinerG: 0.7,            // чугунная гильза хуже проводит тепло от кольца/юбки в рёбра
  crownExtraM: 0.25e-3,       // днище (огневой пояс) на холодную меньше юбки на 0.25 мм
  // Поршень не изотермичен: верх юбки у кольцевого пояса заметно горячее низа.
  skirtTopCrownShare: 0.4,    // T_верха юбки = T_юбки + доля·(T_днища − T_юбки)
  skirtTaperM: 0.045e-3,      // юбка сделана конусной: вверху на холодную зазор больше на 0.045 мм
  // Сторона выпуска: стенку окна и поршень обдаёт выхлопом — местный перегрев.
  exhaustSidePistonKPerW: 0.03,   // К на Вт тепла, уходящего в стенку выпускного окна
  exhaustSidePistonMaxK: 60,
  exhaustSideBoreShare: 0.6,      // перемычка окна греется слабее поршня (рёбра рядом)
  exhaustSideTauS: 3,             // местный перегрев устанавливается за секунды
  // Масляная плёнка: выше ~250 °C масло разжижается и коксуется, плёнка рвётся при любом зазоре.
  oilFilmWeakK: 513,          // 240 °C
  oilFilmDryK: 573,           // 300 °C
  oilFilmStarveK: 80,         // мало масла (бедная смесь) — плёнка рвётся раньше на столько К на 100% нехватки
  oilFilmStartMm: 0.06,       // насколько растёт «порог задира» при полностью ослабшей плёнке
  // Задиры и заклинивание (зазоры в мм).
  scuffStartMm: 0.006,        // начало граничного трения: масляная плёнка рвётся
  scuffSpanMm: 0.010,
  seizeMm: -0.004,            // натяг — поршень встаёт
  unseizeMm: 0.003,
  scuffFmepPa: 6e5,           // доп. давление трения при полном выборе зазора
  // Прогар днища — порог у поршня из каталога (engineBuild.crownMeltK, штатный литой 830 К).
  // Перекрут: инерционная сила на шатун F = m·r·ω²·(1+λ). Ниже предела выносливости
  // (rodSafeRpm при штатном ходе rodRefStrokeM) усталость не копится; выше — по закону
  // Басквина: скорость повреждения ∝ (F/F_пред)^b − 1. Изношенный подшипник даёт люфт
  // и трение, при полном износе шатун обрывается.
  // rodSafeRpm — у шатуна из каталога (engineBuild.rodSafeRpm, штатный YZ125 — 13 500 об/мин).
  rodRefStrokeM: 0.0545,
  rodBasquinExp: 9,
  rodDamagePerS: 0.006,       // при 13 900 об/мин (≈ естественный потолок) — ≈30 с до обрыва
  bearingFmepPa: 0.6e5,       // доп. трение разбитого подшипника при износе 100%
  // Детонация: Douaud–Eyzat τ = A·(ОЧ/100)^3.402·p^-1.7·exp(B/T), мс, p в атм.
  knockA: 17.68,
  knockB: 3800,
  octane: 95,                 // YZ125: неэтилированный 95+ (геометрическое сжатие 10.7), RON
  octaneSensitivity: 10,      // RON − MON товарного бензина
  preIgnitionK: 780,          // днище в среднем горячее этого (≈507 °C) — тлеющий нагар на кромке поджигает смесь
  plugPreIgnitionK: 1100,     // тепловой конус / электрод свечи горячее ≈830 °C — калильное зажигание
  // Топливная плёнка (холодный пуск).
  filmDrainPerS: 1.0,         // стекание тяжёлых фракций плёнки в перепуск (сгорает плохо → потеря)
  // Трение: вязкость масла.
  oilRefK: 380
};

const engineThermal = {
  T: { head: THERMAL_T_REF, barrel: THERMAL_T_REF, crown: THERMAL_T_REF, skirt: THERMAL_T_REF, ring: THERMAL_T_REF, crank: THERMAL_T_REF, pipe: THERMAL_T_REF },
  Q: null,                  // накопленное за кадр тепло от газа и трения, Дж (реальное модельное время)
  ambientK: THERMAL_T_REF,
  airSpeed: 11,             // м/с
  accel: 10,
  accelOverride: 0,         // для стендовых проверок
  ironLiner: false,
  coldClearanceM: 0.045e-3,
  ringGapColdM: 0.2e-3,
  clearanceSkirtM: 0.045e-3,
  clearanceCrownM: 0.295e-3,
  clearanceM: 0.045e-3,
  clearanceUpperM: 0.075e-3, // верх юбки со стороны выпуска — здесь клинит от перегрева
  upperSkirtK: THERMAL_T_REF,
  exhaustSideK: 0,          // местный перегрев поршня у выпускного окна, К
  portHeatJ: 0,
  portHeatW: 0,
  filmK: THERMAL_T_REF,     // температура масляной плёнки (стенка у выпуска + кольцо)
  filmWeak: 0,
  filmShiftK: 0,              // 0 — плёнка цела, 1 — масло коксуется
  ringGapM: 0.2e-3,
  scuffLevel: 0,            // 0..1.5 — насколько выбран зазор сейчас
  scuff: 0,                 // накопленные задиры 0..1 (до переборки)
  holed: 0,                 // прогар днища 0..1
  seized: false,
  seizeCount: 0,
  rodLoad: 0,               // инерционная нагрузка на шатун / предел выносливости
  rodWear: 0,               // усталость шатуна и износ подшипника 0..1
  rodBroken: false,         // шатун оборван — только переборка
  film: 0,                  // кг топлива плёнкой на стенках картера
  filmLostFrac: 0,          // доля топлива, стёкшая неиспарившейся (сглажено)
  oilSupply: 1,             // подача масла с бензином (смесь 1:50) относительно штатной смеси
  knockLevel: 0,            // сглаженная интенсивность детонации 0..1
  knockEvents: 0,
  preIgnition: false,
  lastWallHeatW: 0,
  initialized: false
};

function makeThermalAccumulator() {
  return { head: 0, barrel: 0, crown: 0, skirt: 0, ring: 0, crank: 0, pipe: 0 };
}

function readThermalInput(v, fallback, min, max) {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

/** Условия (Ambient), ускорение нагрева (SimSettings), зазоры при сборке (EngineTune) — раз в кадр. */
function readThermalSettings() {
  const th = engineThermal;
  th.ambientK = 273.15 + readThermalInput(coreAmbient().tempC, 20, -40, 50);
  // Высота над уровнем моря → атмосферное давление (стандартная атмосфера, тропосфера).
  th.altitudeM = readThermalInput(coreAmbient().altitudeM, 0, 0, 4500);
  if (typeof REG.P_AMB_SEA !== "undefined") setAmbientPressure(REG.P_AMB_SEA * Math.pow(1 - 2.25577e-5 * th.altitudeM, 5.25588));
  th.airSpeed = REG.getEffectiveCoolingAirSpeed();
  th.accel = th.accelOverride > 0 ? th.accelOverride : readThermalInput(coreSim().thermalAccel, 1, 1, 10);
  th.coldClearanceM = readThermalInput(coreTune().assembly.pistonClearanceMm, 0.045, 0.005, 0.2) * 1e-3;
  th.ringGapColdM = readThermalInput(coreTune().assembly.ringEndGapMm, 0.2, 0.02, 1.0) * 1e-3;
  // Гильза — деталь цилиндра (каталог), а не настройка.
  th.ironLiner = engineBuild.liner === "iron";
}

function initEngineThermal(tempK) {
  readThermalSettings();
  const T0 = Number.isFinite(tempK) ? tempK : engineThermal.ambientK;
  for (const k of Object.keys(engineThermal.T)) engineThermal.T[k] = T0;
  engineThermal.Q = makeThermalAccumulator();
  engineThermal.film = 0;
  engineThermal.exhaustSideK = 0;
  engineThermal.portHeatW = 0;
  engineThermal.portHeatJ = 0;
  engineThermal.initialized = true;
  updateThermalClearances();
}

/** Типичные температуры прогретого мотора (кнопка «Прогреть»). */
function warmUpEngineThermal() {
  if (!engineThermal.initialized) initEngineThermal();
  const T = engineThermal.T;
  const a = engineThermal.ambientK;
  T.head = a + 150;
  T.barrel = a + 130;
  T.crown = a + 240;
  T.skirt = a + 165;
  T.ring = a + 175;
  T.crank = a + 45;
  T.pipe = a + 320;
  engineThermal.film = 0;
  updateThermalClearances();
}

function coolDownEngineThermal() {
  initEngineThermal(engineThermal.ambientK);
  engineThermal.seized = false;
}

/** Переборка: новый поршень и кольцо, хон цилиндра — задиры и прогар сбрасываются. */
function rebuildEngineThermal() {
  engineThermal.scuff = 0;
  engineThermal.holed = 0;
  engineThermal.seized = false;
  engineThermal.seizeCount = 0;
  engineThermal.knockEvents = 0;
  engineThermal.rodWear = 0;
  engineThermal.rodBroken = false;
  updateThermalClearances();
}

function getBoreAlpha() {
  return MATERIALS.bore[engineBuild.liner];
}

function updateThermalClearances() {
  const th = engineThermal;
  const T = th.T;
  const D = (typeof REG.gasModel !== "undefined" && REG.gasModel.boreM) || 0.058;
  const aB = getBoreAlpha();
  const dB = aB * (T.barrel - THERMAL_T_REF);
  // Чугунная гильза: внутренний диаметр определяется её температурой (≈ стенка цилиндра).
  const aPiston = MATERIALS.piston[engineBuild.pistonAlloy];
  const aSkirt = aPiston.skirt;
  // Износ юбки и зеркала (wear.js) увеличивает холодный зазор.
  const cold = th.coldClearanceM + (typeof REG.getWearClearanceExtraM === "function" ? REG.getWearClearanceExtraM() : 0);
  th.clearanceSkirtM = cold + D * (dB - aSkirt * (T.skirt - THERMAL_T_REF));
  th.clearanceCrownM = cold + thermalSpec.crownExtraM + D * (dB - aPiston.crown * (T.crown - THERMAL_T_REF));
  // Верх юбки со стороны выпуска: горячее среднего и по высоте (рядом с днищем), и по окружности.
  th.upperSkirtK = T.skirt + thermalSpec.skirtTopCrownShare * (T.crown - T.skirt);
  const pistonExK = th.upperSkirtK + th.exhaustSideK;
  const boreExK = T.barrel + thermalSpec.exhaustSideBoreShare * th.exhaustSideK;
  const dBex = aB * (boreExK - THERMAL_T_REF);
  th.clearanceUpperM = cold + thermalSpec.skirtTaperM + D * (dBex - aSkirt * (pistonExK - THERMAL_T_REF));
  th.clearanceM = Math.min(th.clearanceSkirtM, th.clearanceCrownM, th.clearanceUpperM);
  // Масляная плёнка у выпускного окна: между стенкой и кольцом.
  th.filmK = boreExK + 0.3 * Math.max(0, T.ring - T.barrel);
  // Масло приходит только с бензином: бедная смесь — тоньше плёнка, богатая — немного толще.
  th.filmShiftK = thermalSpec.oilFilmStarveK * (1 - Math.min(1.3, th.oilSupply));
  const weakK = thermalSpec.oilFilmWeakK - th.filmShiftK;
  th.filmWeak = clamp01((th.filmK - weakK) / (thermalSpec.oilFilmDryK - thermalSpec.oilFilmWeakK));
  const ringGapCold = th.ringGapColdM + (typeof REG.getWearRingGapExtraM === "function" ? REG.getWearRingGapExtraM() : 0);
  th.ringGapM = ringGapCold + Math.PI * D * (dB - thermalSpec.alphaRing * (T.ring - THERMAL_T_REF));
  // Насколько выбран зазор: 0 — масляная плёнка цела, 1 — поршень трётся всухую.
  const cMm = th.clearanceM * 1e3;
  // Масло приходит только с бензином (смесь 1:50): бедная смесь — меньше масла,
  // плёнка рвётся при большем зазоре.
  // Горячая плёнка жиже и рвётся уже при нормальном зазоре.
  const scuffStart =
    thermalSpec.scuffStartMm + 0.04 * Math.max(0, 1 - th.oilSupply) + thermalSpec.oilFilmStartMm * th.filmWeak * th.filmWeak;
  const sPiston = (scuffStart - cMm) / thermalSpec.scuffSpanMm;
  // Выше температуры коксования масла трение сухое при любом зазоре.
  const sFilm = (th.filmK - (thermalSpec.oilFilmDryK - th.filmShiftK)) / 40;
  // Сомкнувшийся замок кольца распирает кольцо в цилиндре — тот же эффект.
  const sRing = (0.005 - th.ringGapM * 1e3) / 0.02;
  th.scuffLevel = Math.max(0, Math.min(1.5, Math.max(sPiston, sRing, sFilm)));
}

/** Площадь прорыва газов мимо кольца, м². */
function getRingLeakArea() {
  const th = engineThermal;
  // Замок кольца: щель ≈ зазор × радиальная высота канала; плюс задиры и прогар.
  const gapArea = Math.max(0, th.ringGapM) * 0.35e-3;
  const rock = Math.max(0, th.clearanceSkirtM - 0.05e-3) * 0.4e-3; // перекладка поршня при большом зазоре
  const wear = typeof REG.getWearRingLeakExtraM2 === "function" ? REG.getWearRingLeakExtraM2() : 0;
  return 0.02e-6 + gapArea + rock + getScuffLeakArea(th.scuff) + th.holed * 150e-6 + wear;
}

/**
 * Утечка через задиры, м². Лёгкий задир — отдельные осевые риски под кольцом
 * (глубина ~0.02 мм, суммарная ширина несколько мм) — почти не влияет.
 * Тяжёлый — алюминий намазан на зеркало и в канавку, кольцо залегает и перестаёт
 * прилегать по всей окружности: щель ≈ π·D × (0.02…0.04 мм) ≈ 4…7 мм².
 */
function getScuffLeakArea(scuff) {
  const s = Math.max(0, Math.min(1, scuff));
  return 0.8e-6 * s + 6.5e-6 * s * s * s * s;
}

/** Множитель вязкостного трения от температуры масла (холодный мотор крутится туже). */
function getOilViscosityFactor() {
  const T = engineThermal.T;
  const Toil = 0.5 * (T.barrel + T.crank);
  const visc = Math.exp(1500 * (1 / Toil - 1 / thermalSpec.oilRefK));
  const lube = 1 + 0.5 * Math.max(0, 1 - engineThermal.oilSupply);
  return (0.7 + 0.3 * Math.max(0.6, Math.min(4.5, visc))) * lube;
}

/** Доп. давление трения от задиров (Па). */
function getScuffFmep() {
  const th = engineThermal;
  // Накопленный задир: шероховатое зеркало и наплывы алюминия на юбке трутся при каждом ходе.
  return thermalSpec.scuffFmepPa * th.scuffLevel * th.scuffLevel + th.scuff * 0.9e5;
}

/** Нижний предел воспламенения φ: у холодных стенок пламя гаснет раньше. */
function getLeanLimitPhi() {
  const T = engineThermal.T;
  const Tw = 0.5 * (T.head + T.barrel);
  return 0.55 + 0.2 * clamp01((340 - Tw) / 80);
}

/**
 * Испарение бензина. Возвращает долю топлива из жиклёров, оседающую плёнкой на стенках
 * (на холодных стенках почти вся тяжёлая часть бензина не испаряется в потоке).
 */
function getFuelDepositFraction() {
  return 0.15 + 0.55 * clamp01((345 - engineThermal.T.crank) / 75);
}

/** Скорость испарения плёнки, 1/с (растёт с температурой стенок картера). */
function getFilmEvapRate() {
  return Math.min(80, 12 * Math.exp((engineThermal.T.crank - 320) / 22));
}

/** Множитель скорости поршня в формуле Хоэнберга (раз за кадр): (Sp + 1.4)^0.8. */
function getHohenbergSpeedFactor(meanPistonSpeed) {
  return thermalSpec.hohenbergMult * 130 * Math.pow(Math.max(0, meanPistonSpeed) + 1.4, 0.8);
}

/** Коэффициент теплоотдачи в цилиндре (Хоэнберг): h = 130·V^-0.06·p^0.8·T^-0.4·(Sp+1.4)^0.8, Вт/(м²·К). */
function getCylinderHeatTransferCoeff(V, p, T, speedFactor) {
  const pBar = Math.max(0.05, p / 1e5);
  return speedFactor * Math.exp(0.8 * Math.log(pBar) - 0.4 * Math.log(Math.max(250, T)) - 0.06 * Math.log(V));
}

/** Задержка самовоспламенения несгоревшей смеси, с. */
function getKnockDelaySec(pPa, Tu, phi, residual = 0) {
  const pAtm = Math.max(0.5, pPa / 101325);
  // Дуо — Эйза калиброваны по эталонным топливам (ОЧ = RON = MON). У товарного бензина
  // моторное ОЧ ниже исследовательского на ~10 (чувствительность); горячий заряд 2Т
  // частично сдвигает стойкость к моторному методу — берём четверть разницы.
  const on = thermalSpec.octane - 0.25 * thermalSpec.octaneSensitivity;
  const tauMs = thermalSpec.knockA * Math.pow(on / 100, 3.402) * Math.pow(pAtm, -1.7) * Math.exp(thermalSpec.knockB / Math.max(400, Tu));
  // Богатая смесь подавляет детонацию (испарение лишнего топлива, медленнее цепные реакции).
  const rich = 1 + 3 * Math.max(0, phi - 1.1);
  // Остаточные газы — инертный разбавитель (как рециркуляция): меньше концентрация топлива
  // и кислорода, цепные реакции идут медленнее. Задержка растёт ~ (1 − x)^-2.
  const dil = Math.pow(Math.max(0.15, 1 - Math.max(0, residual)), -2);
  return (tauMs * rich * dil) / 1000;
}

/** Конвекция от обдува, Вт/(м²·К): естественная + вынужденная по скорости потока. */
function getCoolingH() {
  const v = Math.max(0, engineThermal.airSpeed);
  return 6 + 7 * Math.pow(v, 0.75);
}

/** Интегрирование температур деталей за кадр (dt — модельное время кадра, с). */
function stepEngineThermal(dt) {
  const th = engineThermal;
  if (!th.initialized) initEngineThermal();
  const T = th.T;
  const C = thermalSpec.C;
  const G = thermalSpec.G;
  const cHead = engineBuild.headHeatCapJK;
  const cBarrel = engineBuild.barrelHeatCapJK;
  const coolHead = { A: engineBuild.headCoolAreaM2, eps: thermalSpec.cool.head.eps };
  const coolBarrel = { A: engineBuild.barrelCoolAreaM2, eps: thermalSpec.cool.barrel.eps };
  const Q = th.Q;
  const accel = th.accel;
  const tTotal = dt * accel;
  const n = Math.max(1, Math.min(400, Math.ceil(tTotal / 0.02)));
  const h = tTotal / n;
  const hConv = getCoolingH();
  const Ta = th.ambientK;
  const linerG = th.ironLiner ? thermalSpec.ironLinerG : 1;
  // Тепло от газа и трения накоплено за dt; при ускорении времени оно идёт ×accel.
  const qRate = {};
  for (const k of Object.keys(T)) qRate[k] = dt > 0 ? Q[k] / dt : 0;
  const ext = (node, spec) => spec.A * (hConv * (spec.hFactor ?? 1) * (T[node] - Ta) + spec.eps * STEFAN_BOLTZMANN * (Math.pow(T[node], 4) - Math.pow(Ta, 4)));
  for (let i = 0; i < n; i += 1) {
    const fHB = G.headBarrel * (T.head - T.barrel);
    const fBC = G.barrelCrank * (T.barrel - T.crank);
    const fCS = G.crownSkirt * (T.crown - T.skirt);
    const fCR = G.crownRing * (T.crown - T.ring);
    const fRB = G.ringBarrel * linerG * (T.ring - T.barrel);
    const fSB = G.skirtBarrel * linerG * (T.skirt - T.barrel);
    const fPB = G.pipeBarrel * (T.pipe - T.barrel);
    const dHead = qRate.head - fHB - ext("head", coolHead);
    const dBarrel = qRate.barrel + fHB - fBC + fRB + fSB + fPB - ext("barrel", coolBarrel);
    const dCrown = qRate.crown - fCS - fCR;
    const dSkirt = qRate.skirt + fCS - fSB;
    const dRing = qRate.ring + fCR - fRB;
    const dCrank = qRate.crank + fBC - ext("crank", thermalSpec.cool.crank);
    const dPipe = qRate.pipe - fPB - ext("pipe", thermalSpec.cool.pipe);
    T.head += (dHead * h) / cHead;
    T.barrel += (dBarrel * h) / cBarrel;
    T.crown += (dCrown * h) / C.crown;
    T.skirt += (dSkirt * h) / C.skirt;
    T.ring += (dRing * h) / C.ring;
    T.crank += (dCrank * h) / C.crank;
    T.pipe += (dPipe * h) / C.pipe;
    for (const k of Object.keys(T)) T[k] = Math.max(200, Math.min(1800, T[k]));
  }
  let qSum = 0;
  for (const k of Object.keys(Q)) {
    qSum += Q[k];
    Q[k] = 0;
  }
  if (dt > 0) th.lastWallHeatW += (qSum / dt - th.lastWallHeatW) * (1 - Math.exp(-dt / 0.158));
  // Местный перегрев стороны выпуска: следует за теплом в стенку окна с запаздыванием в секунды.
  if (dt > 0) th.portHeatW += (th.portHeatJ / dt - th.portHeatW) * Math.min(1, dt * 20);
  th.portHeatJ = 0;
  const exTarget = Math.min(thermalSpec.exhaustSidePistonMaxK, Math.max(0, th.portHeatW) * thermalSpec.exhaustSidePistonKPerW);
  th.exhaustSideK += (exTarget - th.exhaustSideK) * (1 - Math.exp(-tTotal / thermalSpec.exhaustSideTauS));

  updateThermalClearances();

  // Прогар днища: силумин размягчается и выгорает выше ~560 °C.
  if (T.crown > engineBuild.crownMeltK) {
    th.holed = Math.min(1, th.holed + ((T.crown - engineBuild.crownMeltK) / 40) * tTotal * 0.05);
  }
  th.knockLevel *= Math.exp(-dt / 0.4);
}

/** Тепло за подшаг газовой модели: в деталь node, Дж (может быть < 0 — деталь отдаёт газу). */
function addThermalHeat(node, joules) {
  engineThermal.Q[node] += joules;
}

/**
 * Механика задиров за кадр. Возвращает true, если поршень заклинило (коленвал встал).
 * omega — угловая скорость, рад/с; dt — модельное время кадра.
 */
function updateSeizure(omega, dt) {
  const th = engineThermal;
  updateOverrevDamage(omega, dt);
  if (th.rodBroken) return true;
  const cMm = th.clearanceM * 1e3;
  const ringMm = th.ringGapM * 1e3;
  const interference = cMm <= thermalSpec.seizeMm || ringMm <= -0.01;
  if (th.seized) {
    if (cMm > thermalSpec.unseizeMm && ringMm > 0.002) th.seized = false;
    return th.seized;
  }
  if (th.scuffLevel > 0 && omega > 1) {
    const rpm = (omega * 60) / (2 * Math.PI);
    th.scuff = Math.min(1, th.scuff + 0.08 * th.scuffLevel * th.scuffLevel * dt * Math.max(0.2, rpm / 6000));
  }
  if (interference && omega > 0.5) {
    th.seized = true;
    th.seizeCount += 1;
    th.scuff = Math.min(1, th.scuff + 0.25);
  }
  if (interference && omega <= 0.5) th.seized = true; // остывший натяг: не провернуть
  return th.seized;
}

/** Нагрузка на шатун относительно предела выносливости: F ∝ r·ω². */
function getRodLoadRatio(omega) {
  const stroke = typeof REG.gasModel !== "undefined" && REG.gasModel.strokeM > 0 ? REG.gasModel.strokeM : thermalSpec.rodRefStrokeM;
  const omegaSafe = (engineBuild.rodSafeRpm * 2 * Math.PI) / 60;
  return (stroke / thermalSpec.rodRefStrokeM) * (omega / omegaSafe) * (omega / omegaSafe);
}

/** Усталость шатуна и износ шатунного подшипника от перекрута (механика, реальное время). */
function updateOverrevDamage(omega, dt) {
  const th = engineThermal;
  th.rodLoad = getRodLoadRatio(Math.max(0, omega));
  if (th.rodBroken || th.rodLoad <= 1) return;
  const rate = thermalSpec.rodDamagePerS * (Math.pow(th.rodLoad, thermalSpec.rodBasquinExp) - 1);
  th.rodWear = Math.min(1, th.rodWear + rate * dt);
  if (th.rodWear >= 1) {
    th.rodBroken = true;
    th.rodBreakOmega = omega; // для анимации: с какой скоростью коленвал провернётся до заклинивания
  }
}

/** Доп. среднее давление трения от разбитого подшипника, Па. */
function getBearingFmep() {
  // Износ подшипников ведёт wear.js (верхняя/нижняя головка, коренные).
  if (typeof REG.getWearBearingFmepPa === "function") return REG.getWearBearingFmepPa();
  const w = engineThermal.rodWear;
  return thermalSpec.bearingFmepPa * w * w;
}

// ───────────────────────────── цвет нагретого металла ─────────────────────────────

const METAL_BASE_RGB = [122, 138, 154];
const METAL_HEAT_RGB = [150, 58, 40];
// Свечение накала (≈ излучение чёрного тела, как его видит глаз в полутьме).
const INCANDESCENT_STOPS = [
  [760, [90, 8, 0]],
  [850, [165, 22, 0]],
  [950, [220, 50, 5]],
  [1050, [255, 95, 15]],
  [1200, [255, 155, 45]],
  [1400, [255, 220, 150]]
];

function lerpRgb(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Цвет стенки при температуре T (К). Возвращает { rgb, glow }: glow 0..1 — сила свечения.
 * До ~480 °C металл в действительности не светится — плавный уход в красно-бурый
 * показывает нагрев условно; выше точки Дрейпера (≈525 °C) — настоящее свечение накала.
 */
function getHotMetalColor(T) {
  const s = clamp01((T - 340) / 400);
  let rgb = lerpRgb(METAL_BASE_RGB, METAL_HEAT_RGB, s * s * (3 - 2 * s));
  let glow = 0;
  if (T > INCANDESCENT_STOPS[0][0]) {
    let inc = INCANDESCENT_STOPS[INCANDESCENT_STOPS.length - 1][1];
    for (let i = 0; i < INCANDESCENT_STOPS.length - 1; i += 1) {
      const [t0, c0] = INCANDESCENT_STOPS[i];
      const [t1, c1] = INCANDESCENT_STOPS[i + 1];
      if (T <= t1) {
        inc = lerpRgb(c0, c1, (T - t0) / (t1 - t0));
        break;
      }
    }
    glow = clamp01((T - 760) / 400);
    rgb = lerpRgb(rgb, inc, clamp01((T - 760) / 120));
  }
  return { rgb, glow };
}

function rgbCss(rgb, a = 1) {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a})`;
}

function kToC(T) {
  return T - 273.15;
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.thermal = {
  thermalSpec,
  engineThermal,
  initEngineThermal,
  warmUpEngineThermal,
  coolDownEngineThermal,
  rebuildEngineThermal
};

Object.defineProperty(REG, "engineThermal", { value: engineThermal, writable: false, configurable: true, enumerable: true });

// Замена гильзы или поршня: зазоры пересчитываются сразу, не дожидаясь шага.
onEngineBuildChange(() => {
  engineThermal.ironLiner = engineBuild.liner === "iron";
  if (engineThermal.initialized) updateThermalClearances();
});

export { INCANDESCENT_STOPS, METAL_BASE_RGB, METAL_HEAT_RGB, STEFAN_BOLTZMANN, THERMAL_T_REF, addThermalHeat, coolDownEngineThermal, engineThermal, getBearingFmep, getBoreAlpha, getCoolingH, getCylinderHeatTransferCoeff, getFilmEvapRate, getFuelDepositFraction, getHohenbergSpeedFactor, getHotMetalColor, getKnockDelaySec, getLeanLimitPhi, getOilViscosityFactor, getRingLeakArea, getRodLoadRatio, getScuffFmep, getScuffLeakArea, initEngineThermal, kToC, lerpRgb, makeThermalAccumulator, readThermalInput, readThermalSettings, rebuildEngineThermal, rgbCss, stepEngineThermal, thermalSpec, updateOverrevDamage, updateSeizure, updateThermalClearances, warmUpEngineThermal };
