import { REG } from "../registry.ts";
import { engineSound } from "../sound-sink.ts";
import { THERMAL_T_REF, updateThermalClearances } from "./thermal.js";
import { engine } from "./engine-state.ts";
import { PhysicsRng } from "../physics-rng.ts";
import { coreSim, coreStorage } from "../env.ts";
import { engineBuild } from "../parts/engine-build.ts";
import { normalizeWearSnapshot } from "../wear-snapshot.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.getWearClearanceExtraM = getWearClearanceExtraM;
REG.getWearRingGapExtraM = getWearRingGapExtraM;
REG.getWearRingLeakExtraM2 = getWearRingLeakExtraM2;
REG.getWearBearingFmepPa = getWearBearingFmepPa;

/**
 * Износ и разрушение деталей двигателя.
 *
 * Каждая деталь копит два вида повреждений:
 *   wear   — постепенный износ от наработки (моточасы при опорных 9000 об/мин и нормальной
 *            смазке; скорость растёт с оборотами, нагрузкой, температурой и нехваткой масла).
 *            Идёт с ускорением «Ускорение износа» (по умолчанию ×1 — реальное время);
 *   damage — острые повреждения от неправильной эксплуатации (детонация, перекрут, перегрев,
 *            обратные вспышки, богатая смесь на холодной свече). Всегда в реальном времени.
 * При 100% деталь ломается; после ~85% износа поломка возможна раньше (растущий риск).
 * Поломка может потянуть за собой соседние детали (обломок кольца рвёт зеркало, отломанный
 * лепесток засасывает в цилиндр, разбитая верхняя головка роняет поршень на коленвал).
 *
 * Влияние на физику — через небольшие функции, которые зовут thermal.js, gas-model.js и
 * drivetrain.js: зазоры, прорыв газов, подсос воздуха через сальники, утечка через прокладку
 * головки и лепестки, энергия искры, трение подшипников, запас момента сцепления, стук.
 *
 * Задиры (engineThermal.scuff, считаются в thermal.js) делятся между поршнем и цилиндром:
 * заменили только поршень — задранное зеркало всё равно пропускает газы.
 *
 * Состояние хранится в localStorage (twostroke.engine-wear.v1): двигатель не «чинится»
 * перезагрузкой страницы — только вкладкой «Ремонт».
 */

const WEAR_STORAGE_KEY = "twostroke.engine-wear.v1";
const WEAR_REF_RPM = 9000;

/** Детали: порядок — как во вкладке «Ремонт». life — ресурс при опорных условиях, ч. */
const WEAR_PARTS = [
  { id: "piston", name: "Поршень", icon: "⬛", life: 30, group: "Цилиндро-поршневая группа",
    info: "Литой силуминовый поршень. Изнашивается юбка (растёт зазор — стук перекладки, прорыв газов), от перегрева — задиры, от детонации — трещины и выгорание днища. Раскалывается при сильном износе юбки или детонации." },
  { id: "ring", name: "Поршневое кольцо", icon: "◯", life: 12, group: "Цилиндро-поршневая группа",
    info: "Чугунное компрессионное кольцо. Самая быстроизнашиваемая деталь 2Т: растёт зазор в замке, падает компрессия. Ломается от износа, сомкнувшегося замка и «флаттера» на перекруте; обломки рвут зеркало цилиндра." },
  { id: "cylinder", name: "Цилиндр (никасил)", icon: "▥", life: 250, group: "Цилиндро-поршневая группа",
    info: "Алюминиевый цилиндр с никасиловым покрытием. Износ покрытия медленный, но задиры и обломки его быстро губят. При износе до алюминия покрытие отслаивается — нужна перегильзовка/перенанесение." },
  { id: "gasket", name: "Прокладка головки", icon: "▭", life: 800, group: "Цилиндро-поршневая группа",
    info: "Медно-алюминиевая прокладка между головкой и цилиндром. Прогорает от детонации, слишком высокого давления сгорания и перегрева головки: газ свистит наружу, компрессия падает, из стыка бьёт пламя." },
  { id: "plug", name: "Свеча зажигания", icon: "⚡", life: 30, group: "Зажигание",
    info: "Электроды обгорают (растёт зазор — искра слабее), на холодной свече с богатой смесью и маслом нарастает нагар (утечка тока, пропуски, в итоге — «залило»). На полном газу свеча прогревается выше ~450 °C и самоочищается." },
  { id: "smallEnd", name: "Верхняя головка шатуна", icon: "⊙", life: 45, group: "Кривошипно-шатунный механизм",
    info: "Игольчатый подшипник поршневого пальца. Нагрузка — инерция поршня (∝ n²), смазка — только масло в смеси, рядом горячее днище. Изношенный стучит в ВМТ; разрушенный — иглы и сепаратор вылетают, поршень бьёт в головку." },
  { id: "bigEnd", name: "Нижняя головка шатуна", icon: "◎", life: 70, group: "Кривошипно-шатунный механизм",
    info: "Игольчатый подшипник шатунной шейки. Износ даёт люфт, глухой стук и трение; разрушение подшипника — обрыв шатуна." },
  { id: "rod", name: "Шатун", icon: "┃", life: 0, group: "Кривошипно-шатунный механизм",
    info: "Стальной двутавровый шатун. Ниже предела выносливости (~13 500 об/мин) усталость не копится; на перекруте — по закону Басквина, плюс удары разбитой нижней головки. При 100% — обрыв." },
  { id: "main", name: "Коренные подшипники", icon: "◉", life: 120, group: "Кривошипно-шатунный механизм",
    info: "Шариковые подшипники коленвала. Изнашиваются от наработки, перегрева картера и вибрации разбитой нижней головки. Люфт коленвала добивает сальники; разрушенный подшипник заклинивает вал." },
  { id: "seals", name: "Сальники коленвала", icon: "◍", life: 90, group: "Картер и впуск",
    info: "Резиновые сальники по обе стороны коленвала. Дубеют от нагрева, изнашиваются от люфта. Изношенный подсасывает воздух в картер: смесь беднеет, холостой «висит», мотор перегревается. Пробитый — сильный подсос и масляный туман." },
  { id: "reed", name: "Лепестки клапана", icon: "⋎", life: 60, group: "Картер и впуск",
    info: "Стеклотекстолитовые лепестки. Усталость от числа циклов, сильнее — на перекруте (лепестки «плавают»), обратные вспышки бьют по ним. Скол — смесь выбрасывает обратно в карбюратор; отломанный кусок засасывает в цилиндр." },
  { id: "clutch", name: "Сцепление", icon: "◫", life: 0, group: "Трансмиссия",
    info: "Пакет фрикционных дисков. Изнашивается при пробуксовке (энергия трения), перегретые выше ~160 °C накладки глазуруются и горят. Изношенное сцепление буксует под нагрузкой. Только в полной модели." }
];

const WEAR_PART_BY_ID = Object.fromEntries(WEAR_PARTS.map((p) => [p.id, p]));
const WEAR_PART_IDS = WEAR_PARTS.map((p) => p.id);

function makeWearPartState() {
  return { wear: 0, damage: 0, scuff: 0, broken: false, lock: false, cause: "" };
}

const engineWear = {
  hours: 0,              // наработка с учётом ускорения износа, ч
  accel: 1,
  parts: Object.fromEntries(WEAR_PARTS.map((p) => [p.id, makeWearPartState()])),
  plugT: THERMAL_T_REF,  // температура теплового конуса свечи, К
  lastScuff: 0,
  last: null,            // счётчики газовой модели на прошлом кадре
  framePeakP: 0,         // пик давления в цилиндре за кадр (пишет gas-model)
  gasketJet: 0,          // кг газа через прокладку (копит gas-model, забирают эффекты)
  sealFlow: 0,           // кг воздуха/смеси через сальники
  knockHold: 0,          // сколько секунд подряд сильная детонация
  events: [],            // поломки для эффектов (wear-effects.js) — забираются отрисовкой
  log: [],               // журнал поломок для вкладки «Ремонт»
  pending: [],           // отложенные последствия (обломок долетел до цилиндра)
  saveTimer: 0,
  dirty: false
};

function wearClamp(v) {
  return Math.max(0, Math.min(1, v));
}

/** Насколько плоха деталь, 0..1 (для полоски состояния). */
function getWearPartBadness(id) {
  const s = engineWear.parts[id];
  if (!s) return 0;
  if (s.broken) return 1;
  const th = REG.engineThermal;
  switch (id) {
    case "piston": return wearClamp(Math.max(s.wear, s.damage, s.scuff, th.holed));
    case "cylinder": return wearClamp(Math.max(s.wear, s.scuff, s.damage));
    case "rod": return wearClamp(th.rodWear);
    default: return wearClamp(Math.max(s.wear, s.damage));
  }
}

function getWearPartHealth(id) {
  return 1 - getWearPartBadness(id);
}

/**
 * Куда сохраняется износ. По умолчанию — в хранилище ядра (ключ WEAR_STORAGE_KEY): так работают
 * Node, Worker и эталоны. Приложение (Э1.7) подменяет приёмник: износ уходит в экземпляры деталей
 * профиля игрока, старый ключ больше не пишется (и не удаляется).
 */
let wearSink = null;

/** Приёмник снимка износа (null — снова хранилище ядра). */
function setWearSink(fn) {
  wearSink = typeof fn === "function" ? fn : null;
}

/** Снимок для сохранения — формат WearSnapshot (engine-core/api.ts), версия 1. */
function makeWearSaveData() {
  return {
    v: 1,
    hours: engineWear.hours,
    parts: engineWear.parts,
    holed: REG.engineThermal.holed,
    rodWear: REG.engineThermal.rodWear,
    log: engineWear.log.slice(-20)
  };
}

/** Сохранение состояния (раз в несколько секунд и при закрытии страницы). */
function saveEngineWear() {
  try {
    const data = makeWearSaveData();
    if (wearSink) wearSink(JSON.parse(JSON.stringify(data)));
    else coreStorage.setItem(WEAR_STORAGE_KEY, JSON.stringify(data));
    engineWear.dirty = false;
  } catch (err) {
    // без хранилища износ живёт до перезагрузки; сбой приёмника (профиля) — не молча
    if (wearSink) console.error("Износ не сохранён в профиль", err);
  }
}

function loadEngineWear() {
  let data = null;
  try {
    data = JSON.parse(coreStorage.getItem(WEAR_STORAGE_KEY) || "null");
  } catch {
    data = null;
  }
  applyWearSnapshot(data);
}

/**
 * Износ из снимка (формат сохранения, версия 1) — как при загрузке страницы. Узлы, которых в
 * снимке нет, не меняются; задиры и обрыв шатуна согласуются с тепловой моделью.
 */
function applyWearSnapshot(data) {
  const d = normalizeWearSnapshot(data, WEAR_PART_IDS);
  if (!d) return;
  engineWear.hours = d.hours;
  for (const [id, src] of Object.entries(d.parts)) Object.assign(engineWear.parts[id], src);
  REG.engineThermal.holed = d.holed;
  REG.engineThermal.rodWear = d.rodWear;
  if (d.log) engineWear.log = d.log;
  syncWearToThermal();
}

/** Задиры и обрыв шатуна живут в engineThermal — согласуем их с деталями. */
function syncWearToThermal() {
  const P = engineWear.parts;
  const th = REG.engineThermal;
  th.scuff = wearClamp(0.55 * P.piston.scuff + 0.45 * P.cylinder.scuff);
  engineWear.lastScuff = th.scuff;
  th.rodBroken = P.rod.broken || th.rodWear >= 1;
}

function readWearAccel() {
  const v = coreSim().wearAccel;
  // Ползунок 0…30 → ×1…×1000 (логарифмически).
  return Number.isFinite(v) ? Math.pow(10, Math.max(0, Math.min(30, v)) / 10) : 1;
}

/** Двигатель механически заклинен поломкой (до ремонта). */
function isEngineWearLocked() {
  for (const p of WEAR_PARTS) {
    const s = engineWear.parts[p.id];
    if (s.broken && s.lock) return true;
  }
  return false;
}

function getWearLockCause() {
  for (const p of WEAR_PARTS) {
    const s = engineWear.parts[p.id];
    if (s.broken && s.lock) return s.cause || p.name;
  }
  return "";
}

/** Надпись на сцене для заклинившего поломкой мотора. */
function getWearLockLabel() {
  const P = engineWear.parts;
  if (P.smallEnd.broken && P.smallEnd.lock) return "РАЗРУШЕНА ВЕРХНЯЯ ГОЛОВКА";
  if (P.piston.broken && P.piston.lock) return "ПОРШЕНЬ РАЗБИТ";
  if (P.main.broken && P.main.lock) return "КОРЕННОЙ ПОДШИПНИК";
  if (P.bigEnd.broken && P.bigEnd.lock) return "ПОДШИПНИК ШАТУНА";
  if (P.piston.broken) return "ПРОГАР ПОРШНЯ";
  return "";
}

/** Короткие заметки о деталях для строки «Двигатель» в HUD. */
function describeWearNotes() {
  const P = engineWear.parts;
  const notes = [];
  const broken = WEAR_PARTS.filter((p) => P[p.id].broken && p.id !== "rod").map((p) => p.name.toLowerCase());
  if (broken.length) notes.push(`сломано: ${broken.join(", ")} — нужен ремонт`);
  const rpm = Math.max(0, engine.rpm);
  if (rpm > 300) {
    if (!P.smallEnd.broken && P.smallEnd.wear > 0.5) notes.push("стук верхней головки");
    if (!P.bigEnd.broken && P.bigEnd.wear > 0.5) notes.push("стук нижней головки");
    if (!P.main.broken && P.main.wear > 0.55) notes.push("гул коренных подшипников");
    if (!P.piston.broken && P.piston.wear > 0.6) notes.push("стук поршня");
    if (!P.ring.broken && P.ring.wear > 0.7) notes.push("кольцо изношено — падает компрессия");
    if (!P.seals.broken && Math.max(P.seals.wear, P.seals.damage) > 0.6) notes.push("подсос через сальники");
    if (!P.plug.broken && P.plug.damage > 0.5) notes.push("свеча в нагаре");
    if (!P.gasket.broken && Math.max(P.gasket.wear, P.gasket.damage) > 0.6) notes.push("прокладка головки пропускает");
  }
  return notes;
}

// ───────────────────────────── влияние на физику ─────────────────────────────

/** Добавка к холодному зазору поршень–цилиндр от износа юбки и зеркала, м. */
function getWearClearanceExtraM() {
  const P = engineWear.parts;
  return P.piston.wear * 0.1e-3 + P.cylinder.wear * 0.05e-3;
}

/** Добавка к холодному зазору в замке кольца, м: радиальный износ кольца ×2π + износ зеркала. */
function getWearRingGapExtraM() {
  const P = engineWear.parts;
  return P.ring.wear * 0.8e-3 + P.cylinder.wear * Math.PI * 0.05e-3;
}

/** Доп. прорыв газов мимо кольца, м². */
function getWearRingLeakExtraM2() {
  const P = engineWear.parts;
  let a = 1.5e-6 * P.ring.wear * P.ring.wear; // ослабла упругость — кольцо хуже прилегает
  if (P.ring.broken) a += 8e-6;
  if (P.cylinder.broken) a += 6e-6;
  if (P.piston.broken && !P.piston.lock) a += 4e-6;
  return a;
}

/** Утечка из цилиндра наружу через прокладку головки, м². */
function getWearGasketLeakM2() {
  const s = engineWear.parts.gasket;
  if (s.broken) return 10e-6;
  const w = Math.max(s.wear, s.damage);
  return w > 0.5 ? 1.2e-6 * Math.pow((w - 0.5) / 0.5, 2) : 0;
}

/** Подсос воздуха в картер через сальники (и люфт коренных), м². */
function getWearSealLeakM2() {
  const P = engineWear.parts;
  const w = Math.max(P.seals.wear, P.seals.damage);
  let a = 5e-6 * w * w * w + 1.5e-6 * P.main.wear * P.main.wear;
  if (P.seals.broken) a += 22e-6;
  return a;
}

/** Обратный пропуск через лепестки (сколы, щели), м². */
function getWearReedLeakM2() {
  const s = engineWear.parts.reed;
  if (s.broken) return 45e-6;
  const w = Math.max(s.wear, s.damage);
  return 4e-6 * w * w * w;
}

/** Доля энергии искры, доходящая до смеси (нагар шунтирует, обгоревший зазор). */
function getWearPlugFactor() {
  const s = engineWear.parts.plug;
  if (s.broken) return 0;
  const foul = s.damage;
  return Math.max(0, (1 - 0.95 * Math.pow(foul, 3)) * (1 - 0.7 * s.wear * s.wear));
}

/** Доп. давление трения от изношенных подшипников, Па. */
function getWearBearingFmepPa() {
  const P = engineWear.parts;
  const b = P.bigEnd.wear;
  const m = P.main.wear;
  const sm = P.smallEnd.wear;
  return 0.6e5 * (b * b + 0.6 * m * m + 0.3 * sm * sm);
}

/** Множитель запаса момента сцепления. */
function getWearClutchFactor() {
  const s = engineWear.parts.clutch;
  return s.broken ? 0.3 : 1 - 0.45 * s.wear * s.wear;
}

/** Амплитуда механического стука (подшипники) в ВМТ/НМТ для звука. */
function getWearKnockAmp(atTdc, rpm) {
  const P = engineWear.parts;
  const n = Math.min(1.6, Math.max(0, rpm) / WEAR_REF_RPM);
  const sm = P.smallEnd.wear;
  const big = P.bigEnd.wear;
  const m = P.main.wear;
  const a = atTdc ? 2.2 * sm * sm + 1.8 * big * big : 1.6 * big * big + 1.2 * m * m;
  return a * (0.3 + n);
}

// ───────────────────────────── поломки ─────────────────────────────

const WEAR_FAILURE_TEXT = {
  piston: "ПОРШЕНЬ РАСКОЛОЛСЯ",
  pistonHoled: "ПРОГАР ДНИЩА ПОРШНЯ",
  ring: "ЛОПНУЛО КОЛЬЦО",
  cylinder: "ОТСЛОИЛСЯ НИКАСИЛ",
  gasket: "ПРОБИЛО ПРОКЛАДКУ ГОЛОВКИ",
  plug: "СВЕЧА ОТКАЗАЛА",
  smallEnd: "РАЗРУШИЛАСЬ ВЕРХНЯЯ ГОЛОВКА",
  bigEnd: "РАЗРУШИЛСЯ ПОДШИПНИК НИЖНЕЙ ГОЛОВКИ",
  rod: "ОБРЫВ ШАТУНА",
  main: "РАЗВАЛИЛСЯ КОРЕННОЙ ПОДШИПНИК",
  seals: "ВЫБИЛО САЛЬНИК",
  reed: "ОТЛОМИЛСЯ ЛЕПЕСТОК",
  clutch: "СГОРЕЛО СЦЕПЛЕНИЕ"
};

/**
 * Запись в журнал поломок. Время — модельное (at, мс модельного времени от загрузки ядра, как у
 * отложенных событий; между загрузками — наработка h): журнал лежит в профиле, а профиль
 * пересчитывает сервер — настоящих часов в нём быть не должно.
 */
function pushWearLog(text) {
  engineWear.log.push({ text, h: engineWear.hours, at: engineWear.simMs || 0 });
  if (engineWear.log.length > 20) engineWear.log.shift();
}

/**
 * Поломка детали. kind — вид эффекта (по умолчанию id детали), cause — причина для вкладки.
 * lock — коленвал заклинило. Последствия для соседних деталей — здесь же.
 */
function breakWearPart(id, cause, opts = {}) {
  const s = engineWear.parts[id];
  if (!s || s.broken) return;
  s.broken = true;
  s.lock = Boolean(opts.lock);
  s.cause = cause || "";
  if (s.wear < 1 && opts.fullWear) s.wear = 1;
  const kind = opts.kind || id;
  const title = WEAR_FAILURE_TEXT[kind] || WEAR_FAILURE_TEXT[id] || "ПОЛОМКА";
  const rpm = Math.max(0, (REG.gasModel.omega * 60) / (2 * Math.PI));
  engineWear.events.push({ kind, part: id, title, cause: s.cause, rpm, t: engineWear.simMs || 0 }); // t — модельные мс, как у shardHit
  pushWearLog(`${title}${s.cause ? ` — ${s.cause}` : ""}`);
  engineWear.dirty = true;
  const P = engineWear.parts;
  const hit = (pid, field, amount) => {
    const t = P[pid];
    if (t && !t.broken) t[field] = wearClamp(t[field] + amount);
  };
  // Удар — в звук: мощный металлический хлопок.
  if (typeof engineSound !== "undefined" && engineSound.active) engineSound.impulse(1, opts.lock ? 40 : 14);
  switch (kind) {
    case "piston":
      hit("cylinder", "scuff", 0.7);
      hit("cylinder", "damage", 0.6);
      breakWearPartSilently("ring", "разбито вместе с поршнем");
      hit("smallEnd", "wear", 0.3);
      hit("gasket", "damage", 0.3);
      break;
    case "ring":
      hit("piston", "scuff", 0.15);
      hit("cylinder", "scuff", 0.2);
      break;
    case "smallEnd":
      // Иглы и сепаратор вылетели: поршень болтается на пальце, бьёт в головку и в стенки.
      breakWearPartSilently("piston", "разбит иглами верхней головки", true);
      breakWearPartSilently("ring", "разбито вместе с поршнем");
      hit("cylinder", "scuff", 0.6);
      hit("cylinder", "damage", 0.5);
      hit("gasket", "damage", 0.4);
      REG.engineThermal.rodWear = wearClamp(REG.engineThermal.rodWear + 0.4);
      break;
    case "bigEnd":
      // Подшипник рассыпался — шатун рвёт у нижней головки.
      breakWearPartSilently("rod", "оборван разрушенным подшипником нижней головки", true);
      hit("main", "wear", 0.35);
      hit("cylinder", "scuff", 0.25);
      hit("piston", "damage", 0.4);
      REG.engineThermal.rodBreakOmega = REG.gasModel.omega;
      break;
    case "rod":
      hit("piston", "damage", 0.5);
      hit("cylinder", "scuff", 0.3);
      hit("cylinder", "damage", 0.4);
      hit("main", "wear", 0.3);
      hit("bigEnd", "wear", 0.5);
      REG.engineThermal.rodBreakOmega = REG.gasModel.omega;
      break;
    case "main":
      hit("seals", "damage", 1);
      breakWearPartSilently("seals", "выбит люфтом коленвала");
      hit("bigEnd", "wear", 0.2);
      break;
    case "reed":
      // Отломанный кусок лепестка летит через картер и перепуск в цилиндр.
      engineWear.pending.push({ at: (engineWear.simMs || 0) + 180, kind: "reedShard" });
      break;
    case "plug":
      if (opts.shard) hit("piston", "damage", 0.25);
      break;
    default:
      break;
  }
  if (P.rod.broken) REG.engineThermal.rodBroken = true;
  syncWearToThermal();
  saveEngineWear();
}

/** Поломка как следствие другой (без отдельного баннера). */
function breakWearPartSilently(id, cause, lock = false) {
  const s = engineWear.parts[id];
  if (!s || s.broken) return;
  s.broken = true;
  s.lock = lock;
  s.cause = cause;
}

function processWearPending(now) {
  const P = engineWear.parts;
  for (let i = engineWear.pending.length - 1; i >= 0; i -= 1) {
    const e = engineWear.pending[i];
    if (now < e.at) continue;
    engineWear.pending.splice(i, 1);
    if (e.kind === "reedShard") {
      // Кусок стеклотекстолита между поршнем и головкой: чаще всего ломает кольцо и рвёт зеркало.
      const r = PhysicsRng.random();
      const rpm = Math.max(0, (REG.gasModel.omega * 60) / (2 * Math.PI));
      const k = 0.4 + Math.min(1, rpm / WEAR_REF_RPM);
      P.piston.damage = wearClamp(P.piston.damage + 0.25 * k);
      P.piston.scuff = wearClamp(P.piston.scuff + 0.2 * k);
      P.cylinder.scuff = wearClamp(P.cylinder.scuff + 0.3 * k);
      if (r < 0.45 * k) breakWearPart("ring", "сломано обломком лепестка");
      engineWear.events.push({ kind: "shardHit", part: "cylinder", title: "", t: now, rpm });
      syncWearToThermal();
    }
  }
}

// ───────────────────────────── шаг износа ─────────────────────────────

/** Растущий риск поломки после 85% износа: вероятность за шаг. */
function wearHazard(w, dtScaled, perHour) {
  if (w < 0.85) return false;
  const x = (w - 0.85) / 0.15;
  return PhysicsRng.random() < perHour * x * x * (dtScaled / 3600);
}

/**
 * Шаг износа за кадр (из updateEngineCycle после тепловой модели).
 * dt — модельное время кадра, с.
 */
function stepEngineWear(dt) {
  if (!(dt > 0)) return;
  const th = REG.engineThermal;
  const W = engineWear;
  const P = W.parts;
  const T = th.T;
  W.accel = readWearAccel();
  // Отложенные события — по модельному времени, не по часам: замедление и прогон без браузера
  // (сервер) дают тот же момент события относительно цикла двигателя.
  W.simMs = (W.simMs || 0) + dt * 1000;
  processWearPending(W.simMs);

  // Задиры, начисленные thermal.js за кадр, — поровну поршню и цилиндру.
  const ds = th.scuff - W.lastScuff;
  if (ds > 0) {
    P.piston.scuff = wearClamp(P.piston.scuff + ds);
    P.cylinder.scuff = wearClamp(P.cylinder.scuff + 0.8 * ds);
  }
  // Прогар днища тоже ведёт thermal.js; сквозной — поломка поршня (компрессии нет).
  if (th.holed >= 1 && !P.piston.broken) breakWearPart("piston", "днище прогорело насквозь (перегрев)", { kind: "pistonHoled" });

  // Счётчики газовой модели: обратные вспышки, пропуски.
  const cs = REG.gasModel.combustionStats || {};
  const cb = REG.gasModel.crankBurn || {};
  const cnt = { backfires: cb.events || 0, cycles: cs.cycles || 0, misfires: cs.misfires || 0 };
  const prev = W.last || cnt;
  const dBackfire = Math.max(0, cnt.backfires - prev.backfires);
  const dCycles = Math.max(0, cnt.cycles - prev.cycles);
  const dMis = Math.max(0, cnt.misfires - prev.misfires);
  W.last = cnt;

  const omega = Math.max(0, REG.gasModel.omega);
  const rpm = (omega * 60) / (2 * Math.PI);
  const running = rpm > 30;
  const n = rpm / WEAR_REF_RPM;
  const tScaled = dt * W.accel;       // постепенный износ
  const hScaled = tScaled / 3600;
  const oil = Math.max(0, Math.min(1.6, th.oilSupply));
  const starve = Math.max(0, 1 - oil);
  const lube = 1 + 4 * starve * starve + 2 * th.filmWeak;
  const load = Math.max(0, Math.min(1.5, (REG.gasModel.lastImep || 0) / 9e5));
  const knock = th.knockLevel || 0;
  const crankHot = Math.min(20, Math.exp(Math.max(0, T.crank - 360) / 35));
  const crownHot = Math.min(20, Math.exp(Math.max(0, T.crown - 560) / 40));
  const inc = (id, field, v) => {
    const s = P[id];
    if (!s.broken && v > 0) s[field] = wearClamp(s[field] + v);
  };

  // Свеча: температура теплового конуса (следует за головкой, днищем и нагрузкой). Калильное
  // число свечи из каталога сдвигает её: горячая свеча (меньше число) — длинный конус, хуже отвод.
  const plugTarget = T.head + 0.5 * (T.crown - T.head) + 40 + (running ? 230 * Math.min(1.2, load) * Math.min(1, n * 1.5 + 0.2) : 0) + engineBuild.plugTipOffsetK;
  W.plugT += (plugTarget - W.plugT) * (1 - Math.exp(-(dt * th.accel) / 6));

  if (running) {
    W.hours += hScaled;
    const ringBroken = P.ring.broken ? 1 : 0;
    // Поршень: юбка трётся о зеркало.
    inc("piston", "wear", hScaled / 30 * n * (0.5 + 0.5 * load) * lube * (1 + 3 * th.scuffLevel) * (1 + 1.5 * P.cylinder.wear));
    // Кольцо.
    inc("ring", "wear", hScaled / 12 * Math.pow(n, 1.2) * (0.4 + 0.6 * load) * lube * (1 + 4 * th.scuffLevel) * (1 + 2 * P.cylinder.scuff));
    // Никасил: очень медленно, если не рвут кольцо и задиры.
    inc("cylinder", "wear", hScaled / 250 * n * lube * (1 + 3 * P.ring.wear * P.ring.wear));
    // Верхняя головка: инерция поршня ∝ n², горячее днище рядом.
    inc("smallEnd", "wear", hScaled / 45 * n * n * n * lube * crownHot * (1 + 2 * knock));
    // Нижняя головка.
    inc("bigEnd", "wear", hScaled / 70 * Math.pow(n, 2.5) * lube * crankHot * (1 + 0.5 * P.main.wear));
    // Коренные.
    inc("main", "wear", hScaled / 120 * n * Math.sqrt(lube) * crankHot * (1 + 1.5 * P.bigEnd.wear * P.bigEnd.wear));
    // Сальники: дубеют от тепла картера, разбиваются люфтом.
    inc("seals", "wear", hScaled / 90 * n * Math.pow(crankHot, 1.5) * (1 + 3 * P.main.wear));
    // Лепестки: число циклов, на перекруте «плавают» и бьются об ограничители.
    const flutter = 1 + 3 * Math.max(0, rpm - 12500) / 1500;
    inc("reed", "wear", hScaled / 60 * Math.pow(n, 1.5) * flutter);
    // Свеча: эрозия электродов от искр, сильнее при детонации и перегреве.
    inc("plug", "wear", hScaled / 30 * n * (1 + 3 * knock) * (1 + 2 * Math.max(0, W.plugT - 950) / 100));
    // Прокладка: старение.
    inc("gasket", "wear", hScaled / 800);
    // Шатун: удары разбитой нижней головки.
    if (!P.rod.broken) th.rodWear = wearClamp(th.rodWear + hScaled / 600 * P.bigEnd.wear * P.bigEnd.wear * n * n);

    // ── острые повреждения (реальное время) ──
    // Детонация: выкрашивает кромку днища, бьёт по верхней головке и прокладке.
    if (knock > 0.05) {
      inc("piston", "damage", dt * knock * knock * knock * 0.02);
      inc("smallEnd", "wear", dt * knock * knock * 0.004);
      inc("gasket", "damage", dt * knock * knock * 0.01);
      inc("plug", "wear", dt * knock * knock * 0.002);
    }
    // Изношенная юбка разбивается перекладкой — трещины.
    if (P.piston.wear > 0.75) inc("piston", "damage", hScaled * 30 * (P.piston.wear - 0.75) * n * n);
    // Сомкнутый замок распирает кольцо; на перекруте кольцо «флаттерит».
    if (th.ringGapM < 0.005e-3) inc("ring", "damage", dt * 0.05 * Math.max(0.2, n));
    if (rpm > 14500) inc("ring", "damage", dt * 0.01 * Math.pow((rpm - 14500) / 1000 + 1, 3));
    // Перекрут: нижняя головка и подшипники.
    if (th.rodLoad > 1) {
      inc("bigEnd", "wear", dt * 0.004 * (Math.pow(th.rodLoad, 6) - 1));
      inc("main", "wear", dt * 0.002 * (Math.pow(th.rodLoad, 4) - 1));
      inc("smallEnd", "wear", dt * 0.003 * (Math.pow(th.rodLoad, 6) - 1));
    }
    // Слишком высокое давление сгорания и перегретая головка — прокладка.
    if (W.framePeakP > 85e5) inc("gasket", "damage", dt * 0.02 * (W.framePeakP - 85e5) / 1e6);
    if (T.head > 530) inc("gasket", "damage", dt * 0.003 * (T.head - 530) / 30);
    // Обломки лопнувшего кольца рвут зеркало и юбку.
    if (ringBroken) {
      P.cylinder.scuff = wearClamp(P.cylinder.scuff + dt * 0.012 * Math.max(0.2, n));
      P.piston.scuff = wearClamp(P.piston.scuff + dt * 0.01 * Math.max(0.2, n));
    }
    // Обратная вспышка в картер — удар по лепесткам.
    if (dBackfire > 0) inc("reed", "damage", 0.012 * dBackfire);
    // Сильная детонация подряд — трескается изолятор свечи.
    W.knockHold = knock > 0.6 ? W.knockHold + dt : Math.max(0, W.knockHold - dt);
    if (W.knockHold > 2.5 && !P.plug.broken && PhysicsRng.random() < dt * 0.5) {
      breakWearPart("plug", "треснул изолятор от детонации", { shard: true });
    }
  }
  // Сцепление: энергия пробуксовки (только полная модель).
  if (typeof REG.drivetrain !== "undefined" && REG.isFullDrivetrainActive()) {
    const slipJ = Math.max(0, REG.drivetrain.slipPower || 0) * dt;
    const hot = 1 + Math.max(0, (REG.drivetrain.clutchT || 293) - 430) / 40;
    inc("clutch", "wear", (slipJ / 45e6) * hot * W.accel);
    if (REG.drivetrain.clutchT > 620) inc("clutch", "damage", dt * 0.01 * (REG.drivetrain.clutchT - 620) / 50);
  }

  // Нагар свечи: холодная свеча + богатая смесь / масло / пропуски; горячая — самоочищается.
  {
    const s = P.plug;
    if (!s.broken) {
      const afr = REG.gasModel.lastTrappedAfr;
      const phi = Number.isFinite(afr) && afr > 0 ? REG.AFR_STOICH / afr : 1;
      const misRate = dCycles > 0 ? dMis / dCycles : 0;
      const wet = REG.gasModel.liquid ? REG.gasModel.liquid.atSpark || 0 : 0;
      const dirt = Math.max(0, phi - 1.1) * 3 + Math.max(0, oil - 1.1) * 2 + misRate * 1.5 + wet * 3;
      const tAcc = dt * th.accel;
      if (running && W.plugT < 640) s.damage = wearClamp(s.damage + (tAcc / 900) * dirt * (640 - W.plugT) / 150);
      if (W.plugT > 690) s.damage = wearClamp(s.damage - (tAcc / 25) * (W.plugT - 690) / 60);
    }
  }

  // ── поломки ──
  const killed = (id) => P[id].broken;
  const scaledDt = tScaled;
  const check = (id, val, cause, opts, hazardPerHour = 6) => {
    if (killed(id)) return;
    if (val >= 1 || (running && wearHazard(val, scaledDt, hazardPerHour))) breakWearPart(id, cause, opts);
  };
  check("ring", Math.max(P.ring.wear, P.ring.damage), P.ring.damage >= P.ring.wear ? (rpm > 14500 ? "флаттер кольца на перекруте" : "замок сомкнулся от перегрева") : "износ — кольцо истёрлось и лопнуло");
  check("piston", P.piston.damage, knock > 0.1 ? "трещины от детонации" : "юбка разбита перекладкой", { lock: true });
  check("smallEnd", P.smallEnd.wear, "игольчатый подшипник рассыпался", { lock: true }, 4);
  check("bigEnd", P.bigEnd.wear, th.rodLoad > 1 ? "перекрут — подшипник разбит" : "износ — подшипник рассыпался", { lock: true }, 4);
  check("main", P.main.wear, "сепаратор лопнул, шарики заклинили вал", { lock: true }, 3);
  check("seals", Math.max(P.seals.wear, P.seals.damage), "резина задубела и порвалась", {}, 2);
  check("reed", Math.max(P.reed.wear, P.reed.damage), dBackfire > 0 || P.reed.damage > P.reed.wear ? "разбит обратными вспышками" : "усталость стеклотекстолита", {}, 6);
  check("gasket", Math.max(P.gasket.wear, P.gasket.damage), knock > 0.1 ? "прогорела от детонации" : "прогорела от давления и перегрева", {}, 1);
  check("plug", Math.max(P.plug.wear, P.plug.damage), P.plug.damage > P.plug.wear ? "залило нагаром — ток уходит мимо зазора" : "электроды выгорели — зазор слишком большой", {}, 3);
  check("cylinder", P.cylinder.wear, "покрытие истёрлось до алюминия", {}, 1);
  check("clutch", Math.max(P.clutch.wear, P.clutch.damage), "фрикционы выгорели от пробуксовки", {}, 2);
  // Обрыв шатуна от перекрута считает thermal.js (усталость Басквина).
  if (th.rodBroken && !P.rod.broken) breakWearPart("rod", th.rodLoad > 1 ? "усталость металла на перекруте" : "усталость металла", { lock: true });
  else if (th.rodWear >= 1 && !P.rod.broken) breakWearPart("rod", "усталость металла", { lock: true });

  syncWearToThermal();
  W.framePeakP = 0;
  W.dirty = true;
  W.saveTimer += dt / Math.max(0.01, REG.getTimeScale());
  if (W.saveTimer > 3) {
    W.saveTimer = 0;
    saveEngineWear();
  }
}

// ───────────────────────────── ремонт ─────────────────────────────

function canRepairEngine() {
  return !(engine.rpm > 30);
}

/** Кто хочет знать о ремонте узлов (профиль игрока: ремонт — у экземпляров деталей). */
const wearRepairListeners = [];

function onWearRepaired(fn) {
  wearRepairListeners.push(fn);
}

function notifyWearRepaired(ids) {
  for (const fn of wearRepairListeners) fn(ids.slice());
}

/**
 * Узел id получает состояние state (деталь поставлена на мотор): то же, что замена, но износ —
 * из экземпляра детали, а не новый. extra: holed — прогар днища (узел piston), rodWear — усталость
 * шатуна (узел rod). Ничего не сохраняет и не пишет в журнал — это делает вызывающий.
 */
function setWearNodeState(id, state, extra = {}) {
  const s = engineWear.parts[id];
  if (!s) return false;
  Object.assign(s, makeWearPartState());
  if (state) {
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    s.wear = wearClamp(num(state.wear));
    s.damage = wearClamp(num(state.damage));
    s.scuff = wearClamp(num(state.scuff));
    s.broken = Boolean(state.broken);
    s.lock = Boolean(state.lock) && s.broken;
    s.cause = typeof state.cause === "string" ? state.cause.slice(0, 120) : "";
  }
  const th = REG.engineThermal;
  if (id === "piston") {
    th.holed = wearClamp(Number(extra.holed) || 0);
    th.seized = false;
    th.seizeCount = 0;
  }
  if (id === "cylinder") {
    th.seized = false;
  }
  if (id === "rod") {
    th.rodWear = wearClamp(Number(extra.rodWear) || 0);
    th.rodBroken = false;
  }
  if (id === "plug") engineWear.knockHold = 0;
  if (id === "piston" || id === "cylinder" || id === "ring") th.knockEvents = 0;
  return true;
}

/** Деталь с узлами states поставлена на мотор (Э1.6: износ — из экземпляра детали). */
function installWearNodes(states, extra = {}, logText = "") {
  if (!canRepairEngine()) return false;
  for (const [id, st] of Object.entries(states)) setWearNodeState(id, st, extra);
  if (logText) pushWearLog(logText);
  syncWearToThermal();
  if (typeof updateThermalClearances === "function") updateThermalClearances();
  saveEngineWear();
  return true;
}

/** Замена/ремонт одной детали. Возвращает false, если мотор крутится. */
function repairWearPart(id) {
  if (!canRepairEngine()) return false;
  if (!setWearNodeState(id, null)) return false;
  pushWearLog(`Заменено: ${WEAR_PART_BY_ID[id]?.name || id}`);
  syncWearToThermal();
  if (typeof updateThermalClearances === "function") updateThermalClearances();
  notifyWearRepaired([id]);
  saveEngineWear();
  return true;
}

function repairAllEngineWear() {
  if (!canRepairEngine()) return false;
  for (const p of WEAR_PARTS) Object.assign(engineWear.parts[p.id], makeWearPartState());
  const th = REG.engineThermal;
  th.holed = 0;
  th.seized = false;
  th.seizeCount = 0;
  th.knockEvents = 0;
  th.rodWear = 0;
  th.rodBroken = false;
  engineWear.knockHold = 0;
  engineWear.pending.length = 0;
  pushWearLog("Капитальный ремонт: все детали новые");
  syncWearToThermal();
  if (typeof updateThermalClearances === "function") updateThermalClearances();
  notifyWearRepaired(WEAR_PARTS.map((p) => p.id));
  saveEngineWear();
  return true;
}

/** Сброс наработки (моточасы) — без замены деталей. */
function resetWearHours() {
  engineWear.hours = 0;
  saveEngineWear();
}

loadEngineWear();

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.wear = {
  engineWear,
  WEAR_PARTS,
  repairWearPart,
  repairAllEngineWear,
  breakWearPart
};

export { applyWearSnapshot, installWearNodes, makeWearSaveData, onWearRepaired, setWearSink, WEAR_FAILURE_TEXT, WEAR_PARTS, WEAR_PART_BY_ID, WEAR_REF_RPM, WEAR_STORAGE_KEY, breakWearPart, breakWearPartSilently, canRepairEngine, describeWearNotes, engineWear, getWearBearingFmepPa, getWearClearanceExtraM, getWearClutchFactor, getWearGasketLeakM2, getWearKnockAmp, getWearLockCause, getWearLockLabel, getWearPartBadness, getWearPartHealth, getWearPlugFactor, getWearReedLeakM2, getWearRingGapExtraM, getWearRingLeakExtraM2, getWearSealLeakM2, isEngineWearLocked, loadEngineWear, makeWearPartState, processWearPending, pushWearLog, readWearAccel, repairAllEngineWear, repairWearPart, resetWearHours, saveEngineWear, stepEngineWear, syncWearToThermal, wearClamp, wearHazard };
