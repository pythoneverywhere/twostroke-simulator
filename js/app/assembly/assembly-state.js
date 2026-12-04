import { REG } from "../registry.ts";
import { getEngineKind } from "../../engine-core/env.ts";

REG.isAssemblyEnabled = isAssemblyEnabled;
REG.isPartInstalled = isPartInstalled;
REG.isPartPhysicallyPresent = isPartPhysicallyPresent;

/**
 * uF — доля операции на крепёж, uX — где кончается снятие у мотора (дальше полёт на верстак).
 * path — куда деталь уходит от мотора (в своей системе координат, px): dx, dy, ds — рост
 * масштаба (деталь выходит «на нас»), fade — прозрачнеет (половина картера).
 */
const ASM_PARTS = [
  {
    id: "pipe", name: "Резонатор (выхлопная труба)", short: "Труба", tool: "крючок для пружин",
    how: "2 пружины фланца, крепление к раме", dur: 2.0, uF: 0.36, uX: 0.62,
    stages: ["Снимаю пружины фланца", "Стягиваю трубу с патрубка", "Кладу на верстак"]
  },
  {
    id: "plug", name: "Свеча зажигания", short: "Свеча", parent: "head", tool: "свечной ключ 16 мм",
    how: "выкрутить ключом на 16 (резьба M14×1.25)", dur: 1.8, uF: 0, uX: 0.62,
    stages: ["", "Выкручиваю свечу — 15 оборотов резьбы", "Свеча на верстаке, провод не снят — на ней видно искру"]
  },
  {
    id: "head", name: "Головка цилиндра (ГБЦ)", short: "ГБЦ", tool: "головка 12 мм",
    how: "5 гаек крест-накрест, по пол-оборота", dur: 2.5, uF: 0.44, uX: 0.68,
    stages: ["Откручиваю гайки головки крест-накрест", "Снимаю головку со шпилек", "Головку — на верстак, прокладку — в мусор"]
  },
  {
    id: "cylinder", name: "Цилиндр", short: "Цилиндр", tool: "головка 12 мм, киянка",
    how: "4 гайки основания, поднять над поршнем", dur: 3.0, uF: 0.26, uX: 0.72,
    stages: ["Откручиваю гайки основания", "Поднимаю цилиндр по шпилькам — над поршнем", "Цилиндр — на верстак"]
  },
  {
    id: "piston", name: "Поршень с кольцом и пальцем", short: "Поршень", tool: "круглогубцы, выколотка",
    how: "снять стопор, выбить палец", dur: 2.4, uF: 0.46, uX: 0.7,
    stages: ["Снимаю стопорное кольцо и выбиваю палец", "Снимаю поршень с шатуна", "Поршень — на верстак"]
  },
  {
    id: "reed", name: "Лепестковый клапан", short: "Лепестки", tool: "головка 10 мм",
    how: "гайки фланца патрубка", dur: 1.9, uF: 0.36, uX: 0.64,
    stages: ["Откручиваю фланец патрубка", "Вынимаю лепестковый пакет из окна", "Лепестки — на верстак"]
  },
  {
    id: "caseHalf", name: "Правая половина картера", short: "Картер П", tool: "головка 8 мм, съёмник картера",
    how: "болты по разъёму, развести половины", dur: 2.7, uF: 0.46, uX: 0.7,
    stages: ["Выкручиваю болты по разъёму картера", "Развожу половины съёмником", "Половину картера — на верстак"]
  },
  {
    id: "bearingR", name: "Правый коренной подшипник", short: "Подш. П", parent: "caseHalf", tool: "оправка, фен",
    how: "нагреть половину до ≈100 °C и выбить оправкой", dur: 2.0, uF: 0, uX: 0.55,
    stages: ["", "Грею половину феном и выбиваю подшипник оправкой", "Подшипник — на верстак"]
  },
  {
    id: "sealR", name: "Правый сальник коленвала", short: "Сальник П", parent: "caseHalf", tool: "съёмник сальников",
    how: "поддеть кромку и вынуть из гнезда", dur: 1.5, uF: 0, uX: 0.5,
    stages: ["", "Поддеваю сальник съёмником", "Сальник — на верстак"]
  },
  {
    id: "caseGasket", name: "Прокладка разъёма картера", short: "Прокладка", parent: "caseLeft", tool: "пластиковый скребок",
    how: "снять с привалочной плоскости", dur: 1.4, uF: 0, uX: 0.5,
    stages: ["", "Снимаю прокладку с плоскости разъёма", "Прокладку — на верстак"]
  },
  {
    id: "crank", name: "Коленвал", short: "Коленвал", tool: "съёмник",
    how: "выпрессовать из коренного подшипника", dur: 1.9, uF: 0, uX: 0.5,
    stages: ["", "Выпрессовываю коленвал из подшипника", "Коленвал с шатуном — на верстак"]
  },
  {
    id: "rod", name: "Шатун", short: "Шатун", parent: "crank", tool: "гидропресс",
    how: "распрессовать коленвал", dur: 1.7, uF: 0, uX: 0.5,
    stages: ["", "Распрессовываю щёки, снимаю шатун с шейки", "Шатун — на верстак"]
  },
  {
    id: "bearingL", name: "Левый коренной подшипник", short: "Подш. Л", parent: "caseLeft", tool: "оправка, фен",
    how: "нагреть картер до ≈100 °C и выбить оправкой", dur: 2.0, uF: 0, uX: 0.55,
    stages: ["", "Грею картер феном и выбиваю подшипник оправкой", "Подшипник — на верстак"]
  },
  {
    id: "sealL", name: "Левый сальник коленвала", short: "Сальник Л", parent: "caseLeft", tool: "съёмник сальников",
    how: "поддеть кромку и вынуть из гнезда", dur: 1.5, uF: 0, uX: 0.5,
    stages: ["", "Поддеваю сальник съёмником", "Сальник — на верстак"]
  },
  {
    id: "caseLeft", name: "Левая половина картера", short: "Картер Л", tool: "головка 12 мм",
    how: "открутить от подставки (крепления к раме)", dur: 2.4, uF: 0.32, uX: 0.68,
    stages: ["Откручиваю крепления двигателя", "Снимаю левую половину с подставки", "Половину картера — на верстак"]
  }
];

const ASM_BY_ID = Object.fromEntries(ASM_PARTS.map((p) => [p.id, p]));

const engineAssembly = {
  installed: Object.fromEntries(ASM_PARTS.map((p) => [p.id, true])),
  op: null,              // { id, dir, t0, dur, fast, path, chi0, fromPose }
  mode: false,           // режим «Разборка»: клики по деталям
  queue: [],
  hover: null,           // { where: "engine" | "bench", id, ok, why }
  pointer: null,
  message: null,
  crankAngle: 0,         // угол щёк снятого коленвала
  rodChi: -Math.PI / 2,  // как висел шатун, когда вынимали коленвал
  drawingBench: false,
  drag: null,            // { id, sx, sy, x, y, moving, back }
  ui: null
};

function isAssemblyEnabled() {
  return getEngineKind() !== "4t";
}

function isPartInstalled(id) {
  return engineAssembly.installed[id] !== false;
}

/** Деталь физически стоит на моторе (ставится — ещё нет, снимается — уже нет). */
function isPartPhysicallyPresent(id) {
  if (!isPartInstalled(id)) return false;
  const op = engineAssembly.op;
  if (op && op.id === id && op.dir === "install") return false;
  const parent = ASM_BY_ID[id] && ASM_BY_ID[id].parent;
  return parent ? isPartPhysicallyPresent(parent) : true;
}

REG.getAssemblyPhysics = getAssemblyPhysics;

function asmHas(id) {
  return typeof REG.isPartPhysicallyPresent === "function" ? REG.isPartPhysicallyPresent(id) : true;
}

/** Подсос в собранный картер без сальника (через подшипник) и без прокладки разъёма, м². */
const CASE_LEAK_M2 = { seal: 20e-6, gasket: 6e-6 };

/** Флаги для газовой модели (gas-model.js → P.asm). */
function getAssemblyPhysics() {
  const boreArea = typeof REG.gasModel !== "undefined" && REG.gasModel.pistonArea > 0 ? REG.gasModel.pistonArea : 2.29e-3;
  const plug = asmHas("plug");
  const head = asmHas("head");
  const cyl = asmHas("cylinder");
  const piston = asmHas("piston");
  const caseHalf = asmHas("caseHalf");
  const caseLeft = asmHas("caseLeft");
  const crank = asmHas("crank");
  const rod = asmHas("rod");
  let cylVentArea = 0;
  if (!cyl || !head) cylVentArea = boreArea;
  else if (!plug) cylVentArea = Math.PI * 0.25 * 0.0115 * 0.0115; // резьба M14 по внутреннему Ø ≈11.5 мм
  let crankVentArea = 0;
  // Горловина картера без цилиндра: зеркало + выходы перепускных каналов.
  if (!cyl) crankVentArea = 1.6 * boreArea;
  if (!caseHalf || !caseLeft) crankVentArea = Math.max(crankVentArea, 0.02);
  else {
    // Картер собран, но не всё уплотнено: воздух идёт в картер мимо смеси.
    // Без сальника — через шариковый подшипник (зазоры между телами качения и сепаратором,
    // ≈ как пробитый сальник), без прокладки — по разъёму металл по металлу (волнистость
    // плоскостей ≈0.03 мм на длине разъёма).
    if (!asmHas("sealL")) crankVentArea += CASE_LEAK_M2.seal;
    if (!asmHas("sealR")) crankVentArea += CASE_LEAK_M2.seal;
    if (!asmHas("caseGasket")) crankVentArea += CASE_LEAK_M2.gasket;
  }
  return {
    noSpark: !plug || !head || !cyl,
    plugOut: !plug || !head,
    cylVentArea,
    crankVentArea,
    noPiston: !piston || !crank || !rod,
    noCylinder: !cyl,
    crankLocked: !crank || !caseLeft,
    reedOut: !asmHas("reed")
  };
}

export { ASM_BY_ID, ASM_PARTS, CASE_LEAK_M2, asmHas, engineAssembly, getAssemblyPhysics, isAssemblyEnabled, isPartInstalled, isPartPhysicallyPresent };
