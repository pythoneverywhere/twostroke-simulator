import { REG } from "../../engine-core/registry.ts";
import { MAX_PARTICLES, MAX_PARTICLES_SIMPLIFIED, PARTICLE_SPECIES, canvas, createGasParticle, mixtureParticleRadius, mixtureParticles, normalizeParticleSpecies, pressureField, simplifiedPhysicsInput, staticWalls } from "../core.js";
import { getPistonBottomYAtX, getPistonSolidBounds, isInsidePistonSolid, isInsideReedCage, isInsideSolidMechanicsAt, isInsideUnifiedGrayPath } from "../geometry/section-geometry.js";
import { getCarbSlideDownstreamX, getCarbSlideGap } from "../../engine-core/two-stroke/carburetor.ts";
import { P_AMB, T_AMB, getExhaustPortWidthM, prepareGasModel } from "../../engine-core/two-stroke/gas-model.js";
import { getExhaustPipeCell, getExhaustPipeFrameVelocity } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getPassThroughOpenings, getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "flowField", { get: () => flowField, configurable: true, enumerable: true });
REG.getExhaustPipeBounds = getExhaustPipeBounds;
REG.getIntakeRunnerBounds = getIntakeRunnerBounds;

/**
 * Визуальный слой газа поверх термодинамической модели (gas-model.js).
 *
 * 1) Сетка 10 px делит газ на области: впуск, картер (+перепускные каналы), цилиндр, выпуск.
 *    Граница между областями проходит по окнам, которые поршень реально открывает/закрывает.
 * 2) Поле скоростей — потенциальное течение внутри каждой области: ∇²φ = q, где на стенках
 *    поток 0, на поршне — скорость поршня, в окнах — расход из 0D-модели. Это следствие
 *    уравнения неразрывности при малом числе Маха: внутри объёма давление выравнивается
 *    почти мгновенно (скорость звука), а газ движется так, как требуют поршень и окна.
 * 3) Частицы — метки плотности: число частиц компонента (воздух / бензин / продукты сгорания)
 *    на единицу нарисованной площади ∝ его плотности ρ = m/V в объёме 0D-модели.
 *    Привязка к ПЛОТНОСТИ, а не к массе, нужна потому, что нарисованная площадь не везде
 *    пропорциональна объёму: выпуск (260 см³) и впуск (90 см³) нарисованы лишь начальными
 *    участками каналов. С метками массы весь газ выпуска набивался в короткий патрубок
 *    и выглядел в разы плотнее цилиндра, хотя горячий выхлоп самый разреженный.
 *    Частицы переносятся полем скоростей, горят там, где горит топливо, и уходят туда,
 *    куда реально утекает масса.
 * 4) Карта давления — давление каждого объёма из 0D-модели (избыточное, бар).
 * 5) Резонатор (1D, exhaust-pipe.js): частицы, ушедшие из канала выпуска через фланец, идут по
 *    оси трубы со средней за кадр скоростью газа в своей ячейке; число частиц на участке трубы
 *    так же ∝ плотности компонента × нарисованной площади участка. Свежая смесь, выброшенная
 *    при продувке, видна в трубе по цвету и возвращается запирающей волной обратно в канал.
 */

const FLOW_REGION_NONE = 0;
const FLOW_REGION_INTAKE = 1;
const FLOW_REGION_CRANK = 2;
const FLOW_REGION_CYL = 3;
const FLOW_REGION_EXHAUST = 4;
const FLOW_STATIC_NONE = 0;
const FLOW_STATIC_GRAY = 1;
const FLOW_STATIC_RUNNER = 2;
const FLOW_STATIC_PIPE = 3;
const FLOW_SOLVER_ITERATIONS = 40;
const FLOW_SOR_OMEGA = 1.85;
const PARTICLE_TARGET_COUNT = 900;
const PARTICLE_TARGET_COUNT_SIMPLIFIED = 380;
const PARTICLE_MAX_MOVE_PER_FRAME = 36;
const PARTICLE_FREE_TTL = 1.4;
// Температура частиц выхлопа (для цвета «огонь → дым»): в канале частица остывает/нагревается
// к температуре своего объёма с постоянной EXHAUST_TRACER_TAU (модельное время), только что
// сгоревшая стартует не ниже EXHAUST_FLAME_T, в атмосфере остывает к T_AMB за EXHAUST_FREE_TAU (реальное время).
const EXHAUST_TRACER_TAU = 0.0015;
const EXHAUST_FLAME_T = 2000;
const EXHAUST_FREE_TAU = 0.3;
const PIPE_TRACER_MAX_MOVE_MM = 22;  // за кадр: на реальной скорости газ проходит трубу за миллисекунды
const PIPE_TRACER_BIN = 3;           // ячеек 1D-модели на участок сверки частиц
// Труба длинная и толстая: при той же плотности частиц, что в двигателе, она забрала бы почти
// весь лимит. Поэтому в трубе частиц на единицу плотности×площади меньше и у неё свой лимит.
const PIPE_TRACER_DENSITY_SCALE = 0.55;
const PIPE_TRACER_MAX = 1300;
const PIPE_TRACER_MAX_SIMPLIFIED = 480;

function getRegionGasT(r) {
  const key = flowField.regionVolumeKey && flowField.regionVolumeKey[r];
  const v = key && REG.gasModel.vol[key];
  return v && Number.isFinite(v.T) ? v.T : T_AMB;
}

const flowField = {
  cell: 10,
  cols: 0,
  rows: 0,
  staticClass: null,
  staticSignature: "",
  region: null,
  phi: null,
  bcE: null,
  bcW: null,
  bcN: null,
  bcS: null,
  vx: null,
  vy: null,
  regionCells: [[], [], [], [], []],
  portFaces: null,
  // Боковые перепуски A и B: газ уходит из картера и приходит в цилиндр не через грань сетки,
  // а через каналы за плоскостью разреза — источник/сток, распределённый по клеткам (px²/с).
  src: null,
  // Петлевой вихрь продувки (Шнюрле) в цилиндре: скорость по контуру, px/с.
  tumbleU: 0,
  particlesPerDensityArea: 0,
  particlesPerDensityAreaSimplified: 0,
  regionVolumeKey: [null, "intake", "crank", "cyl", "exhaust"]
};

const PORT_PAIRS = {
  // ключ: регион A * 8 + регион B, значение: имя порта и знак (+ если поток A→B положителен)
  [FLOW_REGION_INTAKE * 8 + FLOW_REGION_CRANK]: { port: "reed", sign: 1 },
  [FLOW_REGION_CRANK * 8 + FLOW_REGION_INTAKE]: { port: "reed", sign: -1 },
  [FLOW_REGION_CRANK * 8 + FLOW_REGION_CYL]: { port: "transfer", sign: 1 },
  [FLOW_REGION_CYL * 8 + FLOW_REGION_CRANK]: { port: "transfer", sign: -1 },
  [FLOW_REGION_CYL * 8 + FLOW_REGION_EXHAUST]: { port: "exhaust", sign: 1 },
  [FLOW_REGION_EXHAUST * 8 + FLOW_REGION_CYL]: { port: "exhaust", sign: -1 }
};

function getExhaustPipeBounds() {
  const top = Math.min(staticWalls[0].a.y, staticWalls[0].b.y) + 4;
  const bottom = Math.max(staticWalls[1].a.y, staticWalls[1].b.y) - 4;
  const exitX = Math.max(staticWalls[0].b.x, staticWalls[1].b.x);
  const startX = getPassThroughOpenings().exhaust.x - 2;
  return { top, bottom, startX, exitX };
}

function getIntakeRunnerBounds() {
  return {
    // Газ впуска начинается за золотником карбюратора; до него — атмосферный воздух в раструбе.
    left: getCarbSlideDownstreamX(),
    right: engineGeom.intakeRight + 1.5,
    top: engineGeom.intakeTop,
    bottom: engineGeom.intakeBottom
  };
}

function ensureFlowFieldGrid() {
  const cell = flowField.cell;
  const cols = Math.max(1, Math.ceil(canvas.width / cell));
  const rows = Math.max(1, Math.ceil(canvas.height / cell));
  if (flowField.cols !== cols || flowField.rows !== rows || !flowField.region) {
    const n = cols * rows;
    flowField.cols = cols;
    flowField.rows = rows;
    flowField.staticClass = new Uint8Array(n);
    flowField.region = new Uint8Array(n);
    flowField.phi = new Float64Array(n);
    flowField.bcE = new Float32Array(n);
    flowField.bcW = new Float32Array(n);
    flowField.bcN = new Float32Array(n);
    flowField.bcS = new Float32Array(n);
    flowField.vx = new Float32Array(n);
    flowField.vy = new Float32Array(n);
    flowField.src = new Float32Array(n);
    flowField.staticSignature = "";
    pressureField.cell = cell;
    pressureField.cols = cols;
    pressureField.rows = rows;
    pressureField.values = new Float32Array(n);
    pressureField.mask = new Uint8Array(n);
  }
  const pipe = getExhaustPipeBounds();
  const signature = [pipe.top, pipe.bottom, pipe.exitX, engineGeom.intakeRight].join("|");
  if (signature !== flowField.staticSignature) {
    rebuildFlowStaticClasses();
    flowField.staticSignature = signature;
  }
}

function rebuildFlowStaticClasses() {
  const { cols, rows, cell, staticClass } = flowField;
  const pipe = getExhaustPipeBounds();
  const runner = getIntakeRunnerBounds();
  for (let y = 0; y < rows; y += 1) {
    const cy = y * cell + cell * 0.5;
    for (let x = 0; x < cols; x += 1) {
      const cx = x * cell + cell * 0.5;
      const idx = y * cols + x;
      let cls = FLOW_STATIC_NONE;
      if (isInsideUnifiedGrayPath(cx, cy)) cls = FLOW_STATIC_GRAY;
      else if (cx >= runner.left && cx < runner.right && cy >= runner.top && cy <= runner.bottom) cls = FLOW_STATIC_RUNNER;
      else if (cx >= pipe.startX && cx <= pipe.exitX && cy >= pipe.top && cy <= pipe.bottom) cls = FLOW_STATIC_PIPE;
      staticClass[idx] = cls;
    }
  }
}

function classifyFlowRegionAt(cx, cy, staticCls, pistonY) {
  if (staticCls === FLOW_STATIC_RUNNER) return FLOW_REGION_INTAKE;
  // Разобранный мотор (assembly-physics.js): без головки камеры нет, без цилиндра — ни зеркала,
  // ни выпускного канала; там атмосфера.
  const mask = flowField.asmMask;
  if (mask) {
    if (mask.noCylinder && (staticCls === FLOW_STATIC_PIPE || cy < mask.deckY)) return FLOW_REGION_NONE;
    if (mask.noHead && cy < mask.jointY) return FLOW_REGION_NONE;
    // Без левой половины картера (и, значит, без цилиндра) полостей картера больше нет.
    if (mask.noCase && staticCls === FLOW_STATIC_GRAY) return FLOW_REGION_NONE;
  }
  if (staticCls === FLOW_STATIC_PIPE) return FLOW_REGION_EXHAUST;
  if (staticCls !== FLOW_STATIC_GRAY) return FLOW_REGION_NONE;
  if (isInsideSolidMechanicsAt(cx, cy, pistonY)) return FLOW_REGION_NONE;
  // Внутри лепесткового пакета — ещё впуск; в картер газ выходит через грани с лепестками.
  if (isInsideReedCage(cx, cy)) return FLOW_REGION_INTAKE;
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = engineGeom.cylinderX + engineGeom.cylinderW - 16;
  const boreBottom = engineGeom.cylinderY + 18 + engineGeom.cylinderH - 56;
  // Справа от зеркала цилиндра на высоте цилиндра — выпускной патрубок; ниже — картер
  // (окружность картера шире цилиндра).
  if (cx >= boreRight && cy <= boreBottom) return FLOW_REGION_EXHAUST;
  // Окно выпуска — вырез на дуге зеркала ±α: в проекции разреза оно начинается внутри цилиндра.
  const exw = REG.getCylinderSectionGeom().exhaust;
  if (cx >= exw.winX0 && cy >= exw.top && cy <= exw.bottom) return FLOW_REGION_EXHAUST;
  if (cx >= boreLeft && cy < pistonY) return FLOW_REGION_CYL;
  return FLOW_REGION_CRANK; // картер, пространство под поршнем, перепускные каналы, мост к reed
}

function rebuildFlowRegions(pistonY) {
  flowField.asmMask = typeof REG.getAssemblyFlowMask === "function" ? REG.getAssemblyFlowMask() : null;
  const { cols, rows, cell, staticClass, region } = flowField;
  for (const list of flowField.regionCells) list.length = 0;
  for (let y = 0; y < rows; y += 1) {
    const cy = y * cell + cell * 0.5;
    for (let x = 0; x < cols; x += 1) {
      const idx = y * cols + x;
      const cls = staticClass[idx];
      if (cls === FLOW_STATIC_NONE) {
        region[idx] = FLOW_REGION_NONE;
        continue;
      }
      const r = classifyFlowRegionAt(x * cell + cell * 0.5, cy, cls, pistonY);
      region[idx] = r;
      if (r !== FLOW_REGION_NONE) flowField.regionCells[r].push(idx);
    }
  }
}

function isFacePassable(rA, rB) {
  if (rA === rB) return rA !== FLOW_REGION_NONE;
  const pair = PORT_PAIRS[rA * 8 + rB];
  if (!pair) return false;
  if (pair.port === "reed") return REG.gasModel.reed.x > 0.02 || Boolean(flowField.asmMask && flowField.asmMask.reedOut);
  // Перепуск/выпуск: сетка 10 px грубее кромки поршня, поэтому соединение областей
  // разрешаем только пока окно открыто в 0D-модели (площадь > 0) — ни градусом дольше.
  return REG.gasModel.ports.areas[pair.port] > 0;
}

/** Граничные условия: стенки, поршень, окна, дроссель, срез трубы. */
function buildFlowBoundaryConditions(pistonVelPx) {
  const { cols, rows, cell, region, bcE, bcW, bcN, bcS } = flowField;
  bcE.fill(0);
  bcW.fill(0);
  bcN.fill(0);
  bcS.fill(0);
  const faces = { reed: [], transfer: [], exhaust: [], throttle: [], outlet: [], cylVent: [], crankVent: [] };
  const mask = flowField.asmMask;
  const pistonFaces = [];
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = engineGeom.cylinderX + engineGeom.cylinderW - 16;
  const runner = getIntakeRunnerBounds();
  const pipe = getExhaustPipeBounds();
  const pistonY = getPistonY();
  const pistonBottom = pistonY + engineGeom.pistonHeight;
  // dir: 0=E,1=W,2=N,3=S
  const pushFace = (list, idx, dir, side) => list.push({ idx, dir, side });
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const idx = y * cols + x;
      const r = region[idx];
      if (r === FLOW_REGION_NONE) continue;
      const cx = x * cell + cell * 0.5;
      const cy = y * cell + cell * 0.5;
      const neigh = [
        x < cols - 1 ? idx + 1 : -1,
        x > 0 ? idx - 1 : -1,
        y > 0 ? idx - cols : -1,
        y < rows - 1 ? idx + cols : -1
      ];
      for (let dir = 0; dir < 4; dir += 1) {
        const n = neigh[dir];
        const rn = n >= 0 ? region[n] : FLOW_REGION_NONE;
        if (rn === r) continue;
        if (rn !== FLOW_REGION_NONE) {
          const pair = PORT_PAIRS[r * 8 + rn];
          if (pair) pushFace(faces[pair.port], idx, dir, pair.sign);
          continue;
        }
        // Сосед — твёрдое тело или "снаружи".
        // Разборка: открытый верх цилиндра, отверстие свечи, горловина картера без цилиндра.
        if (mask && dir === 2 && isAssemblyVentFace(mask, r, cx, cy, cell)) {
          pushFace(r === FLOW_REGION_CYL ? faces.cylVent : faces.crankVent, idx, dir, 1);
          continue;
        }
        if (r === FLOW_REGION_INTAKE && dir === 1 && cx - cell < runner.left) {
          pushFace(faces.throttle, idx, dir, -1);
        } else if (r === FLOW_REGION_EXHAUST && dir === 0 && cx + cell > pipe.exitX) {
          pushFace(faces.outlet, idx, dir, 1);
        } else if (cx >= boreLeft && cx <= boreRight) {
          if (r === FLOW_REGION_CYL && dir === 3 && cy + cell >= pistonY) {
            pistonFaces.push({ idx, dir, outVel: pistonVelPx });
          } else if (r === FLOW_REGION_CRANK && dir === 2 && cy - cell <= pistonBottom + 2) {
            pistonFaces.push({ idx, dir, outVel: -pistonVelPx });
          }
        }
      }
    }
  }
  for (const f of pistonFaces) setFaceOutVelocity(f.idx, f.dir, f.outVel);
  // Отверстие свечи уже клетки сетки: если ни одна грань не попала — ближайшая к свече клетка.
  if (mask && mask.plugOut && !mask.noHead && !faces.cylVent.length) {
    let best = -1;
    let bestD = Infinity;
    for (const idx of flowField.regionCells[FLOW_REGION_CYL]) {
      const d = Math.hypot((idx % cols) * cell + cell * 0.5 - mask.plugX, Math.floor(idx / cols) * cell + cell * 0.5 - mask.plugY);
      if (d < bestD) { bestD = d; best = idx; }
    }
    if (best >= 0) pushFace(faces.cylVent, best, 2, 1);
  }
  collectSideTransferCells(faces, pistonY, pistonBottom);
  flowField.portFaces = faces;
  return faces;
}

/**
 * Клетки, где газ боковых перепусков появляется в цилиндре (прямоугольники окон A и B на
 * рисунке, выше поршня) и где он уходит из картера (основание цилиндра: туда выходят каналы).
 */
function collectSideTransferCells(faces, pistonY, pistonBottom) {
  const { cell, cols } = flowField;
  faces.trSide = [];
  if (!(REG.gasModel.ports.areas.trSide > 0)) return;
  const half = cell * 0.5;
  for (const p of REG.gasModel.ports.tr || []) {
    if (p.inPlane || !(pistonY > p.top)) continue;
    const yBot = Math.min(p.bottom, pistonY);
    for (const idx of flowField.regionCells[FLOW_REGION_CYL]) {
      const cx = (idx % cols) * cell + half;
      const cy = Math.floor(idx / cols) * cell + half;
      if (Math.abs(cx - p.x) <= p.halfWPx + half && cy >= p.top - half && cy <= yBot + half) faces.trSide.push({ idx, src: true });
    }
  }
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = engineGeom.cylinderX + engineGeom.cylinderW - 16;
  const baseY = engineGeom.cylinderY + engineGeom.cylinderH - 22;
  const y0 = Math.max(pistonBottom, baseY - 20);
  for (const idx of flowField.regionCells[FLOW_REGION_CRANK]) {
    const cx = (idx % cols) * cell + half;
    const cy = Math.floor(idx / cols) * cell + half;
    if (cx >= boreLeft && cx <= boreRight && cy >= y0 && cy <= y0 + 40) faces.trSide.push({ idx, src: true });
  }
}

/** Верхняя грань клетки выходит в атмосферу через снятую деталь (разборка). */
function isAssemblyVentFace(mask, r, cx, cy, cell) {
  if (r === FLOW_REGION_CYL) {
    if (mask.noHead) return cy - cell < mask.jointY;
    if (mask.plugOut) return Math.abs(cx - mask.plugX) <= cell && cy < mask.plugY + 2 * cell;
    return false;
  }
  if (r === FLOW_REGION_CRANK && mask.noCylinder) return cy - cell < mask.deckY;
  return false;
}

/** Частица ушла из полости в атмосферу через снятую деталь (координаты следующего шага). */
function isThroughAssemblyVent(mask, r, x, y) {
  if (!mask) return false;
  if (r === FLOW_REGION_CYL) {
    if (mask.noHead) return y < mask.jointY + 2;
    return mask.plugOut && Math.hypot(x - mask.plugX, y - mask.plugY) < 18;
  }
  return r === FLOW_REGION_CRANK && mask.noCylinder && y < mask.deckY + 2;
}

/**
 * Струя из отверстия свечи / открытого цилиндра / горловины картера: частица вылетает вверх по
 * оси цилиндра со скоростью, растущей с расходом (на экране скорость ограничена).
 */
function releaseTracerThroughVent(p, r) {
  const mask = flowField.asmMask;
  const fr = REG.gasModel.frame;
  const acc = r === FLOW_REGION_CYL ? fr.cylVent : fr.crankVent;
  const frameDt = Math.max(1e-6, fr.dt || 1e-3);
  const v = REG.gasModel.vol[r === FLOW_REGION_CYL ? "cyl" : "crank"];
  const rho = Math.max(0.05, v.m / Math.max(1e-9, v.V));
  const narrow = r === FLOW_REGION_CYL && mask && mask.plugOut && !mask.noHead;
  const areaM2 = narrow ? 1.04e-4 : Math.max(1e-4, REG.gasModel.pistonArea);
  const u = Math.max(0, acc.m / frameDt) / (rho * areaM2); // м/с
  p.free = true;
  p.flowRegion = FLOW_REGION_NONE;
  p.life = 0;
  p.ttl = PARTICLE_FREE_TTL * (narrow ? 0.9 : 1.1);
  p.vent = true; // видна и в виде «целиком»
  const speed = Math.min(560, 70 + 9 * u) * (0.75 + Math.random() * 0.5);
  const spread = narrow ? 0.28 : 0.7;
  const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2 * spread;
  p.vx = Math.cos(ang) * speed;
  p.vy = Math.sin(ang) * speed;
  if (narrow) {
    p.x = mask.plugX + (Math.random() - 0.5) * 8;
    p.y = mask.plugTopY - 2;
  } else {
    p.y = (r === FLOW_REGION_CYL ? mask.jointY : mask.deckY) - 2;
  }
}

function setFaceOutVelocity(idx, dir, v) {
  if (dir === 0) flowField.bcE[idx] += v;
  else if (dir === 1) flowField.bcW[idx] += v;
  else if (dir === 2) flowField.bcN[idx] += v;
  else flowField.bcS[idx] += v;
}

/** Расход порта за кадр (кг/с, со знаком) → скорости на гранях с обеих сторон. */
function applyPortFluxes(faces, frameDt) {
  const cell = flowField.cell;
  const fr = REG.gasModel.frame;
  const vol = REG.gasModel.vol;
  const regionArea = (r) => Math.max(1, flowField.regionCells[r].length) * cell * cell;
  const mdotOf = (port) => {
    if (port === "throttle") return fr.throttle.m / frameDt;
    if (port === "outlet") return fr.outlet.m / frameDt;
    return fr[port].m / frameDt;
  };
  // Поток через порт в 2D (px²/с) = объёмный расход / глубина канала / (м на px)².
  // Цилиндр и картер нарисованы целиком: глубина = V / нарисованная площадь, т.е. поток =
  // доля массы объёма в секунду × площадь области. Впуск и выпуск нарисованы только начальными
  // участками каналов, поэтому для них берётся реальная глубина канала (диффузор, ширина окна),
  // иначе газ в патрубке "ползёт" так, будто в нём весь объём глушителя.
  const M = REG.gasModel.mPerPx;
  const exhaustDepthM = getExhaustPortWidthM();
  const apply = (list, port) => {
    if (!list.length) return;
    const mdot = mdotOf(port);
    if (Math.abs(mdot) < 1e-12) return;
    for (const f of list) {
      const r = flowField.region[f.idx];
      const v = vol[flowField.regionVolumeKey[r]];
      if (!v) continue;
      const depthM = r === FLOW_REGION_EXHAUST ? exhaustDepthM : r === FLOW_REGION_INTAKE ? REG.engineSpec.carbBoreM : 0;
      const flux2d = depthM > 0
        ? mdot / (Math.max(1e-6, v.m / v.V) * depthM * M * M)
        : (mdot / Math.max(1e-12, v.m)) * regionArea(r);
      const sameSide = list.filter((g) => flowField.region[g.idx] === r).length;
      // side=+1: положительный расход уходит из этой клетки наружу; −1: входит.
      setFaceOutVelocity(f.idx, f.dir, (f.side * flux2d) / (Math.max(1, sameSide) * cell));
    }
  };
  apply(faces.reed, "reed");
  apply(faces.transfer, "transfer");
  apply(faces.exhaust, "exhaust");
  apply(faces.throttle, "throttle");
  apply(faces.outlet, "outlet");
  apply(faces.cylVent || [], "cylVent");
  apply(faces.crankVent || [], "crankVent");
  // Боковые перепуски: приток в клетки окон цилиндра и отток из основания картера.
  flowField.src.fill(0);
  // Снята правая половина картера (цилиндр на месте): газ уходит из всей полости к зрителю.
  const asmMask = flowField.asmMask;
  if (asmMask && asmMask.caseOpen && !asmMask.noCylinder) {
    const list = flowField.regionCells[FLOW_REGION_CRANK];
    const mV = fr.crankVent.m / frameDt;
    if (list.length && Math.abs(mV) > 1e-12) {
      const q = ((mV / Math.max(1e-12, vol.crank.m)) * regionArea(FLOW_REGION_CRANK)) / list.length;
      for (const idx of list) flowField.src[idx] -= q;
    }
  }
  const mSide = fr.trSide.m / frameDt;
  if (Math.abs(mSide) > 1e-12 && faces.trSide && faces.trSide.length) {
    for (const r of [FLOW_REGION_CYL, FLOW_REGION_CRANK]) {
      const own = faces.trSide.filter((f) => flowField.region[f.idx] === r);
      const v = vol[flowField.regionVolumeKey[r]];
      if (!own.length || !v) continue;
      const q = ((mSide / Math.max(1e-12, v.m)) * regionArea(r)) / own.length;
      const sign = r === FLOW_REGION_CYL ? 1 : -1;
      for (const f of own) flowField.src[f.idx] += sign * q;
    }
  }
  updateScavengeTumble(frameDt);
}

/**
 * Петлевая продувка: струи перепусков поднимаются по задней стенке, проходят под головкой и
 * опускаются к выпуску. Потенциальное поле этого не показывает (у него нет завихренности), поэтому
 * в цилиндре добавлен вихрь с функцией тока ψ = A·sin(πx/W)·sin(πy/H) — он не протекает сквозь
 * стенки, днище и головку. Скорость вихря раскручивается притоком из перепусков (с поправкой на
 * качество продувки по геометрии окон) и затухает за несколько миллисекунд после их закрытия.
 */
function updateScavengeTumble(frameDt) {
  const fr = REG.gasModel.frame;
  const cyl = REG.gasModel.vol.cyl;
  const cells = flowField.regionCells[FLOW_REGION_CYL].length;
  const W = Math.max(10, engineGeom.cylinderW - 32);
  const mIn = Math.max(0, fr.transfer.m) + Math.max(0, fr.trSide.m);
  const Qin = cells > 0 ? ((mIn / frameDt) / Math.max(1e-12, cyl.m)) * cells * flowField.cell * flowField.cell : 0;
  const quality = REG.gasModel.scav ? REG.gasModel.scav.quality : 0.7;
  const target = (2.5 * quality * Qin) / W;
  const U = flowField.tumbleU;
  const tau = target > U ? 0.0015 : 0.006;
  flowField.tumbleU = U + (target - U) * (1 - Math.exp(-frameDt / tau));
  REG.gasModel.tumble = Math.min(1, flowField.tumbleU / 4000);
}

function sampleTumbleVelocity(x, y) {
  const U = flowField.tumbleU;
  if (!(U > 1)) return null;
  const left = engineGeom.cylinderX + 16;
  const W = Math.max(10, engineGeom.cylinderW - 32);
  // Петлевой вихрь занимает цилиндр от вершины чаши до днища.
  const top = REG.getCylinderSectionGeom().apexY;
  const H = Math.max(10, getPistonY() - top);
  const xs = Math.max(0, Math.min(1, (x - left) / W));
  const ys = Math.max(0, Math.min(1, (y - top) / H));
  // U — наибольшая скорость под головкой: A = U·H/π.
  const A = (U * H) / Math.PI;
  return {
    x: A * (Math.PI / H) * Math.sin(Math.PI * xs) * Math.cos(Math.PI * ys),
    y: -A * (Math.PI / W) * Math.cos(Math.PI * xs) * Math.sin(Math.PI * ys)
  };
}

function solveFlowPotential() {
  const { cols, cell, region, phi, bcE, bcW, bcN, bcS, src } = flowField;
  // Условие совместности: q (сжатие/расширение) в каждой области = суммарный граничный поток / площадь.
  const q = [0, 0, 0, 0, 0];
  for (let r = 1; r <= 4; r += 1) {
    const list = flowField.regionCells[r];
    if (!list.length) continue;
    let sum = 0;
    for (const idx of list) sum += bcE[idx] + bcW[idx] + bcN[idx] + bcS[idx] - src[idx] / cell;
    q[r] = sum / (list.length * cell);
  }
  for (let iter = 0; iter < FLOW_SOLVER_ITERATIONS; iter += 1) {
    for (let r = 1; r <= 4; r += 1) {
      const list = flowField.regionCells[r];
      const qr = q[r] * cell * cell;
      for (let k = 0; k < list.length; k += 1) {
        const idx = list[k];
        let n = 0;
        let s = 0;
        const x = idx % cols;
        if (x < cols - 1 && region[idx + 1] === r) { s += phi[idx + 1]; n += 1; }
        if (x > 0 && region[idx - 1] === r) { s += phi[idx - 1]; n += 1; }
        if (region[idx - cols] === r) { s += phi[idx - cols]; n += 1; }
        if (region[idx + cols] === r) { s += phi[idx + cols]; n += 1; }
        if (n === 0) continue;
        const b = bcE[idx] + bcW[idx] + bcN[idx] + bcS[idx] - src[idx] / cell;
        const target = (s + cell * b - qr) / n;
        phi[idx] += (target - phi[idx]) * FLOW_SOR_OMEGA;
      }
    }
  }
  // Скорость в клетке: среднее скоростей на её гранях (∇φ внутри, заданные значения на границах).
  const { vx, vy } = flowField;
  vx.fill(0);
  vy.fill(0);
  for (let r = 1; r <= 4; r += 1) {
    for (const idx of flowField.regionCells[r]) {
      const x = idx % cols;
      const uE = (x < cols - 1 && region[idx + 1] === r) ? (phi[idx + 1] - phi[idx]) / cell : bcE[idx];
      const uW = (x > 0 && region[idx - 1] === r) ? (phi[idx - 1] - phi[idx]) / cell : bcW[idx];
      const uN = region[idx - cols] === r ? (phi[idx - cols] - phi[idx]) / cell : bcN[idx];
      const uS = region[idx + cols] === r ? (phi[idx + cols] - phi[idx]) / cell : bcS[idx];
      vx[idx] = 0.5 * (uE - uW);
      vy[idx] = 0.5 * (uS - uN);
    }
  }
}

function updatePressureVisualization() {
  const { values, mask } = pressureField;
  const { region } = flowField;
  const vol = REG.gasModel.vol;
  const gauge = [0, vol.intake.p, vol.crank.p, vol.cyl.p, vol.exhaust.p].map((p) => p / P_AMB - 1);
  for (let i = 0; i < region.length; i += 1) {
    const r = region[i];
    mask[i] = r !== FLOW_REGION_NONE ? 1 : 0;
    values[i] = r !== FLOW_REGION_NONE ? gauge[r] : 0;
  }
  pressureField.cylinderAbsPressure = vol.cyl.p / P_AMB;
  pressureField.crankcaseAbsPressure = vol.crank.p / P_AMB;
}

/** Замена старой "карты давления": области газа, граничные условия, поле течения. */
function updatePressureField(dt, pistonY, angleDeg) {
  void angleDeg;
  // Рисование физику не создаёт: только предварительная модель (её пересоздаст первый тик).
  if (!REG.gasModel.initialized) prepareGasModel();
  ensureFlowFieldGrid();
  rebuildFlowRegions(pistonY);
  const fr = REG.gasModel.frame;
  const frameDt = Math.max(1e-6, fr.dt || dt);
  const pistonVelPx = (fr.pistonYEnd - fr.pistonYStart) / frameDt;
  const faces = buildFlowBoundaryConditions(pistonVelPx);
  applyPortFluxes(faces, frameDt);
  solveFlowPotential();
  updatePressureVisualization();
}

function getFlowCellIndex(x, y) {
  const cx = Math.floor(x / flowField.cell);
  const cy = Math.floor(y / flowField.cell);
  if (cx < 0 || cy < 0 || cx >= flowField.cols || cy >= flowField.rows) return -1;
  return cy * flowField.cols + cx;
}

function getFlowRegionAt(x, y) {
  const idx = getFlowCellIndex(x, y);
  return idx < 0 ? FLOW_REGION_NONE : flowField.region[idx];
}

/** Билинейная интерполяция скорости только по клеткам той же области. */
function sampleFlowVelocity(x, y, r) {
  const { cell, cols, rows, region, vx, vy } = flowField;
  const gx = x / cell - 0.5;
  const gy = y / cell - 0.5;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const tx = gx - x0;
  const ty = gy - y0;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let j = 0; j <= 1; j += 1) {
    for (let i = 0; i <= 1; i += 1) {
      const xx = x0 + i;
      const yy = y0 + j;
      if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue;
      const idx = yy * cols + xx;
      if (region[idx] !== r) continue;
      const w = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
      sx += vx[idx] * w;
      sy += vy[idx] * w;
      sw += w;
    }
  }
  if (sw < 1e-6) return { x: 0, y: 0 };
  return { x: sx / sw, y: sy / sw };
}

/** Частиц на (кг/м³ · px²): при атмосферной плотности во всех областях частиц ≈ PARTICLE_TARGET_COUNT. */
function getParticlesPerDensityArea() {
  const simplified = Boolean(simplifiedPhysicsInput && simplifiedPhysicsInput.checked);
  if (!flowField.particlesPerDensityArea) {
    let cells = 0;
    for (let r = 1; r <= 4; r += 1) cells += flowField.regionCells[r].length;
    const areaPx = Math.max(1, cells) * flowField.cell * flowField.cell;
    flowField.particlesPerDensityArea = PARTICLE_TARGET_COUNT / (REG.RHO_AMB * areaPx);
    flowField.particlesPerDensityAreaSimplified = PARTICLE_TARGET_COUNT_SIMPLIFIED / (REG.RHO_AMB * areaPx);
  }
  return simplified ? flowField.particlesPerDensityAreaSimplified : flowField.particlesPerDensityArea;
}

function spawnTracer(species, x, y, r) {
  const p = createGasParticle(species, x, y, 0, 0, mixtureParticleRadius, Infinity, "gray");
  p.flowRegion = r;
  p.jitterSeed = Math.random() * 1000;
  if (species === PARTICLE_SPECIES.EXHAUST) p.gasT = getRegionGasT(r);
  mixtureParticles.push(p);
  return p;
}

function randomPointInCell(idx) {
  const cell = flowField.cell;
  const x = idx % flowField.cols;
  const y = Math.floor(idx / flowField.cols);
  return { x: (x + 0.15 + Math.random() * 0.7) * cell, y: (y + 0.15 + Math.random() * 0.7) * cell };
}

function getPortCentroid(list, r) {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const f of list) {
    if (flowField.region[f.idx] !== r) continue;
    const p = randomPointInCell(f.idx);
    sx += p.x;
    sy += p.y;
    n += 1;
  }
  return n ? { x: sx / n, y: sy / n } : null;
}

/** Где в области появляются/исчезают частицы: окна с наибольшим притоком/оттоком за кадр. */
function getRegionPortFlows(r) {
  const fr = REG.gasModel.frame;
  const faces = flowField.portFaces || {};
  const out = [];
  const add = (port, inflowSign) => {
    const list = faces[port] || [];
    const own = list.filter((f) => flowField.region[f.idx] === r);
    if (!own.length) return;
    out.push({ port, faces: own, inflow: inflowSign * fr[port].m });
  };
  if (r === FLOW_REGION_INTAKE) { add("throttle", 1); add("reed", -1); }
  if (r === FLOW_REGION_CRANK) { add("reed", 1); add("transfer", -1); add("trSide", -1); add("crankVent", -1); }
  if (r === FLOW_REGION_CYL) { add("transfer", 1); add("trSide", 1); add("exhaust", -1); add("cylVent", -1); }
  if (r === FLOW_REGION_EXHAUST) { add("exhaust", 1); add("outlet", -1); }
  return out;
}

function pickSpawnPoint(r) {
  const flows = getRegionPortFlows(r).filter((f) => f.inflow > 0).sort((a, b) => b.inflow - a.inflow);
  if (flows.length && flows[0].port === "throttle") {
    // Смесь рождается в щели под золотником, где воздух подхватывает топливо из распылителя.
    const gap = getCarbSlideGap();
    const pt = { x: gap.x + 1 + Math.random() * 8, y: gap.top + Math.random() * Math.max(1, gap.bottom - gap.top - 1) };
    if (getFlowRegionAt(pt.x, pt.y) === r) return pt;
  }
  if (flows.length) {
    // Окно выбирается пропорционально притоку: смесь входит и через бустер, и через боковые окна.
    let total = 0;
    for (const fl of flows) total += fl.inflow;
    let pick = Math.random() * total;
    let chosen = flows[0];
    for (const fl of flows) {
      pick -= fl.inflow;
      if (pick <= 0) { chosen = fl; break; }
    }
    const f = chosen.faces[Math.floor(Math.random() * chosen.faces.length)];
    return randomPointInCell(f.idx);
  }
  const list = flowField.regionCells[r];
  return list.length ? randomPointInCell(list[Math.floor(Math.random() * list.length)]) : null;
}

function getSinkPoint(r) {
  const flows = getRegionPortFlows(r).filter((f) => f.inflow < 0).sort((a, b) => a.inflow - b.inflow);
  if (flows.length) return getPortCentroid(flows[0].faces, r);
  return null;
}

/** Окно, через которое из области уходит больше всего газа (имя порта) или null. */
function getSinkPort(r) {
  const flows = getRegionPortFlows(r).filter((f) => f.inflow < 0).sort((a, b) => a.inflow - b.inflow);
  return flows.length ? flows[0].port : null;
}

function getSparkPlugPoint() {
  // Электроды свечи — у вершины чаши в головке (cylinder-section.js).
  const sec = REG.getCylinderSectionGeom();
  return { x: sec.axisX, y: sec.apexY + 4 };
}

/**
 * Сверка: число частиц каждого компонента в каждой области = масса / PARTICLE_MASS.
 * Сначала превращения (горение: свежая смесь → выхлоп, ближе к свече — раньше),
 * затем лишние уходят у окна оттока, недостающие появляются у окна притока.
 */
function reconcileTracers() {
  const k = getParticlesPerDensityArea();
  const vol = REG.gasModel.vol;
  const buckets = [];
  for (let r = 0; r <= 4; r += 1) buckets.push({ O: [], F: [], E: [] });
  for (let i = 0; i < mixtureParticles.length; i += 1) {
    const p = mixtureParticles[i];
    if (p.free || p.inPipe) continue;
    buckets[p.flowRegion || 0][p.species].push(p);
  }
  const removeSet = new Set();
  for (let r = 1; r <= 4; r += 1) {
    const v = vol[flowField.regionVolumeKey[r]];
    if (!flowField.regionCells[r].length) continue;
    const kr = (k * flowField.regionCells[r].length * flowField.cell * flowField.cell) / Math.max(1e-9, v.V);
    const target = { O: Math.round(v.a * kr), F: Math.round(v.f * kr), E: Math.round(v.b * kr) };
    const b = buckets[r];
    // Горение/догорание: свежие → продукты сгорания.
    let needE = target.E - b.E.length;
    if (needE > 0) {
      const origin = r === FLOW_REGION_CYL ? getSparkPlugPoint() : null;
      for (const sp of ["F", "O"]) {
        let excess = b[sp].length - target[sp];
        if (excess <= 0 || needE <= 0) continue;
        const list = origin
          ? b[sp].slice().sort((p1, p2) => Math.hypot(p1.x - origin.x, p1.y - origin.y) - Math.hypot(p2.x - origin.x, p2.y - origin.y))
          : b[sp].slice();
        while (excess > 0 && needE > 0 && list.length) {
          const p = list.shift();
          b[sp].splice(b[sp].indexOf(p), 1);
          p.species = PARTICLE_SPECIES.EXHAUST;
          normalizeParticleSpecies(p);
          p.kind = "exhaust";
          p.state = "burnt";
          p.burnFlashLife = 0;
          p.burnFlashTtl = 0.12 + Math.random() * 0.12;
          p.gasT = Math.max(EXHAUST_FLAME_T, getRegionGasT(r));
          b.E.push(p);
          excess -= 1;
          needE -= 1;
        }
      }
    }
    const sink = getSinkPoint(r);
    const sinkPort = sink ? getSinkPort(r) : null;
    for (const sp of ["O", "F", "E"]) {
      const list = b[sp];
      let diff = list.length - target[sp];
      if (diff > 0) {
        const ordered = sink
          ? list.slice().sort((p1, p2) => Math.hypot(p1.x - sink.x, p1.y - sink.y) - Math.hypot(p2.x - sink.x, p2.y - sink.y))
          : list.slice().sort(() => Math.random() - 0.5);
        for (let k = 0; k < diff; k += 1) {
          const p = ordered[k];
          // Ушедшее через срез выхлопной трубы / рот карбюратора — улетает в атмосферу.
          if (sinkPort === "cylVent" || sinkPort === "crankVent") {
            releaseTracerThroughVent(p, r);
          } else if (r === FLOW_REGION_EXHAUST && sink && getRegionPortFlows(r).some((f) => f.port === "outlet" && f.inflow < 0)) {
            enterPipeTracer(p);
          } else if (r === FLOW_REGION_INTAKE && sink && getRegionPortFlows(r).some((f) => f.port === "throttle" && f.inflow < 0)) {
            releaseTracerToAtmosphere(p, -1);
          } else {
            removeSet.add(p);
          }
        }
      } else if (diff < 0) {
        const maxParticles = (simplifiedPhysicsInput && simplifiedPhysicsInput.checked) ? MAX_PARTICLES_SIMPLIFIED : MAX_PARTICLES;
        for (let k = 0; k < -diff && mixtureParticles.length < maxParticles; k += 1) {
          const pt = pickSpawnPoint(r);
          if (!pt) break;
          const species = sp === "O" ? PARTICLE_SPECIES.OXYGEN : sp === "F" ? PARTICLE_SPECIES.FUEL : PARTICLE_SPECIES.EXHAUST;
          spawnTracer(species, pt.x, pt.y, r);
        }
      }
    }
  }
  if (removeSet.size) {
    for (let i = mixtureParticles.length - 1; i >= 0; i -= 1) {
      if (removeSet.has(mixtureParticles[i])) mixtureParticles.splice(i, 1);
    }
  }
}

function releaseTracerToAtmosphere(p, dirX) {
  p.free = true;
  p.flowRegion = FLOW_REGION_NONE;
  p.life = 0;
  p.ttl = PARTICLE_FREE_TTL;
  // Струя из трубы/рта карбюратора: скорость струи = скорость газа в канале у среза, разлёт конусом.
  const jet = Math.min(420, Math.abs(p.vx || 0));
  const speed = Math.max(140, jet) * (0.8 + Math.random() * 0.4);
  p.vx = dirX * speed;
  p.vy = (Math.random() - 0.5) * speed * 0.7;
  if (dirX > 0) {
    const pipe = getExhaustPipeBounds();
    p.x = pipe.exitX + 2;
    p.y = Math.max(pipe.top, Math.min(pipe.bottom, p.y));
  } else {
    p.x = getCarbSlideDownstreamX() - 2;
  }
}

function pushParticleOutOfSolid(p, pistonY) {
  const mask = flowField.asmMask;
  const pistonSolid = getPistonSolidBounds(pistonY, 0);
  if ((!mask || mask.pistonGuided) && isInsidePistonSolid(p.x, p.y, pistonSolid)) {
    if (p.flowRegion === FLOW_REGION_CYL) p.y = REG.getPistonCrownTopY(p.x, pistonY) - 1 - Math.random() * 3;
    else p.y = getPistonBottomYAtX(p.x, pistonSolid) + 1 + Math.random() * 3;
  }
  if (mask && mask.noCrank) return;
  const dx = p.x - engineGeom.crankcaseCx;
  const dy = p.y - engineGeom.crankcaseCy;
  const d = Math.hypot(dx, dy);
  const rBarrier = Math.max(8, engineGeom.crankRadius - 6) + 1;
  if (d < rBarrier) {
    const k = rBarrier / Math.max(0.001, d);
    p.x = engineGeom.crankcaseCx + dx * k;
    p.y = engineGeom.crankcaseCy + dy * k;
  }
}

function sampleTracerVelocity(x, y, r) {
  const v = sampleFlowVelocity(x, y, r);
  if (r !== FLOW_REGION_CYL) return v;
  const t = sampleTumbleVelocity(x, y);
  return t ? { x: v.x + t.x, y: v.y + t.y } : v;
}

function advectTracer(p, simDt, realDt) {
  const r0 = p.flowRegion;
  const v = sampleTracerVelocity(p.x, p.y, r0);
  p.vx = v.x;
  p.vy = v.y;
  let mx = v.x * simDt;
  let my = v.y * simDt;
  // Тепловое движение (визуальная диффузия, пропорциональна √T).
  const T = REG.gasModel.vol[flowField.regionVolumeKey[r0]]?.T ?? T_AMB;
  const jitter = 9 * Math.sqrt(T / T_AMB) * Math.sqrt(realDt);
  mx += (Math.random() - 0.5) * jitter;
  my += (Math.random() - 0.5) * jitter;
  const len = Math.hypot(mx, my);
  if (len > PARTICLE_MAX_MOVE_PER_FRAME) {
    mx *= PARTICLE_MAX_MOVE_PER_FRAME / len;
    my *= PARTICLE_MAX_MOVE_PER_FRAME / len;
  }
  const steps = Math.max(1, Math.ceil(Math.hypot(mx, my) / 3));
  let region = r0;
  for (let s = 0; s < steps; s += 1) {
    const sv = s === 0 ? null : sampleTracerVelocity(p.x, p.y, region);
    const stepX = sv && (Math.abs(sv.x) + Math.abs(sv.y) > 0) ? (sv.x * simDt) / steps : mx / steps;
    const stepY = sv && (Math.abs(sv.x) + Math.abs(sv.y) > 0) ? (sv.y * simDt) / steps : my / steps;
    const sl = Math.hypot(stepX, stepY);
    const k = sl > 3 ? 3 / sl : 1;
    const nx = p.x + stepX * k;
    const ny = p.y + stepY * k;
    const rn = getFlowRegionAt(nx, ny);
    if (rn === FLOW_REGION_NONE && isThroughAssemblyVent(flowField.asmMask, region, nx, ny)) {
      releaseTracerThroughVent(p, region);
      return;
    }
    // Вылет через срез выхлопной трубы / обратный выброс изо рта карбюратора.
    if (rn === FLOW_REGION_NONE && region === FLOW_REGION_EXHAUST && nx > getExhaustPipeBounds().exitX - 2) {
      enterPipeTracer(p);
      return;
    }
    if (rn === FLOW_REGION_NONE && region === FLOW_REGION_INTAKE && nx < getCarbSlideDownstreamX() + 2) {
      releaseTracerToAtmosphere(p, -1);
      return;
    }
    if (isFacePassable(region, rn)) {
      p.x = nx;
      p.y = ny;
      region = rn;
    } else if (isFacePassable(region, getFlowRegionAt(nx, p.y))) {
      p.x = nx;
      region = getFlowRegionAt(nx, p.y);
    } else if (isFacePassable(region, getFlowRegionAt(p.x, ny))) {
      p.y = ny;
      region = getFlowRegionAt(p.x, ny);
    } else {
      break;
    }
  }
  p.flowRegion = region;
}

/**
 * Газ сам заполняет весь объём: давление внутри области выравнивается почти мгновенно.
 * Частицы, оказавшиеся гуще среднего для своей области, расталкиваются до среднего шага
 * (средний шаг = √(площадь области / число частиц), т.е. сжатый газ остаётся плотным).
 */
function relaxTracerDensity() {
  const spacing = [0, 0, 0, 0, 0];
  const counts = [0, 0, 0, 0, 0];
  for (const p of mixtureParticles) if (!p.free && !p.inPipe && p.flowRegion) counts[p.flowRegion] += 1;
  for (let r = 1; r <= 4; r += 1) {
    const area = flowField.regionCells[r].length * flowField.cell * flowField.cell;
    spacing[r] = counts[r] > 0 ? 0.8 * Math.sqrt(area / counts[r]) : 0;
  }
  const h = 16;
  const grid = new Map();
  for (let i = 0; i < mixtureParticles.length; i += 1) {
    const p = mixtureParticles[i];
    if (p.free || p.inPipe || !p.flowRegion) continue;
    const key = (Math.floor(p.x / h) + 1024) * 4096 + (Math.floor(p.y / h) + 1024);
    let list = grid.get(key);
    if (!list) grid.set(key, (list = []));
    list.push(p);
  }
  for (const p of mixtureParticles) {
    if (p.free || p.inPipe || !p.flowRegion) continue;
    const d0 = Math.min(h, spacing[p.flowRegion]);
    if (d0 <= 0.5) continue;
    const gx = Math.floor(p.x / h);
    const gy = Math.floor(p.y / h);
    let dx = 0;
    let dy = 0;
    for (let oy = -1; oy <= 1; oy += 1) {
      for (let ox = -1; ox <= 1; ox += 1) {
        const list = grid.get((gx + ox + 1024) * 4096 + (gy + oy + 1024));
        if (!list) continue;
        for (const q of list) {
          if (q === p || q.flowRegion !== p.flowRegion) continue;
          const ex = p.x - q.x;
          const ey = p.y - q.y;
          const d2 = ex * ex + ey * ey;
          if (d2 >= d0 * d0) continue;
          const d = Math.sqrt(d2) || 0.01;
          const push = (d0 - d) / d0;
          dx += (d2 > 1e-4 ? ex / d : Math.random() - 0.5) * push;
          dy += (d2 > 1e-4 ? ey / d : Math.random() - 0.5) * push;
        }
      }
    }
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const step = Math.min(3, len * 1.2);
    const nx = p.x + (dx / len) * step;
    const ny = p.y + (dy / len) * step;
    if (getFlowRegionAt(nx, ny) === p.flowRegion) {
      p.x = nx;
      p.y = ny;
    }
  }
}

/** Замена старого движения смеси: перенос полем течения + сверка с массой газа. */
function updateMixtureParticles(dt, angleDeg) {
  void angleDeg;
  // Рисование физику не создаёт: только предварительная модель (её пересоздаст первый тик).
  if (!REG.gasModel.initialized) prepareGasModel();
  const simDt = REG.gasModel.frame.dt || dt;
  const realDt = simDt / Math.max(0.01, REG.getTimeScale());
  const pistonY = getPistonY();
  for (let i = mixtureParticles.length - 1; i >= 0; i -= 1) {
    const p = mixtureParticles[i];
    normalizeParticleSpecies(p);
    if (p.burnFlashTtl > 0) {
      p.burnFlashLife = (p.burnFlashLife || 0) + realDt;
      if (p.burnFlashLife >= p.burnFlashTtl) {
        p.burnFlashLife = 0;
        p.burnFlashTtl = 0;
      }
    }
    if (p.free) {
      // В атмосфере: летит по инерции, тормозится, рассеивается.
      p.life += realDt;
      p.vx *= Math.exp(-3.5 * realDt);
      p.vy *= Math.exp(-3.5 * realDt);
      p.x += p.vx * realDt;
      p.y += p.vy * realDt + (Math.random() - 0.5) * 0.6;
      if (p.species === PARTICLE_SPECIES.EXHAUST && p.gasT !== undefined) {
        p.gasT = T_AMB + (p.gasT - T_AMB) * Math.exp(-realDt / EXHAUST_FREE_TAU);
      }
      if (p.life > p.ttl) mixtureParticles.splice(i, 1);
      continue;
    }
    if (p.inPipe) {
      if (!advectPipeTracer(p, simDt, realDt)) mixtureParticles.splice(i, 1);
      continue;
    }
    const r = getFlowRegionAt(p.x, p.y);
    if (r === FLOW_REGION_NONE) {
      pushParticleOutOfSolid(p, pistonY);
      const r2 = getFlowRegionAt(p.x, p.y);
      if (r2 === FLOW_REGION_NONE) {
        // Застряла в стенке (например, окно закрылось) — ставим в ближайшую клетку своей области.
        const list = flowField.regionCells[p.flowRegion || FLOW_REGION_CRANK];
        if (!list || !list.length) {
          mixtureParticles.splice(i, 1);
          continue;
        }
        let best = list[0];
        let bestD = Infinity;
        for (const idx of list) {
          const c = randomPointInCell(idx);
          const d = (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
          if (d < bestD) { bestD = d; best = idx; }
        }
        const c = randomPointInCell(best);
        p.x = c.x;
        p.y = c.y;
      }
      p.flowRegion = getFlowRegionAt(p.x, p.y);
    } else {
      p.flowRegion = r;
    }
    advectTracer(p, simDt, realDt);
    if (p.species === PARTICLE_SPECIES.EXHAUST && p.flowRegion) {
      const T = getRegionGasT(p.flowRegion);
      p.gasT = p.gasT === undefined ? T : T + (p.gasT - T) * Math.exp(-simDt / EXHAUST_TRACER_TAU);
    }
    p.zone = ["none", "intake", "crankcase", "cylinder", "exhaust"][p.flowRegion] || "crankcase";
  }
  relaxTracerDensity();
  reconcileTracers();
  reconcilePipeTracers();
}

// ───────────────────── частицы в резонаторе ─────────────────────

const pipeTracerTmp = {};

function isPipeTracerModelReady() {
  // Снятый резонатор: частиц в трубе нет, выхлоп вылетает из фланца.
  if (typeof REG.exhaustPipe !== "undefined" && REG.exhaustPipe.removed) return false;
  return typeof REG.exhaustPipe !== "undefined" && REG.exhaustPipe.initialized && typeof REG.getExhaustPipePoint === "function";
}

/** Частица уходит из канала выпуска через фланец в трубу. */
function enterPipeTracer(p) {
  // Резонатор снят: выхлоп бьёт прямо из фланца цилиндра.
  if (!isPipeTracerModelReady() || (typeof REG.isExhaustPipeRemoved === "function" && REG.isExhaustPipeRemoved())) {
    releaseTracerToAtmosphere(p, 1);
    return;
  }
  const pipe = getExhaustPipeBounds();
  p.inPipe = true;
  p.flowRegion = FLOW_REGION_NONE;
  p.ps = Math.random() * 6;
  // Поперёк трубы — как стояла по высоте выхода канала.
  const t = (p.y - pipe.top) / Math.max(1, pipe.bottom - pipe.top);
  p.lat = Math.max(-0.85, Math.min(0.85, (t - 0.5) * 1.7));
  placePipeTracer(p);
}

function placePipeTracer(p) {
  const pt = REG.getExhaustPipePoint(p.ps, p.lat, pipeTracerTmp);
  p.x = pt.x;
  p.y = pt.y;
  return pt;
}

/** Номер ячейки 1D-модели по расстоянию от фланца, мм. */
function getPipeCellIndexAt(sMm) {
  const P = REG.exhaustPipe;
  return Math.max(P.nDuct, Math.min(P.n - 1, P.nDuct + Math.floor(sMm / (P.dx * 1000))));
}

/** Перенос по оси трубы. false — частицу убрать. */
function advectPipeTracer(p, simDt, realDt) {
  if (!isPipeTracerModelReady()) return false;
  const P = REG.exhaustPipe;
  const i = getPipeCellIndexAt(p.ps);
  const u = getExhaustPipeFrameVelocity(i);
  let ds = u * 1000 * simDt;
  ds = Math.max(-PIPE_TRACER_MAX_MOVE_MM, Math.min(PIPE_TRACER_MAX_MOVE_MM, ds));
  const T = getExhaustPipeCell(i).T;
  // Турбулентное перемешивание: блуждание вдоль и поперёк оси (∝ √T, как в двигателе).
  const jit = 4 * Math.sqrt(T / T_AMB) * Math.sqrt(realDt);
  p.ps += ds + (Math.random() - 0.5) * jit;
  p.lat = Math.max(-0.85, Math.min(0.85, p.lat + (Math.random() - 0.5) * 0.5 * jit / 10));
  const L = P.length * 1000;
  if (p.ps < 0) {
    // Обратная волна заносит газ из трубы в канал выпуска.
    const pipe = getExhaustPipeBounds();
    p.inPipe = false;
    p.x = pipe.exitX - 3 - Math.random() * 6;
    p.y = pipe.top + (0.5 + 0.5 * p.lat) * (pipe.bottom - pipe.top);
    p.flowRegion = FLOW_REGION_EXHAUST;
    return true;
  }
  if (p.ps > L) {
    // Газ, вышедший из стингера, рисует шлейф (exhaust-smoke.js) по реальному расходу на срезе.
    return false;
  }
  placePipeTracer(p);
  const c = getExhaustPipeCell(i);
  if (p.species === PARTICLE_SPECIES.EXHAUST) {
    p.gasT = p.gasT === undefined ? c.T : c.T + (p.gasT - c.T) * Math.exp(-simDt / EXHAUST_TRACER_TAU);
  } else if (c.ya > 1e-6) {
    const phi = Math.max(0, (REG.AFR_STOICH * c.yf) / c.ya);
    p.mixPhi = p.mixPhi === undefined ? phi : p.mixPhi + (phi - p.mixPhi) * 0.25;
  }
  p.vx = (u / REG.gasModel.mPerPx) * pipeTracerTmp.tx;
  p.zone = "exhaust";
  return true;
}

/**
 * Сверка частиц в трубе по участкам (PIPE_TRACER_BIN ячеек): число частиц каждого компонента
 * = плотность компонента × нарисованная площадь участка × тот же коэффициент, что в двигателе.
 * Лишние уходят, недостающие появляются у границы участка, откуда течёт газ.
 */
function reconcilePipeTracers() {
  if (!isPipeTracerModelReady()) return;
  const P = REG.exhaustPipe;
  const k = getParticlesPerDensityArea() * PIPE_TRACER_DENSITY_SCALE;
  const dxMm = P.dx * 1000;
  const pxPerMm = REG.getExhaustPxPerMm();
  const nBins = Math.ceil((P.n - P.nDuct) / PIPE_TRACER_BIN);
  const lists = [];
  for (let b = 0; b < nBins; b += 1) lists.push({ O: [], F: [], E: [] });
  for (const p of mixtureParticles) {
    if (!p.inPipe) continue;
    const b = Math.max(0, Math.min(nBins - 1, Math.floor(p.ps / (dxMm * PIPE_TRACER_BIN))));
    lists[b][p.species].push(p);
  }
  const removeSet = new Set();
  const simplified = Boolean(simplifiedPhysicsInput && simplifiedPhysicsInput.checked);
  let pipeCount = 0;
  for (const l of lists) pipeCount += l.O.length + l.F.length + l.E.length;
  const pipeMax = simplified ? PIPE_TRACER_MAX_SIMPLIFIED : PIPE_TRACER_MAX;
  for (let b = 0; b < nBins; b += 1) {
    const iA = P.nDuct + b * PIPE_TRACER_BIN;
    const iB = Math.min(P.n, iA + PIPE_TRACER_BIN);
    let V = 0, ma = 0, mf = 0, mb = 0, areaPx = 0;
    for (let i = iA; i < iB; i += 1) {
      const r = P.rho[i];
      const vc = P.Vc[i];
      V += vc;
      ma += P.ra[i] * vc;
      mf += P.rf[i] * vc;
      mb += (r - P.ra[i] - P.rf[i]) * vc;
      areaPx += P.Dc[i] * 1000 * pxPerMm * dxMm * pxPerMm;
    }
    const kb = (k * areaPx) / Math.max(1e-12, V);
    const target = { O: Math.round(ma * kb), F: Math.round(mf * kb), E: Math.round(Math.max(0, mb) * kb) };
    const s0 = (iA - P.nDuct) * dxMm;
    const s1 = (iB - P.nDuct) * dxMm;
    const u = getExhaustPipeFrameVelocity(Math.floor(0.5 * (iA + iB)));
    // Газ за кадр смещается заметно (замедленное время) — новые частицы входят с той стороны,
    // откуда течёт газ; иначе (реальное время, сверка поправляет дрейф) — по всему участку.
    const frameShift = Math.abs(u) * 1000 * (REG.gasModel.frame.dt || 0);
    const fromEdge = frameShift > 0.15 * (s1 - s0);
    for (const sp of ["O", "F", "E"]) {
      const list = lists[b][sp];
      const diff = list.length - target[sp];
      if (diff > 0) {
        // Лишние — те, что ближе к краю, куда уходит газ.
        list.sort((p1, p2) => (u >= 0 ? p2.ps - p1.ps : p1.ps - p2.ps));
        for (let j = 0; j < diff; j += 1) removeSet.add(list[j]);
      } else if (diff < 0) {
        for (let j = 0; j < -diff && pipeCount < pipeMax; j += 1) {
          pipeCount += 1;
          const species = sp === "O" ? PARTICLE_SPECIES.OXYGEN : sp === "F" ? PARTICLE_SPECIES.FUEL : PARTICLE_SPECIES.EXHAUST;
          const np = createGasParticle(species, 0, 0, 0, 0, mixtureParticleRadius, Infinity, "gray");
          np.jitterSeed = Math.random() * 1000;
          np.inPipe = true;
          np.flowRegion = FLOW_REGION_NONE;
          // Появляется у входной (по течению) границы участка, при стоячем газе — где угодно.
          const sNew = fromEdge
            ? (u > 0 ? s0 : s1) + (u > 0 ? 1 : -1) * Math.random() * Math.min(s1 - s0, frameShift)
            : s0 + Math.random() * (s1 - s0);
          np.ps = Math.max(0, Math.min(P.length * 1000, sNew));
          np.lat = (Math.random() * 2 - 1) * 0.85;
          if (species === PARTICLE_SPECIES.EXHAUST) np.gasT = getExhaustPipeCell(iA).T;
          placePipeTracer(np);
          mixtureParticles.push(np);
        }
      }
    }
  }
  if (removeSet.size) {
    for (let i = mixtureParticles.length - 1; i >= 0; i -= 1) {
      if (removeSet.has(mixtureParticles[i])) mixtureParticles.splice(i, 1);
    }
  }
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.flowField = flowField;

Object.defineProperty(REG, "flowField", { value: flowField, writable: false, configurable: true, enumerable: true });

export { EXHAUST_FLAME_T, EXHAUST_FREE_TAU, EXHAUST_TRACER_TAU, FLOW_REGION_CRANK, FLOW_REGION_CYL, FLOW_REGION_EXHAUST, FLOW_REGION_INTAKE, FLOW_REGION_NONE, FLOW_SOLVER_ITERATIONS, FLOW_SOR_OMEGA, FLOW_STATIC_GRAY, FLOW_STATIC_NONE, FLOW_STATIC_PIPE, FLOW_STATIC_RUNNER, PARTICLE_FREE_TTL, PARTICLE_MAX_MOVE_PER_FRAME, PARTICLE_TARGET_COUNT, PARTICLE_TARGET_COUNT_SIMPLIFIED, PIPE_TRACER_BIN, PIPE_TRACER_DENSITY_SCALE, PIPE_TRACER_MAX, PIPE_TRACER_MAX_MOVE_MM, PIPE_TRACER_MAX_SIMPLIFIED, PORT_PAIRS, advectPipeTracer, advectTracer, applyPortFluxes, buildFlowBoundaryConditions, classifyFlowRegionAt, collectSideTransferCells, ensureFlowFieldGrid, enterPipeTracer, flowField, getExhaustPipeBounds, getFlowCellIndex, getFlowRegionAt, getIntakeRunnerBounds, getParticlesPerDensityArea, getPipeCellIndexAt, getPortCentroid, getRegionGasT, getRegionPortFlows, getSinkPoint, getSinkPort, getSparkPlugPoint, isAssemblyVentFace, isFacePassable, isPipeTracerModelReady, isThroughAssemblyVent, pickSpawnPoint, pipeTracerTmp, placePipeTracer, pushParticleOutOfSolid, randomPointInCell, rebuildFlowRegions, rebuildFlowStaticClasses, reconcilePipeTracers, reconcileTracers, relaxTracerDensity, releaseTracerThroughVent, releaseTracerToAtmosphere, sampleFlowVelocity, sampleTracerVelocity, sampleTumbleVelocity, setFaceOutVelocity, solveFlowPotential, spawnTracer, updateMixtureParticles, updatePressureField, updatePressureVisualization, updateScavengeTumble };
