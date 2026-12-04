import { REG } from "../registry.ts";
import { FUEL_LHV, GAS_CP, GAS_GAMMA, GAS_R, ORIFICE_PR_CRIT, gasMixH, gasMixMR, gasMixU, gasSolveT, getExhaustPortWidthM, isSimplifiedPhysics, orificeMassFlow } from "./gas-model.js";
import { engineGeom } from "./engine-state.ts";
import { getPassThroughOpenings } from "./engine-geometry.ts";
import { EngineModel } from "../geometry/engine-model.js";
import { coreStorage } from "../env.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "exhaustPipe", { get: () => exhaustPipe, configurable: true, enumerable: true });
REG.getExhaustPipeDiameterAt = getExhaustPipeDiameterAt;
REG.isExhaustPipeRemoved = isExhaustPipeRemoved;
REG.initExhaustPipe = initExhaustPipe;
REG.syncExhaustDuctVolume = syncExhaustDuctVolume;
REG.stepExhaustPipe = stepExhaustPipe;
REG.resetExhaustPipeFrameVelocity = resetExhaustPipeFrameVelocity;
REG.updateExhaustPipeAverages = updateExhaustPipeAverages;

/**
 * Резонатор (расширительная камера) — нестационарная квазиодномерная газодинамика.
 *
 * Газ в трубе описывают уравнения Эйлера для канала переменного сечения A(s):
 *     ∂(ρA)/∂t   + ∂(ρuA)/∂s          = 0
 *     ∂(ρuA)/∂t  + ∂((ρu² + p)A)/∂s   = p·dA/ds − τ_w·πD
 *     ∂(EA)/∂t   + ∂(u(E + p)A)/∂s     = −q_w·πD
 *     ∂(ρYA)/∂t  + ∂(ρuYA)/∂s         = 0      (Y — доли воздуха и паров бензина, остальное — выхлоп)
 * Конечные объёмы ≈2.2 см, поток через грани — приближённый римановский решатель HLLC,
 * второй порядок — MUSCL-Hancock с ограничителем ван Альбады. Трение — коэффициент Фаннинга,
 * теплоотдача в стенку — Диттус — Боэлтер (×1.6 за пульсации), тепло уходит в узел «труба»
 * тепловой модели (thermal.js).
 *
 * Отсюда без «подгонки» получается всё, чем резонатор работает:
 *   • волна продувки уходит в трубу; расширяющийся диффузор отражает её волной РАЗРЕЖЕНИЯ,
 *     которая возвращается к окну в продувку и высасывает выхлоп из цилиндра (и тянет
 *     через перепуски свежий заряд — наполнение растёт);
 *   • сужающийся конус-отражатель отражает волну ДАВЛЕНИЯ («запирающий импульс»), она
 *     приходит к окну перед его закрытием и заталкивает обратно в цилиндр свежую смесь,
 *     выброшенную в выпуск при продувке (возврат топлива, дозарядка);
 *   • время пробега волн ∝ длина / скорость звука, поэтому прибавка есть только в узкой
 *     полосе оборотов, а горячая труба (выше c) настроена на более высокие обороты;
 *   • узкий «стингер» держит в трубе подпор и греет газ.
 *
 * Труба начинается прямо у окна: первые ячейки — канал выпуска в отливке цилиндра (по рисунку:
 * от окна до фланца, сечение растёт от окна к фланцу), дальше — резонатор от фланца.
 * Окно — граничное условие «цилиндр → струя через открытую поршнем щель → труба»: расход по
 * уравнению истечения (с запиранием), считается НЕЯВНО по давлению первой ячейки после подшага
 * (иначе маленькая ячейка раскачивается); в ячейку входит импульс струи из щели (а не покоящийся
 * газ) — без этого импульс продувки гасится и волна в трубе получается слабой. На срезе
 * стингера — распад разрыва с неподвижным атмосферным воздухом (HLLC).
 */

const EXHAUST_PIPE_DX = 0.03;          // длина ячейки, м (≈70 ячеек на 1.5 м)
// «Упрощённая физика»: ячейки крупнее (≈0.4× работы трубы). Скорость волн та же — настройка
// резонатора на обороты сохраняется, но фронты волн размазываются сильнее и пики давления ниже.
const EXHAUST_PIPE_DX_SIMPLIFIED = 0.04;
const EXHAUST_PIPE_HEAT_DT = 2e-4;      // коэффициенты теплообмена и трения пересчитываются раз в 0.2 мс
const EXHAUST_PIPE_CFL = 0.9;
const EXHAUST_PIPE_FRICTION_CF = 0.0045; // коэффициент трения Фаннинга (стальная сварная труба)
const EXHAUST_PIPE_HEAT_BOOST = 1.6;     // пульсирующее течение отдаёт тепло лучше стационарного
const EXHAUST_PIPE_ACOUSTIC_OMEGA = 2 * Math.PI * 150; // первая (четвертьволновая) мода трубы, рад/с
// Вязкий + тепловой акустический пограничный слой (тепловой даёт сравнимые потери, ≈×(1+(γ−1)/√Pr)).
const EXHAUST_PIPE_STOKES_MULT = 1 + (1.35 - 1) / Math.sqrt(0.7);

// Резонатор по умолчанию в духе YZ125, компактный (диаметры внутренние, мм; s — от фланца выпуска, мм).
// Без глушителя: стингер открыт в атмосферу. Середина отражающего конуса ≈0.76 м от фланца +
// ≈70 мм канала в цилиндре. Длины подобраны на стенде: пик мощности ≈11 тыс. об/мин при фазе
// выпуска ≈196° (газ в трубе ≈850–900 K), полоса прибавки ≈8.5–11 тыс.
const EXHAUST_PIPE_DEFAULT_PROFILE = [
  { s: 0, d: 45 },      // коллектор (колено); у фланца Ø подстраивается под выход канала в цилиндре
  { s: 114, d: 46 },
  { s: 352, d: 62 },    // первый диффузор (малый угол)
  { s: 570, d: 92 },    // второй диффузор (круче)
  { s: 653, d: 92 },    // «пузо»
  { s: 860, d: 22 },    // отражающий конус
  { s: 1037, d: 22 }    // стингер — срез в атмосферу
];
// Пределы для редактора (мм).
const EXHAUST_PIPE_LIMITS = { dMin: 12, dMax: 200, segMin: 5, lenMin: 200, lenMax: 2500, maxPoints: 16 };
const EXHAUST_PIPE_STORAGE_KEY = "twostroke.exhaust-pipe-profile.v1";

// Диаметр первой точки (у фланца) не задаётся: труба продолжает канал выпуска в цилиндре,
// и её начало подстраивается под выход канала (syncExhaustPipeFlangeDiameter).
const EXHAUST_PIPE_PROFILES = {
  expansion: EXHAUST_PIPE_DEFAULT_PROFILE.map(p => ({ ...p }))
};

function cloneExhaustPipeProfile(pts) {
  return pts.map(p => ({ s: p.s, d: p.d }));
}

/**
 * Привести профиль к допустимому: по возрастанию s, первая точка на фланце (s = 0), шаг не меньше
 * segMin, диаметры и длина в пределах. Возвращает новый массив или null, если точек меньше двух.
 */
function normalizeExhaustPipeProfile(raw) {
  if (!Array.isArray(raw)) return null;
  const L = EXHAUST_PIPE_LIMITS;
  const pts = raw
    .map(p => ({ s: Number(p && p.s), d: Number(p && p.d) }))
    .filter(p => Number.isFinite(p.s) && Number.isFinite(p.d))
    .sort((a, b) => a.s - b.s)
    .slice(0, L.maxPoints);
  if (pts.length < 2) return null;
  pts[0].s = 0;
  for (let i = 0; i < pts.length; i += 1) {
    pts[i].d = Math.round(Math.min(L.dMax, Math.max(L.dMin, pts[i].d)) * 10) / 10;
    if (i > 0) pts[i].s = Math.max(pts[i].s, pts[i - 1].s + L.segMin);
    pts[i].s = Math.round(pts[i].s);
  }
  const last = pts[pts.length - 1];
  if (last.s < L.lenMin) last.s = L.lenMin;
  if (last.s > L.lenMax) {
    // Сжать всё пропорционально.
    const k = L.lenMax / last.s;
    for (const p of pts) p.s = Math.round(p.s * k);
  }
  for (let i = 1; i < pts.length; i += 1) if (pts[i].s <= pts[i - 1].s) return null;
  return pts;
}

/** Поставить профиль резонатора (физика подхватит его при следующей инициализации трубы). */
function setExhaustPipeProfile(raw) {
  const pts = normalizeExhaustPipeProfile(raw) || cloneExhaustPipeProfile(EXHAUST_PIPE_DEFAULT_PROFILE);
  EXHAUST_PIPE_PROFILES.expansion = pts;
  syncExhaustPipeFlangeDiameter();
  return pts;
}

/**
 * Диаметр выхода канала выпуска в цилиндре (у фланца), мм. Окно в зеркале прямоугольное, а к
 * фланцу канал переходит в круг — на разрезе видна его высота, она и есть диаметр. (Раньше брался
 * круг той же площади, что прямоугольник «высота × ширина окна»: у высокого фланца он выходил
 * заметно уже нарисованного канала, и труба на стыке сужалась ступенькой.)
 */
function getExhaustFlangeDiameterMm() {
  if (typeof engineGeom === "undefined" || !engineGeom || typeof getPassThroughOpenings !== "function") return null;
  const ex = getPassThroughOpenings().exhaust;
  if (!ex || !Number.isFinite(ex.outY2 - ex.outY1)) return null;
  const mPerPx = REG.engineSpec.strokeM / EngineModel.DEFAULT_STROKE_PX;
  const d = Math.max(1, ex.outY2 - ex.outY1) * mPerPx * 1000;
  return Number.isFinite(d) ? d : null;
}

/** Начало трубы = выход канала в цилиндре. Вызывать после любой смены геометрии или профиля. */
function syncExhaustPipeFlangeDiameter() {
  const d = getExhaustFlangeDiameterMm();
  if (d === null) return;
  const L = EXHAUST_PIPE_LIMITS;
  EXHAUST_PIPE_PROFILES.expansion[0].d = Math.round(Math.min(L.dMax, Math.max(L.dMin, d)) * 10) / 10;
}

function loadExhaustPipeProfile() {
  let raw = null;
  const text = coreStorage.getItem(EXHAUST_PIPE_STORAGE_KEY);
  try {
    raw = JSON.parse(text || "null");
  } catch (err) {
    // Не молча (Э1.12): сохранённый профиль потерян — труба будет заводской, а это другой мотор.
    console.warn(`Профиль резонатора (${EXHAUST_PIPE_STORAGE_KEY}) повреждён — взят заводской.`, err, text);
    raw = null;
  }
  return setExhaustPipeProfile(raw && raw.points);
}

function saveExhaustPipeProfile(pts) {
  try {
    coreStorage.setItem(EXHAUST_PIPE_STORAGE_KEY, JSON.stringify({ points: cloneExhaustPipeProfile(pts) }));
    return true;
  } catch {
    return false;
  }
}

loadExhaustPipeProfile();

/**
 * Сводка по профилю для редактора: длина, объём, где отражающий конус и диффузор, и грубая
 * оценка оборотов настройки — волна давления от окна доходит до середины отражающего конуса
 * и возвращается за время, пока окно открыто: 2·L/c = θ/(6·N)  ⇒  N = θ·c / (12·L).
 * ductMm — канал в цилиндре (окно → фланец), exDeg — фаза выпуска, Tgas — газ в трубе.
 */
function getExhaustPipeProfileSummary(pts, ductMm = 0, exDeg = 0, Tgas = 870) {
  let volume = 0;
  let bestDrop = 0;
  let bestRise = 0;
  let reflectorMm = null;
  let diffuserMm = null;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    const h = (b.s - a.s) / 1000;
    const d1 = a.d / 1000;
    const d2 = b.d / 1000;
    volume += (Math.PI / 12) * h * (d1 * d1 + d1 * d2 + d2 * d2);
    // Сила отражения ∝ относительному изменению сечения.
    const rel = (b.d * b.d - a.d * a.d) / Math.max(a.d * a.d, b.d * b.d);
    if (-rel > bestDrop) { bestDrop = -rel; reflectorMm = 0.5 * (a.s + b.s); }
    if (rel > bestRise) { bestRise = rel; diffuserMm = 0.5 * (a.s + b.s); }
  }
  const c = Math.sqrt(GAS_GAMMA * GAS_R * Tgas);
  const tuneLenM = reflectorMm !== null && bestDrop > 0.3 ? (reflectorMm + ductMm) / 1000 : null;
  return {
    lengthMm: pts[pts.length - 1].s,
    volume,
    reflectorMm: bestDrop > 0.3 ? reflectorMm : null,
    diffuserMm: bestRise > 0.3 ? diffuserMm : null,
    tuneRpm: tuneLenM && exDeg > 0 ? (exDeg * c) / (12 * tuneLenM) : null,
    outletD: pts[pts.length - 1].d
  };
}

const exhaustPipe = {
  initialized: false,
  profileKey: "",
  n: 0,
  nDuct: 0,        // ячейки канала выпуска в цилиндре (от окна до фланца)
  ductLen: 0,      // длина канала, м
  dx: EXHAUST_PIPE_DX,
  length: 0,       // длина от фланца до среза стингера, м
  // Геометрия: сечения граней, средние сечения и объёмы ячеек, диаметры; s — от окна.
  Af: null, Ac: null, Vc: null, Dc: null, sc: null, Cf: null,
  // Консервативные переменные на единицу объёма.
  rho: null, mom: null, E: null, ra: null, rf: null,
  // Рабочие массивы.
  wr: null, wu: null, wp: null, wa: null, wf: null, wc: null,
  dr: null, du: null, dp: null, da: null, df: null,
  Lr: null, Lu: null, Lp: null, La: null, Lf: null,
  Rr: null, Ru: null, Rp: null, Ra: null, Rf: null,
  fM: null, fP: null, fE: null, fA: null, fF: null,
  Tavg: null,
  uSum: null,      // ∫u·dt по ячейкам за кадр — средняя скорость газа для частиц
  uSumT: 0,
  tAcc: 0,         // время, накопленное до следующего шага трубы
  hNext: 1e-5,     // шаг по Куранту по последнему состоянию
  heatAcc: 0,
  // Итоги последнего шага (для частиц, звука, HUD).
  outletQ: 0,      // объёмный расход из среза стингера, м³/с
  outletMdot: 0,
  fuelOut: 0,      // бензин, ушедший в атмосферу за кадр, кг
  heatToWall: 0,   // Дж за кадр — в трубу
  heatToPort: 0,   // Дж за кадр — в стенку канала выпуска (цилиндр)
  afterburnJ: 0,   // Дж за кадр — теплота догорания бензина в трубе
  afterburnW: 0,   // сглаженная мощность догорания, Вт (HUD)
  // Поток через фланец (канал → резонатор) за физический шаг: для частиц.
  flange: { m: 0, a: 0, f: 0, b: 0 },
  // Вышедшее из среза с прошлого кадра шлейфа: масса, воздух, бензин, Σm·T, Σm·u.
  smoke: { m: 0, a: 0, f: 0, mT: 0, mU: 0 }
};

function getExhaustPipeProfileKey() {
  return "expansion";
}

/** Диаметр резонатора, мм; s — мм от фланца. */
function getExhaustPipeDiameterAt(sMm, key = exhaustPipe.profileKey || "expansion") {
  const pts = EXHAUST_PIPE_PROFILES[key];
  if (sMm <= pts[0].s) return pts[0].d;
  for (let i = 1; i < pts.length; i += 1) {
    if (sMm <= pts[i].s) {
      const t = (sMm - pts[i - 1].s) / (pts[i].s - pts[i - 1].s);
      return pts[i - 1].d + (pts[i].d - pts[i - 1].d) * t;
    }
  }
  return pts[pts.length - 1].d;
}

/** Длина от фланца до среза стингера, м. */
function getExhaustPipeLengthM(key = "expansion") {
  const pts = EXHAUST_PIPE_PROFILES[key];
  return pts[pts.length - 1].s / 1000;
}

/**
 * Канал выпуска в цилиндре по рисунку: длина от окна до фланца и эквивалентные диаметры
 * (сечение окна при полном открытии → выход к фланцу), мм.
 */
function getExhaustDuctShapeMm() {
  const M = REG.gasModel.mPerPx;
  const ex = getPassThroughOpenings().exhaust;
  const w = getExhaustPortWidthM();
  const eq = (hPx) => 2 * Math.sqrt((Math.max(1, hPx) * M * w) / Math.PI) * 1000;
  return {
    len: Math.max(20, (engineGeom.rightSpurW ?? 80) * M * 1000),
    d0: eq(ex.y2 - ex.y1),
    // Выход к фланцу — круглый, как начало трубы (getExhaustFlangeDiameterMm).
    d1: Math.max(1, ex.outY2 - ex.outY1) * M * 1000
  };
}

/** Резонатор снят (engine-assembly.js): канал выпуска открыт в атмосферу у фланца. */
function isExhaustPipeRemoved() {
  return typeof REG.isPartInstalled === "function" && typeof REG.isAssemblyEnabled === "function" && REG.isAssemblyEnabled() && !REG.isPartInstalled("pipe");
}

/** Диаметр в точке s (мм от окна): канал в цилиндре, затем резонатор. */
function getExhaustPipeDiameterAbs(sMm, key) {
  const ductMm = exhaustPipe.ductLen * 1000;
  if (sMm < ductMm) {
    const d = exhaustPipe.ductShape;
    return d.d0 + (d.d1 - d.d0) * (sMm / ductMm);
  }
  // Без трубы за фланцем — один короткий участок того же диаметра и открытый срез.
  if (exhaustPipe.removed) return exhaustPipe.ductShape.d1;
  return getExhaustPipeDiameterAt(sMm - ductMm, key);
}

/** Сечения и объёмы ячеек по профилю (конусы — усечённые конусы). */
function applyExhaustPipeGeometry(key) {
  const P = exhaustPipe;
  P.profileKey = key;
  for (let i = 0; i <= P.n; i += 1) {
    const d = getExhaustPipeDiameterAbs(i * P.dx * 1000, key) / 1000;
    P.Af[i] = Math.PI * 0.25 * d * d;
  }
  for (let i = 0; i < P.n; i += 1) {
    const d1 = getExhaustPipeDiameterAbs(i * P.dx * 1000, key) / 1000;
    const d2 = getExhaustPipeDiameterAbs((i + 1) * P.dx * 1000, key) / 1000;
    P.Vc[i] = (Math.PI / 12) * P.dx * (d1 * d1 + d1 * d2 + d2 * d2);
    P.Ac[i] = P.Vc[i] / P.dx;
    P.Dc[i] = 0.5 * (d1 + d2);
    P.sc[i] = (i + 0.5) * P.dx;
    P.Cf[i] = EXHAUST_PIPE_FRICTION_CF;
    // Длина ячейки для условия Куранта: волна должна не успеть «перелить» объём ячейки через
    // её большую грань. В резком расширении (стингер Ø22 → раструб Ø200 в одной ячейке) объём
    // мал по сравнению с площадью грани, и шаг по dx был в разы больше допустимого — труба
    // раскачивалась сама (≈3 кГц на заглушенном моторе). Для усечённого конуса Leff ≥ dx/3.
    P.Leff[i] = Math.min(P.dx, P.Vc[i] / Math.max(P.Af[i], P.Af[i + 1]));
  }
}

function initExhaustPipe(Tgas = 600) {
  const P = exhaustPipe;
  const key = getExhaustPipeProfileKey();
  P.ductShape = getExhaustDuctShapeMm();
  syncExhaustPipeFlangeDiameter();
  // Шаг сетки подогнан так, чтобы фланец пришёлся на грань ячейки.
  const simplified = typeof isSimplifiedPhysics === "function" && isSimplifiedPhysics();
  P.simplified = simplified;
  P.nDuct = simplified
    ? Math.max(2, Math.round(P.ductShape.len / 1000 / EXHAUST_PIPE_DX_SIMPLIFIED))
    : Math.max(3, Math.round(P.ductShape.len / 1000 / EXHAUST_PIPE_DX));
  P.dx = P.ductShape.len / 1000 / P.nDuct;
  P.removed = isExhaustPipeRemoved();
  const L = getExhaustPipeLengthM("expansion");
  P.n = P.nDuct + (P.removed ? 1 : Math.max(8, Math.round(L / P.dx)));
  P.ductLen = P.nDuct * P.dx;
  P.length = (P.n - P.nDuct) * P.dx;
  const n = P.n;
  const f = () => new Float64Array(n);
  const f1 = () => new Float64Array(n + 1);
  P.Af = f1(); P.Ac = f(); P.Vc = f(); P.Dc = f(); P.sc = f(); P.Cf = f(); P.Leff = f();
  P.rho = f(); P.mom = f(); P.E = f(); P.ra = f(); P.rf = f();
  P.wr = f(); P.wu = f(); P.wp = f(); P.wa = f(); P.wf = f(); P.wc = f();
  P.dr = f(); P.du = f(); P.dp = f(); P.da = f(); P.df = f();
  P.Lr = f(); P.Lu = f(); P.Lp = f(); P.La = f(); P.Lf = f();
  P.Rr = f(); P.Ru = f(); P.Rp = f(); P.Ra = f(); P.Rf = f();
  P.fM = f1(); P.fP = f1(); P.fE = f1(); P.fA = f1(); P.fF = f1();
  P.Tavg = null;
  P.uSum = f();
  P.uSumT = 0;
  P.tAcc = 0;
  P.heatAcc = 0;
  P.wHA = null;
  applyExhaustPipeGeometry(key);
  // Неподвижный газ при атмосферном давлении; в трубе — продукты сгорания (или воздух на холодную).
  const rho0 = REG.P_AMB / (GAS_R * Tgas);
  const ya = Tgas < 400 ? 1 : 0;
  for (let i = 0; i < n; i += 1) {
    P.rho[i] = rho0;
    P.mom[i] = 0;
    P.E[i] = REG.P_AMB / (GAS_GAMMA - 1);
    P.ra[i] = rho0 * ya;
    P.rf[i] = 0;
  }
  P.initialized = true;
}

/** Масса и состав газа в трубе (для проверок баланса). */
function getExhaustPipeTotals() {
  const P = exhaustPipe;
  let m = 0, a = 0, fu = 0, U = 0;
  for (let i = 0; i < P.n; i += 1) {
    m += P.rho[i] * P.Vc[i];
    a += P.ra[i] * P.Vc[i];
    fu += P.rf[i] * P.Vc[i];
    U += P.E[i] * P.Vc[i];
  }
  return { m, a, f: fu, b: m - a - fu, E: U };
}

/**
 * Канал выпуска (ячейки от окна до фланца) как объём для остальной модели: частицы, давление
 * у окна, теплообмен. Пишет в v поля 0D-объёма (V, m, a, f, b, U, p, T).
 */
function syncExhaustDuctVolume(v) {
  const P = exhaustPipe;
  let V = 0, m = 0, a = 0, fu = 0, Ein = 0;
  for (let i = 0; i < P.nDuct; i += 1) {
    const vc = P.Vc[i];
    const r = P.rho[i];
    V += vc;
    m += r * vc;
    a += P.ra[i] * vc;
    fu += P.rf[i] * vc;
    Ein += (P.E[i] - (0.5 * P.mom[i] * P.mom[i]) / r) * vc;
  }
  v.V = V;
  v.m = m;
  v.a = a;
  v.f = fu;
  v.b = Math.max(0, m - a - fu);
  v.p = ((GAS_GAMMA - 1) * Ein) / V;
  v.T = v.p * V / (m * GAS_R);
  v.R = GAS_R;
  v.U = gasMixU(v.a, v.f, v.b, v.T);
}

/** Давление, скорость, температура и доли в ячейке i (для отрисовки и частиц). */
function getExhaustPipeCell(i) {
  const P = exhaustPipe;
  const k = Math.max(0, Math.min(P.n - 1, i));
  const r = P.rho[k];
  const u = P.mom[k] / r;
  const p = (GAS_GAMMA - 1) * (P.E[k] - 0.5 * r * u * u);
  return { rho: r, u, p, T: p / (r * GAS_R), ya: P.ra[k] / r, yf: P.rf[k] / r };
}

// Ограничитель ван Альбады (гладкий, сохраняет монотонность).
function pipeSlope(a, b) {
  if (a * b <= 0) return 0;
  return (a * b * (a + b)) / (a * a + b * b);
}

/**
 * Открытый срез стингера. За срезом — «фиктивная ячейка» с атмосферным давлением и той же
 * скоростью, что в последней ячейке (при вытекании — газ трубы, при втекании — атмосферный
 * воздух); поток через срез — распад разрыва (HLLC). Так дозвуковая струя выходит при
 * атмосферном давлении, а энергия волн на срезе только рассеивается. (Характеристическое
 * условие Бенсона без глушителя раскачивало трубу на заглушенном моторе; неподвижный воздух
 * за срезом работал как пробка и душил выпуск.)
 */
function pipeOpenEndFlux(k, rL, uL, pL, aL, fL, rAmb, pR) {
  const P = exhaustPipe;
  const g = GAS_GAMMA;
  const g1 = g - 1;
  const uR = uL;
  const rR = uL >= 0 ? rL : rAmb;
  const cL = Math.sqrt((g * pL) / rL);
  const cR = Math.sqrt((g * pR) / rR);
  const SL = Math.min(uL - cL, uR - cR);
  const SR = Math.max(uL + cL, uR + cR);
  const EL = pL / g1 + 0.5 * rL * uL * uL;
  const ER = pR / g1 + 0.5 * rR * uR * uR;
  let m;
  let mo;
  let en;
  if (SL >= 0) {
    m = rL * uL; mo = m * uL + pL; en = uL * (EL + pL);
  } else if (SR <= 0) {
    m = rR * uR; mo = m * uR + pR; en = uR * (ER + pR);
  } else {
    const qL = rL * (SL - uL);
    const qR = rR * (SR - uR);
    const Ss = (pR - pL + qL * uL - qR * uR) / (qL - qR);
    if (Ss >= 0) {
      const k1 = qL / (SL - Ss);
      const F0 = rL * uL;
      m = F0 + SL * (k1 - rL);
      mo = F0 * uL + pL + SL * (k1 * Ss - F0);
      en = uL * (EL + pL) + SL * (k1 * (EL / rL + (Ss - uL) * (Ss + pL / qL)) - EL);
    } else {
      const k1 = qR / (SR - Ss);
      const F0 = rR * uR;
      m = F0 + SR * (k1 - rR);
      mo = F0 * uR + pR + SR * (k1 * Ss - F0);
      en = uR * (ER + pR) + SR * (k1 * (ER / rR + (Ss - uR) * (Ss + pR / qR)) - ER);
    }
  }
  P.fM[k] = m;
  P.fP[k] = mo;
  P.fE[k] = en;
  // Внутрь втекает чистый воздух, наружу — газ трубы.
  P.fA[k] = m >= 0 ? m * aL : m;
  P.fF[k] = m >= 0 ? m * fL : 0;
}

/**
 * Окно выпуска: цилиндр (большой объём, газ практически неподвижен) → щель площадью At (с Cd)
 * → первая ячейка трубы. Расход — по уравнению истечения, неявно: давления цилиндра и ячейки
 * берутся такими, какими они станут после подшага с этим расходом (бисекция). В ячейку входит
 * импульс струи из щели: m·u_щели + (p_щели − p₁)·At + p₁·A (недорасширенная струя при запирании).
 * Обратный поток (запирающая волна) — из ячейки в цилиндр тем же уравнением.
 * Возвращает массовый расход (>0 — из цилиндра) и пишет потоки в грань 0.
 */
function pipePortJunction(cyl, comp, At, h) {
  const P = exhaustPipe;
  const g = GAS_GAMMA;
  const A0 = P.Af[0];
  const r1 = P.wr[0];
  const p1 = P.wp[0];
  const T1 = p1 / (r1 * GAS_R);
  const Rc = cyl.R || GAS_R;
  if (!(At > 1e-9)) {
    P.fM[0] = 0; P.fP[0] = p1; P.fE[0] = 0; P.fA[0] = 0; P.fF[0] = 0;
    return 0;
  }
  const pc = cyl.p;
  const Tc = cyl.T;
  const V0 = P.Vc[0];
  const Vcyl = Math.max(1e-6, cyl.V);
  const m0 = orificeMassFlow(At, pc, Tc, p1, T1, Rc, GAS_R);
  let lo = Math.min(0, m0);
  let hi = Math.max(0, m0);
  for (let it = 0; it < 22; it += 1) {
    const mid = 0.5 * (lo + hi);
    const Ts = mid >= 0 ? Tc : T1;
    const k = g * (mid >= 0 ? Rc : GAS_R) * Ts * h;
    const gm = orificeMassFlow(At, pc - (k * mid) / Vcyl, Tc, p1 + (k * mid) / V0, T1, Rc, GAS_R) - mid;
    if (gm > 0) lo = mid; else hi = mid;
  }
  const m = 0.5 * (lo + hi);
  if (m >= 0) {
    // Струя из щели: в узком сечении давление не ниже критического.
    const pt = Math.max(p1, pc * ORIFICE_PR_CRIT);
    const Tt = Tc * Math.pow(Math.min(1, pt / pc), (g - 1) / g);
    const rt = pt / (Rc * Tt);
    const ut = m / Math.max(1e-9, rt * At);
    P.fM[0] = m / A0;
    P.fP[0] = (m * ut + (pt - p1) * At) / A0 + p1;
    P.fE[0] = (m * GAS_CP * Tc) / A0;
    P.fA[0] = P.fM[0] * comp.a;
    P.fF[0] = P.fM[0] * comp.f;
  } else {
    const ub = m / (r1 * A0);
    P.fM[0] = m / A0;
    P.fP[0] = m * ub / A0 + p1;
    P.fE[0] = (m * (GAS_CP * T1 + 0.5 * ub * ub)) / A0;
    P.fA[0] = P.fM[0] * P.wa[0];
    P.fF[0] = P.fM[0] * P.wf[0];
  }
  return m;
}

const PIPE_NO_FLOW = Object.freeze({ m: 0, a: 0, f: 0, b: 0, H: 0 });

/**
 * Шаг трубы на dt (с подшагами по условию Куранта).
 * cyl — цилиндр (gas-model): {p, T, V, m, a, f, U}; At — эффективная площадь окна (Cd·A), м²;
 * comp — состав газа, уходящего из цилиндра (модель продувки). Изменения цилиндра за подшаги
 * учитываются в локальной копии. Возвращает потоки через окно за dt: {m, a, f, b, H}
 * (>0 — из цилиндра в трубу); поток через фланец — в exhaustPipe.flange.
 */
function stepExhaustPipe(dt, cyl, At, comp, ambP, ambT, wallT, portWallT) {
  const P = exhaustPipe;
  // Труба шагает со своим шагом Куранта (обычно реже физического шага двигателя): время копится.
  P.tAcc += dt;
  const fl0 = P.flange;
  if (P.tAcc < P.hNext) {
    fl0.m = 0; fl0.a = 0; fl0.f = 0; fl0.b = 0;
    // outletQ (источник звука) держит последнее значение — иначе пилообразный шум.
    return PIPE_NO_FLOW;
  }
  dt = P.tAcc;
  P.tAcc = 0;
  const n = P.n;
  const nD = P.nDuct;
  const g = GAS_GAMMA;
  const gm = g - 1;
  const { rho, mom, E, ra, rf, wr, wu, wp, wa, wf, wc, dr, du, dp, da, df } = P;
  const { Lr, Lu, Lp, La, Lf, Rr, Ru, Rp, Ra, Rf, fM, fP, fE, fA, fF, Af, Vc, Ac, Leff } = P;
  const dx = P.dx;
  const out = { m: 0, a: 0, f: 0, b: 0, H: 0 };
  const fl = P.flange;
  fl.m = 0; fl.a = 0; fl.f = 0; fl.b = 0;
  // Локальная копия цилиндра (объём за шаг не меняем — поршень двигает gas-model).
  // Цилиндр считает свой газ по составу (gas-model.js: cv(T), R по компонентам) — здесь его копия.
  const cl = { p: cyl.p, T: cyl.T, V: cyl.V, R: cyl.R || GAS_R };
  let cA = cyl.a;
  let cF = cyl.f;
  let cB = cyl.b;
  let cU = cyl.U;
  const ca = comp.a;
  const cf = comp.f;
  let tLeft = dt;
  let outM = 0;
  let outQ = 0;
  let outFuel = 0;
  let guard = 0;
  while (tLeft > 1e-12 && guard < 64) {
    guard += 1;
    // Примитивные переменные и шаг по Куранту.
    let rate = 1 / dx;
    for (let i = 0; i < n; i += 1) {
      const r = rho[i];
      const u = mom[i] / r;
      let p = gm * (E[i] - 0.5 * r * u * u);
      if (!(p > 200)) { p = 200; E[i] = p / gm + 0.5 * r * u * u; }
      const c = Math.sqrt((g * p) / r);
      wr[i] = r; wu[i] = u; wp[i] = p; wa[i] = ra[i] / r; wf[i] = rf[i] / r; wc[i] = c;
      const s = (Math.abs(u) + c) / Leff[i];
      if (s > rate) rate = s;
    }
    const hCfl = EXHAUST_PIPE_CFL / rate;
    P.hNext = 0.92 * hCfl;
    const h = Math.min(tLeft, hCfl);
    tLeft -= h;
    // Ограниченные наклоны + полушаг Ханкока (в примитивных переменных).
    const hh = (0.5 * h) / dx;
    for (let i = 0; i < n; i += 1) {
      if (i === 0 || i === n - 1) {
        dr[i] = 0; du[i] = 0; dp[i] = 0; da[i] = 0; df[i] = 0;
      } else {
        dr[i] = pipeSlope(wr[i] - wr[i - 1], wr[i + 1] - wr[i]);
        du[i] = pipeSlope(wu[i] - wu[i - 1], wu[i + 1] - wu[i]);
        dp[i] = pipeSlope(wp[i] - wp[i - 1], wp[i + 1] - wp[i]);
        da[i] = pipeSlope(wa[i] - wa[i - 1], wa[i + 1] - wa[i]);
        df[i] = pipeSlope(wf[i] - wf[i - 1], wf[i + 1] - wf[i]);
      }
      const r = wr[i];
      const u = wu[i];
      const p = wp[i];
      // ∂W/∂t = −A(W)·∂W/∂s − (сечение меняется: ρu·A′/A, γpu·A′/A) за полшага.
      const lnA = (Af[i + 1] - Af[i]) / Ac[i];
      const r2 = r - hh * (u * dr[i] + r * du[i] + r * u * lnA);
      const u2 = u - hh * (u * du[i] + dp[i] / r);
      const p2 = p - hh * (g * p * du[i] + u * dp[i] + g * p * u * lnA);
      const a2 = wa[i] - hh * u * da[i];
      const f2 = wf[i] - hh * u * df[i];
      const ok = r2 - 0.5 * Math.abs(dr[i]) > 0 && p2 - 0.5 * Math.abs(dp[i]) > 0;
      if (ok) {
        Lr[i] = r2 - 0.5 * dr[i]; Rr[i] = r2 + 0.5 * dr[i];
        Lu[i] = u2 - 0.5 * du[i]; Ru[i] = u2 + 0.5 * du[i];
        Lp[i] = p2 - 0.5 * dp[i]; Rp[i] = p2 + 0.5 * dp[i];
        La[i] = a2 - 0.5 * da[i]; Ra[i] = a2 + 0.5 * da[i];
        Lf[i] = f2 - 0.5 * df[i]; Rf[i] = f2 + 0.5 * df[i];
      } else {
        // Сильный разрыв — первый порядок в этой ячейке.
        Lr[i] = Rr[i] = r; Lu[i] = Ru[i] = u; Lp[i] = Rp[i] = p; La[i] = Ra[i] = wa[i]; Lf[i] = Rf[i] = wf[i];
      }
    }
    // Потоки через внутренние грани — приближённый римановский решатель HLLC (Торо), прямо в
    // цикле: это самый горячий цикл всей модели.
    const g1 = g - 1;
    for (let k = 1; k < n; k += 1) {
      const rL = Rr[k - 1], uL = Ru[k - 1], pL = Rp[k - 1];
      const rR = Lr[k], uR = Lu[k], pR = Lp[k];
      // Оценки скоростей волн (Дэвис) — по скоростям звука в соседних ячейках.
      const cL = wc[k - 1];
      const cR = wc[k];
      const SL = Math.min(uL - cL, uR - cR);
      const SR = Math.max(uL + cL, uR + cR);
      let m;
      let mo;
      let en;
      if (SL >= 0) {
        m = rL * uL; mo = m * uL + pL; en = uL * (pL / g1 + 0.5 * m * uL + pL);
      } else if (SR <= 0) {
        m = rR * uR; mo = m * uR + pR; en = uR * (pR / g1 + 0.5 * m * uR + pR);
      } else {
        const qL = rL * (SL - uL);
        const qR = rR * (SR - uR);
        const Ss = (pR - pL + qL * uL - qR * uR) / (qL - qR);
        if (Ss >= 0) {
          const EL = pL / g1 + 0.5 * rL * uL * uL;
          const k1 = qL / (SL - Ss);
          const F0 = rL * uL;
          m = F0 + SL * (k1 - rL);
          mo = F0 * uL + pL + SL * (k1 * Ss - F0);
          en = uL * (EL + pL) + SL * (k1 * (EL / rL + (Ss - uL) * (Ss + pL / qL)) - EL);
        } else {
          const ER = pR / g1 + 0.5 * rR * uR * uR;
          const k1 = qR / (SR - Ss);
          const F0 = rR * uR;
          m = F0 + SR * (k1 - rR);
          mo = F0 * uR + pR + SR * (k1 * Ss - F0);
          en = uR * (ER + pR) + SR * (k1 * (ER / rR + (Ss - uR) * (Ss + pR / qR)) - ER);
        }
      }
      fM[k] = m;
      fP[k] = mo;
      fE[k] = en;
      // Состав переносится вверх по потоку.
      if (m >= 0) { fA[k] = m * Ra[k - 1]; fF[k] = m * Rf[k - 1]; } else { fA[k] = m * La[k]; fF[k] = m * Lf[k]; }
    }
    // Окно выпуска (неявно по давлениям после подшага).
    cl.T = gasSolveT(cA, cF, cB, cU, cl.T);
    const cMR = gasMixMR(cA, cF, cB);
    cl.R = cMR / Math.max(1e-12, cA + cF + cB);
    cl.p = (cMR * cl.T) / cl.V;
    const T1j = wp[0] / (wr[0] * GAS_R);
    pipePortJunction(cl, comp, At, h);
    // Срез стингера: атмосфера (втекает чистый воздух).
    pipeOpenEndFlux(n, wr[n - 1], wu[n - 1], wp[n - 1], wa[n - 1], wf[n - 1], ambP / (GAS_R * ambT), ambP);
    // Обновление ячеек: потоки × сечения граней + p·dA/ds в импульсе.
    for (let i = 0; i < n; i += 1) {
      const k = h / Vc[i];
      const A0 = Af[i];
      const A1 = Af[i + 1];
      rho[i] += k * (fM[i] * A0 - fM[i + 1] * A1);
      // p·dA/ds — давлением на полушаге (как и потоки), иначе в конусах раскачиваются волны.
      mom[i] += k * (fP[i] * A0 - fP[i + 1] * A1 + 0.5 * (Lp[i] + Rp[i]) * (A1 - A0));
      E[i] += k * (fE[i] * A0 - fE[i + 1] * A1);
      ra[i] += k * (fA[i] * A0 - fA[i + 1] * A1);
      rf[i] += k * (fF[i] * A0 - fF[i + 1] * A1);
      if (!(rho[i] > 1e-3)) rho[i] = 1e-3;
      if (ra[i] < 0) ra[i] = 0;
      if (rf[i] < 0) rf[i] = 0;
      if (ra[i] + rf[i] > rho[i]) { const sc = rho[i] / (ra[i] + rf[i]); ra[i] *= sc; rf[i] *= sc; }
    }
    // Цилиндр: что ушло в трубу через окно.
    const A0 = Af[0];
    const dm = fM[0] * A0 * h;
    const da0 = fA[0] * A0 * h;
    const df0 = fF[0] * A0 * h;
    const db0 = dm - da0 - df0;
    // Энтальпия — в термодинамике цилиндра: уходит газ цилиндра при его T, приходит газ трубы при T₁.
    let dH = 0;
    if (dm > 0) dH = dm * gasMixH(comp.a, comp.f, Math.max(0, 1 - comp.a - comp.f), cl.T);
    else if (dm < 0) {
      const ya = wa[0];
      const yf = wf[0];
      dH = dm * (gasMixH(ya, yf, Math.max(0, 1 - ya - yf), T1j) + 0.5 * wu[0] * wu[0]);
    }
    cA -= da0;
    cF -= df0;
    cB -= db0;
    if (cA < 0) cA = 0;
    if (cF < 0) cF = 0;
    if (cB < 0) cB = 0;
    cU -= dH;
    out.m += dm; out.a += da0; out.f += df0; out.H += dH;
    // Фланец (канал → резонатор).
    const Afl = Af[nD];
    fl.m += fM[nD] * Afl * h;
    fl.a += fA[nD] * Afl * h;
    fl.f += fF[nD] * Afl * h;
    // Срез стингера.
    const An = Af[n];
    const dmOut = fM[n] * An * h;
    outM += dmOut;
    outFuel += fF[n] * An * h;
    if (dmOut > 0) {
      // Для шлейфа выхлопа (exhaust-smoke.js): что и какой температуры вышло из среза.
      const sm = P.smoke;
      sm.m += dmOut;
      sm.a += fA[n] * An * h;
      sm.f += fF[n] * An * h;
      sm.mT += dmOut * (wp[n - 1] / (wr[n - 1] * GAS_R));
      sm.mU += dmOut * Math.max(0, fM[n] / Math.max(1e-6, wr[n - 1]));
    }
    outQ += (fM[n] * An * h) / Math.max(0.05, rho[n - 1]);
  }
  void ca; void cf;
  out.b = out.m - out.a - out.f;
  fl.b = fl.m - fl.a - fl.f;
  P.outletMdot = outM / dt;
  P.outletQ = outQ / dt;
  P.fuelOut += outFuel;
  const uSum = P.uSum;
  for (let i = 0; i < n; i += 1) uSum[i] += (mom[i] / rho[i]) * dt;
  P.uSumT += dt;
  // Коэффициенты (Сазерленд, Диттус — Боэлтер, слой Стокса: pow/sqrt) — раз в 0.2 мс, а сами
  // тепло и трение — на каждом шаге: приложенные «пачкой» они давали серию толчков давления
  // (писк ≈4 кГц в звуке выпуска).
  P.heatAcc += dt;
  if (P.heatAcc >= EXHAUST_PIPE_HEAT_DT || !P.wHA) {
    updateExhaustPipeWallCoeffs();
    P.heatAcc = 0;
  }
  applyExhaustPipeWallExchange(dt, wallT, portWallT);
  applyExhaustAfterburn(dt);
  return out;
}

// Догорание в трубе: пары бензина, выброшенные при продувке, окисляются в горячем выхлопе.
// Эффективное время реакции τ = τ₀·exp(Tₐ/T): ≈0.5 с при 1000 К, ≈40 мс при 1300 К, ≈10 мс
// при 1500 К. Оно включает и смешение: в 1D-ячейке газ считается перемешанным, а на деле
// выброшенный при продувке заряд идёт «языками» и почти не смешивается с горячим выхлопом.
// Поэтому догорает лишь небольшая доля (обычно 10–20%) бензина у окна во время свободного
// выхлопа, большая часть уходит в атмосферу несгоревшей — отсюда огромные выбросы CH у
// карбюраторных 2Т. Кислорода нужно, как в цилиндре: 14.7 кг воздуха на кг бензина.
const EXHAUST_AFTERBURN_TAU0 = 4e-6;
const EXHAUST_AFTERBURN_TA = 11700;
const EXHAUST_AFTERBURN_TMIN = 750;

function applyExhaustAfterburn(dt) {
  const P = exhaustPipe;
  const n = P.n;
  const gm = GAS_GAMMA - 1;
  const { rho, mom, E, ra, rf, Vc } = P;
  let q = 0;
  for (let i = 0; i < n; i += 1) {
    const f = rf[i];
    if (!(f > 1e-7)) continue;
    const r = rho[i];
    const u = mom[i] / r;
    const p = gm * (E[i] - 0.5 * r * u * u);
    const T = p / (r * GAS_R);
    if (T < EXHAUST_AFTERBURN_TMIN) continue;
    const k = dt / (EXHAUST_AFTERBURN_TAU0 * Math.exp(EXHAUST_AFTERBURN_TA / T));
    let dmf = f * (k > 30 ? 1 : 1 - Math.exp(-k));
    const byO2 = ra[i] / REG.AFR_STOICH;
    if (dmf > byO2) dmf = byO2;
    if (!(dmf > 0)) continue;
    rf[i] = f - dmf;
    ra[i] -= dmf * REG.AFR_STOICH;
    const dq = FUEL_LHV * dmf;
    E[i] += dq;
    q += dq * Vc[i];
  }
  P.afterburnJ += q;
}

/**
 * Коэффициенты обмена со стенкой по текущему состоянию (на единицу объёма ячейки):
 *   wHA — теплоотдача h·πD·dx/V (Диттус — Боэлтер ×1.6, Сазерленд, Pr = 0.7), Вт/(м³·К);
 *   wKq — турбулентное трение ½·Cf·πD·dx/V (τ ∝ ρu|u|);
 *   wKl — вязкий + тепловой пограничный слой Стокса μ/δ·πD·dx/V (τ ∝ u): он гасит малые
 *         акустические колебания — без него труба на заглушенном моторе звенит секундами.
 */
function updateExhaustPipeWallCoeffs() {
  const P = exhaustPipe;
  const n = P.n;
  const gm = GAS_GAMMA - 1;
  const { rho, mom, E, Vc } = P;
  if (!P.wHA || P.wHA.length !== n) {
    P.wHA = new Float64Array(n);
    P.wKq = new Float64Array(n);
    P.wKl = new Float64Array(n);
  }
  for (let i = 0; i < n; i += 1) {
    const r = rho[i];
    const u = mom[i] / r;
    const p = gm * (E[i] - 0.5 * r * u * u);
    const T = Math.max(150, p / (r * GAS_R));
    const D = P.Dc[i];
    const perV = (Math.PI * D * P.dx) / Vc[i];
    const mu = (1.458e-6 * T * Math.sqrt(T)) / (T + 110.4);
    const Re = (r * Math.abs(u) * D) / mu;
    const kGas = (mu * GAS_CP) / 0.7;
    const Nu = Math.max(4.36, 0.023 * Math.pow(Math.max(1, Re), 0.8) * 0.866);
    P.wHA[i] = ((EXHAUST_PIPE_HEAT_BOOST * Nu * kGas) / D) * perV;
    P.wKq[i] = 0.5 * P.Cf[i] * perV;
    // δ = √(2ν/ω) на частоте первой моды трубы.
    const delta = Math.sqrt((2 * mu) / (r * EXHAUST_PIPE_ACOUSTIC_OMEGA));
    P.wKl[i] = ((EXHAUST_PIPE_STOKES_MULT * mu) / delta) * perV;
  }
}

/** Теплоотдача и трение о стенки за время dt. Канал выпуска отдаёт тепло цилиндру. */
function applyExhaustPipeWallExchange(dt, wallT, portWallT) {
  const P = exhaustPipe;
  const n = P.n;
  const nD = P.nDuct;
  const gm = GAS_GAMMA - 1;
  const { rho, mom, E, Vc, wHA, wKq, wKl } = P;
  let qPipe = 0;
  let qPort = 0;
  for (let i = 0; i < n; i += 1) {
    const r = rho[i];
    const u = mom[i] / r;
    const p = gm * (E[i] - 0.5 * r * u * u);
    const T = p / (r * GAS_R);
    const Tw = i < nD ? portWallT : wallT;
    let dq = wHA[i] * (T - Tw) * dt; // Дж/м³
    const cap = (0.3 * p) / gm;
    if (dq > cap) dq = cap; else if (dq < -cap) dq = -cap;
    E[i] -= dq;
    if (i < nD) qPort += dq * Vc[i]; else qPipe += dq * Vc[i];
    let dMom = (wKq[i] * r * u * Math.abs(u) + wKl[i] * u) * dt;
    if (Math.abs(dMom) > Math.abs(mom[i])) dMom = mom[i];
    // Работа трения переходит в тепло газа: полная энергия не меняется.
    mom[i] -= dMom;
  }
  P.heatToWall += qPipe;
  P.heatToPort += qPort;
}

/** Средняя за кадр скорость газа в ячейке, м/с (частицы), и сброс накопителя. */
function getExhaustPipeFrameVelocity(i) {
  const P = exhaustPipe;
  if (!(P.uSumT > 0)) return getExhaustPipeCell(i).u;
  return P.uSum[Math.max(0, Math.min(P.n - 1, i))] / P.uSumT;
}

function resetExhaustPipeFrameVelocity() {
  const P = exhaustPipe;
  if (!P.uSum) return;
  P.uSum.fill(0);
  P.uSumT = 0;
}

/** Средняя по времени температура газа в ячейках (≈0.2 с) — для нагрева стенок на рисунке. */
function updateExhaustPipeAverages(dt) {
  const P = exhaustPipe;
  if (!P.initialized) return;
  if (!P.Tavg || P.Tavg.length !== P.n) {
    P.Tavg = new Float64Array(P.n);
    for (let i = 0; i < P.n; i += 1) P.Tavg[i] = getExhaustPipeCell(i).T;
  }
  const k = Math.min(1, dt / 0.2);
  for (let i = 0; i < P.n; i += 1) P.Tavg[i] += (getExhaustPipeCell(i).T - P.Tavg[i]) * k;
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.exhaustPipe = exhaustPipe;

Object.defineProperty(REG, "exhaustPipe", { value: exhaustPipe, writable: false, configurable: true, enumerable: true });

export { EXHAUST_AFTERBURN_TA, EXHAUST_AFTERBURN_TAU0, EXHAUST_AFTERBURN_TMIN, EXHAUST_PIPE_ACOUSTIC_OMEGA, EXHAUST_PIPE_CFL, EXHAUST_PIPE_DEFAULT_PROFILE, EXHAUST_PIPE_DX, EXHAUST_PIPE_DX_SIMPLIFIED, EXHAUST_PIPE_FRICTION_CF, EXHAUST_PIPE_HEAT_BOOST, EXHAUST_PIPE_HEAT_DT, EXHAUST_PIPE_LIMITS, EXHAUST_PIPE_PROFILES, EXHAUST_PIPE_STOKES_MULT, EXHAUST_PIPE_STORAGE_KEY, PIPE_NO_FLOW, applyExhaustAfterburn, applyExhaustPipeGeometry, applyExhaustPipeWallExchange, cloneExhaustPipeProfile, exhaustPipe, getExhaustDuctShapeMm, getExhaustFlangeDiameterMm, getExhaustPipeCell, getExhaustPipeDiameterAbs, getExhaustPipeDiameterAt, getExhaustPipeFrameVelocity, getExhaustPipeLengthM, getExhaustPipeProfileKey, getExhaustPipeProfileSummary, getExhaustPipeTotals, initExhaustPipe, isExhaustPipeRemoved, loadExhaustPipeProfile, normalizeExhaustPipeProfile, pipeOpenEndFlux, pipePortJunction, pipeSlope, resetExhaustPipeFrameVelocity, saveExhaustPipeProfile, setExhaustPipeProfile, stepExhaustPipe, syncExhaustDuctVolume, syncExhaustPipeFlangeDiameter, updateExhaustPipeAverages, updateExhaustPipeWallCoeffs };
