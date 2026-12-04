import { REG } from "../../engine-core/registry.ts";
import { canvas, combustionAudioQueue, ctx, getCrankcaseGasLeftBoundaryX, isMobileDevice, kickStarterBaseGeom, mixtureParticles, setUnifiedGrayPath } from "../core.js";
import { applyExhaustDuctGeometry, getTubeOutline } from "../geometry/section-geometry.js";
import { drawBackground, drawEngine, drawReedValve } from "../render/section-render.js";
import { setStatText } from "../../ui/hud/stats.ts";
import { drawCarburetor } from "../render/carburetor-render.js";
import { getPistonKinematics, getScavengeSpec } from "../../engine-core/two-stroke/gas-model.js";
import { EXHAUST_PIPE_DEFAULT_PROFILE, EXHAUST_PIPE_LIMITS, EXHAUST_PIPE_PROFILES, cloneExhaustPipeProfile, getExhaustPipeProfileSummary, normalizeExhaustPipeProfile, saveExhaustPipeProfile, setExhaustPipeProfile, syncExhaustPipeFlangeDiameter } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { engine, engineGeom, kickStarter, refreshChamberCornerRadii } from "../../engine-core/two-stroke/engine-state.ts";
import { getPassThroughOpenings, getPistonY, getTransferPortLayout, getTransferWindowBounds } from "../../engine-core/two-stroke/engine-geometry.ts";
import { cloneRawGeometry, geoEditor, isGeometryEditorActive } from "./editor-state.js";
import { EngineModel } from "../../engine-core/geometry/engine-model.js";
import { riderControls } from "../../ui/input/rider-input.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).

REG.handleGeometryEditorPointerDown = handleGeometryEditorPointerDown;
REG.handleGeometryEditorPointerMove = handleGeometryEditorPointerMove;
REG.handleGeometryEditorPointerUp = handleGeometryEditorPointerUp;

/**
 * Редактор геометрии двигателя: режим, в котором двигатель остановлен, а на рисунке
 * появляются точки (головка, диаметр, ход, шатун, окна, перепускной канал, картер, впуск).
 * Точки двигают параметры "сырой" геометрии (без сдвига ENGINE_SHIFT_X); после каждого
 * сдвига engineGeom пересобирается на месте (EngineModel.rebuildEngineGeometry), так что
 * рисунок, кубатура и фазы обновляются сразу. "Сохранить" пишет геометрию в localStorage
 * и перезапускает физику под новую геометрию.
 *
 * Здесь же редактируется профиль резонатора (EXHAUST_PIPE_PROFILES.expansion): точки на трубе
 * тянутся вдоль трубы (положение стыка конусов) и поперёк (диаметр), а в панели есть таблица.
 */

const GEO_HANDLE_RADIUS = 7;
const GEO_HANDLE_HIT_RADIUS = 14;


const PIPE_HANDLE_COLOR = "#ff9a3c";


// ───────────── точки ─────────────

function getBoreFrame() {
  const boreX = engineGeom.cylinderX + 16;
  const boreY = engineGeom.cylinderY + 18;
  const boreW = engineGeom.cylinderW - 32;
  const boreH = engineGeom.cylinderH - 56;
  return { boreX, boreY, boreW, boreH, rightWallX: boreX + boreW };
}

/** Конец головки перепускного канала (в "сырых" координатах) — как в buildPurgePath. */
function getRawPurgeHeadEnd(r) {
  const dx = r.purgeHeadX - r.purgeBendX;
  const dy = r.purgeHeadY - r.purgeBendY;
  const len = Math.hypot(dx, dy) || 1;
  const headLen = Math.max(1, r.purgeHeadLen ?? len);
  return { x: r.purgeBendX + (dx / len) * headLen, y: r.purgeBendY + (dy / len) * headLen };
}

function setRawPurgeHead(r, bend, head) {
  r.purgeBendX = bend.x;
  r.purgeBendY = bend.y;
  r.purgeHeadX = head.x;
  r.purgeHeadY = head.y;
  r.purgeHeadLen = Math.max(4, Math.hypot(head.x - bend.x, head.y - bend.y));
}

/**
 * Каждая точка: где она на холсте (по текущему engineGeom) и как сдвиг мыши (dx, dy)
 * от начала перетаскивания меняет геометрию r (копию исходной s).
 */
const GEO_HANDLES = [
  {
    id: "head",
    label: "Головка цилиндра (объём камеры сгорания)",
    color: "#ff8f6b",
    pos() {
      const b = getBoreFrame();
      return { x: b.boreX + b.boreW * 0.22, y: b.boreY };
    },
    apply(r, s, dx, dy) {
      // Низ цилиндра и окна остаются на месте, двигается только головка.
      r.cylinderY = s.cylinderY + dy;
      r.cylinderH = s.cylinderH - dy;
      r.rightSpurOffsetY = s.rightSpurOffsetY - dy;
      r.spurOffsetY = s.spurOffsetY - dy / 2;
    }
  },
  {
    id: "bore",
    label: "Диаметр цилиндра",
    color: "#ffd166",
    pos() {
      const b = getBoreFrame();
      return { x: b.rightWallX, y: b.boreY + b.boreH - 14 };
    },
    apply(r, s, dx) {
      // Цилиндр расширяется симметрично относительно оси шатуна, перепуск — вместе с левой стенкой.
      r.cylinderW = s.cylinderW + 2 * dx;
      r.cylinderX = s.cylinderX - dx;
      r.purgeEntryX = s.purgeEntryX - dx;
      r.purgeBendX = s.purgeBendX - dx;
      r.purgeHeadX = s.purgeHeadX - dx;
    }
  },
  {
    id: "stroke",
    label: "Ход поршня (радиус кривошипа)",
    color: "#7fc1ff",
    pos() {
      return { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy - engineGeom.crankRadius };
    },
    apply(r, s, dx, dy) {
      r.crankRadius = s.crankRadius - dy;
    }
  },
  {
    id: "rod",
    label: "Длина шатуна (высота поршня)",
    color: "#c9d5e9",
    pos() {
      const rodX = engineGeom.cylinderX + engineGeom.cylinderW * 0.5 + (engineGeom.rodXOffset ?? 0);
      return { x: rodX, y: getPistonY() + (engineGeom.pistonPinH ?? engineGeom.pistonHeight * 0.5) };
    },
    apply(r, s, dx, dy) {
      r.rodLength = s.rodLength - dy;
    }
  },
  {
    id: "exTop",
    label: "Верх выпускного окна (начало выпуска)",
    color: "#ff6b6b",
    pos() {
      const ex = getPassThroughOpenings().exhaust;
      const b = getBoreFrame();
      return { x: b.rightWallX + Math.min(26, (ex.x - b.rightWallX) * 0.35), y: ex.y1 };
    },
    apply(r, s, dx, dy) {
      r.rightSpurH = s.rightSpurH - dy;
      r.rightSpurOffsetY = s.rightSpurOffsetY + dy / 2;
    }
  },
  {
    id: "exBottom",
    label: "Низ выпускного окна",
    color: "#ff6b6b",
    pos() {
      const ex = getPassThroughOpenings().exhaust;
      const b = getBoreFrame();
      return { x: b.rightWallX + Math.min(26, (ex.x - b.rightWallX) * 0.35), y: ex.y2 };
    },
    apply(r, s, dx, dy) {
      r.rightSpurH = s.rightSpurH + dy;
      r.rightSpurOffsetY = s.rightSpurOffsetY + dy / 2;
    }
  },
  {
    id: "exLen",
    label: "Длина выпускного патрубка",
    color: "#ff9f6b",
    pos() {
      const ex = getPassThroughOpenings().exhaust;
      return { x: ex.x, y: (ex.outY1 + ex.outY2) * 0.5 };
    },
    apply(r, s, dx) {
      r.rightSpurW = s.rightSpurW + dx;
    }
  },
  {
    id: "exFlare",
    label: "Канал выпуска: расширение к фланцу (вверх и вниз)",
    color: "#ffb36b",
    pos() {
      const ex = getPassThroughOpenings().exhaust;
      return { x: ex.x - 12, y: ex.outY2 };
    },
    apply(r, s, dx, dy) {
      r.exhaustFlare = Math.max(0, Math.round((s.exhaustFlare ?? 16) + 2 * dy));
    }
  },
  {
    id: "trTop",
    label: "Верх перепускных окон (все вместе: бустер, A и B)",
    color: "#6be3a1",
    pos() {
      const tr = getTransferWindowBounds();
      return { x: getBoreFrame().boreX, y: tr.top };
    },
    apply(r, s, dx, dy) {
      r.spurGapY = s.spurGapY - dy;
      r.spurOffsetY = s.spurOffsetY + dy / 2;
    }
  },
  {
    id: "trBottom",
    label: "Низ перепускного окна",
    color: "#6be3a1",
    pos() {
      const tr = getTransferWindowBounds();
      return { x: getBoreFrame().boreX, y: tr.bottom };
    },
    apply(r, s, dx, dy) {
      r.spurGapY = s.spurGapY + dy;
      r.spurOffsetY = s.spurOffsetY + dy / 2;
    }
  },
  {
    id: "trEntry",
    label: "Перепускной канал: вход из картера",
    color: "#a0f0c4",
    pos() {
      const p = engineGeom.purgePath[0];
      return { x: p.x, y: p.y };
    },
    apply(r, s, dx, dy) {
      r.purgeEntryX = s.purgeEntryX + dx;
      r.purgeEntryY = s.purgeEntryY + dy;
    }
  },
  {
    id: "trBend",
    label: "Перепускной канал: изгиб",
    color: "#a0f0c4",
    pos() {
      const p = engineGeom.purgePath[2];
      return { x: p.x, y: p.y };
    },
    apply(r, s, dx, dy) {
      // Конец канала у окна остаётся на месте.
      const head = getRawPurgeHeadEnd(s);
      setRawPurgeHead(r, { x: s.purgeBendX + dx, y: s.purgeBendY + dy }, head);
    }
  },
  {
    id: "trHead",
    label: "Перепускной канал: выход к окну",
    color: "#a0f0c4",
    pos() {
      const p = engineGeom.purgePath[engineGeom.purgePath.length - 1];
      return { x: p.x, y: p.y };
    },
    apply(r, s, dx, dy) {
      const head = getRawPurgeHeadEnd(s);
      setRawPurgeHead(r, { x: s.purgeBendX, y: s.purgeBendY }, { x: head.x + dx, y: head.y + dy });
    }
  },
  {
    id: "crankcase",
    label: "Радиус картера",
    color: "#b39cff",
    pos() {
      return { x: engineGeom.crankcaseCx, y: engineGeom.crankcaseCy + engineGeom.crankcaseRy + 6 };
    },
    apply(r, s, dx, dy) {
      r.crankcaseRx = s.crankcaseRx + dy;
      r.crankcaseRy = s.crankcaseRy + dy;
    }
  },
  {
    id: "inTop",
    label: "Впуск: верхняя стенка",
    color: "#ffe08a",
    pos() {
      return { x: engineGeom.intakeRight - 8, y: engineGeom.intakeTop };
    },
    apply(r, s, dx, dy) {
      r.intakeH = s.intakeH - dy;
      r.intakeOffsetY = s.intakeOffsetY + dy / 2;
    }
  },
  {
    id: "inBottom",
    label: "Впуск: нижняя стенка",
    color: "#ffe08a",
    pos() {
      return { x: engineGeom.intakeRight - 8, y: engineGeom.intakeBottom };
    },
    apply(r, s, dx, dy) {
      r.intakeH = s.intakeH + dy;
      r.intakeOffsetY = s.intakeOffsetY + dy / 2;
    }
  }
];

// ───────────── точки резонатора ─────────────

/** Точка профиля на наружной стенке трубы и направления вдоль/поперёк трубы. */
function getPipeHandleFrame(i) {
  const pts = geoEditor.pipe || EXHAUST_PIPE_PROFILES.expansion;
  const p = pts[i];
  const c = REG.getExhaustPipePoint(p.s, 0, {});
  const r = 0.5 * p.d * REG.getExhaustPxPerMm();
  // Сторона «справа» по ходу газа — наружная (под днищем это низ трубы).
  const nx = c.ty;
  const ny = -c.tx;
  return { x: c.x + nx * r, y: c.y + ny * r, tx: c.tx, ty: c.ty, nx, ny };
}

function getPipeHandles() {
  if (!geoEditor.active || !geoEditor.pipe) return [];
  const pts = geoEditor.pipe;
  const last = pts.length - 1;
  // Первая точка (у фланца) не редактируется: её диаметр — выход канала выпуска в цилиндре.
  return pts.map((p, i) => ({
    id: `pipe${i}`,
    pipe: true,
    index: i,
    color: PIPE_HANDLE_COLOR,
    label: i === last
        ? `Резонатор: срез стингера — ${p.s.toFixed(0)} мм от фланца, Ø${p.d.toFixed(0)} мм`
        : `Резонатор: точка ${i + 1} — ${p.s.toFixed(0)} мм от фланца, Ø${p.d.toFixed(0)} мм`,
    pos() {
      return getPipeHandleFrame(i);
    }
  })).slice(1);
}

function getAllGeometryHandles() {
  return GEO_HANDLES.concat(getPipeHandles());
}

/** Сдвиг мыши (dx, dy) от захвата → новый профиль. */
function applyPipeHandleDrag(i, start, dx, dy, frame) {
  const L = EXHAUST_PIPE_LIMITS;
  const k = REG.getExhaustPxPerMm();
  const pts = cloneExhaustPipeProfile(start);
  const ds = (dx * frame.tx + dy * frame.ty) / k;
  const dr = (dx * frame.nx + dy * frame.ny) / k;
  const p = pts[i];
  p.d = Math.round(Math.min(L.dMax, Math.max(L.dMin, start[i].d + 2 * dr)));
  if (i > 0) {
    const lo = pts[i - 1].s + L.segMin;
    const hi = i < pts.length - 1 ? pts[i + 1].s - L.segMin : L.lenMax;
    p.s = Math.round(Math.min(hi, Math.max(lo, start[i].s + ds)));
  }
  return pts;
}

/** Поставить редактируемый профиль: и в рисунок, и в физику (она пересоздаст трубу при выходе). */
function setEditorPipeProfile(pts) {
  const norm = normalizeExhaustPipeProfile(pts);
  if (!norm) return false;
  geoEditor.pipe = setExhaustPipeProfile(norm);
  return true;
}

/**
 * Поставить профиль, если резонатор остаётся в пределах поля; иначе вернуть прежний.
 * (Нарушение, которое было до начала перетаскивания, не блокируем.)
 */
function trySetEditorPipeProfile(pts) {
  const prev = cloneExhaustPipeProfile(geoEditor.pipe);
  const baseline = geoEditor.dragId ? geoEditor.dragBaselineProblem : getSceneFieldProblem();
  if (!setEditorPipeProfile(pts)) return false;
  const problem = getSceneFieldProblem();
  if (problem && problem !== baseline) {
    setEditorPipeProfile(prev);
    geoEditor.lastError = problem;
    return false;
  }
  geoEditor.lastError = problem;
  return true;
}

function addPipeProfilePoint() {
  if (!geoEditor.active) return;
  const pts = cloneExhaustPipeProfile(geoEditor.pipe);
  if (pts.length >= EXHAUST_PIPE_LIMITS.maxPoints) return;
  // Делим пополам самый длинный участок.
  let best = 1;
  for (let i = 2; i < pts.length; i += 1) if (pts[i].s - pts[i - 1].s > pts[best].s - pts[best - 1].s) best = i;
  const a = pts[best - 1];
  const b = pts[best];
  pts.splice(best, 0, { s: Math.round(0.5 * (a.s + b.s)), d: Math.round(0.5 * (a.d + b.d)) });
  setEditorPipeProfile(pts);
  renderPipeProfileTable(true);
  updateGeometryInfo();
}

function removePipeProfilePoint(i) {
  if (!geoEditor.active) return;
  const pts = cloneExhaustPipeProfile(geoEditor.pipe);
  if (i <= 0 || i >= pts.length - 1 || pts.length <= 2) return;
  pts.splice(i, 1);
  setEditorPipeProfile(pts);
  renderPipeProfileTable(true);
  updateGeometryInfo();
}

function restoreDefaultPipeInEditor() {
  if (!geoEditor.active) return;
  setEditorPipeProfile(EXHAUST_PIPE_DEFAULT_PROFILE);
  renderPipeProfileTable(true);
  updateGeometryInfo();
}

/** Таблица точек профиля. rebuild — пересоздать строки (иначе только обновить числа). */
function renderPipeProfileTable(rebuild = false) {
  const table = document.getElementById("pipeProfileTable");
  if (!table || !geoEditor.pipe) return;
  const pts = geoEditor.pipe;
  const last = pts.length - 1;
  const rows = table.querySelectorAll("tbody tr");
  if (rebuild || rows.length !== pts.length) {
    const L = EXHAUST_PIPE_LIMITS;
    const body = pts.map((p, i) => {
      const name = i === 0 ? "фланец" : i === last ? "срез" : String(i + 1);
      const sCell = i === 0
        ? `<td class="pipe-fixed">0</td>`
        : `<td><input type="number" data-i="${i}" data-k="s" min="0" max="${L.lenMax}" step="1" value="${p.s}"></td>`;
      const dCell = i === 0
        ? `<td class="pipe-fixed" title="Диаметр выхода канала выпуска в цилиндре">${p.d.toFixed(0)} (канал)</td>`
        : `<td><input type="number" data-i="${i}" data-k="d" min="${L.dMin}" max="${L.dMax}" step="1" value="${p.d}"></td>`;
      const del = i > 0 && i < last && pts.length > 2
        ? `<button type="button" class="pipe-del" data-del="${i}" title="Удалить точку">×</button>`
        : "";
      return `<tr><td class="pipe-name">${name}</td>${sCell}${dCell}<td>${del}</td></tr>`;
    }).join("");
    table.innerHTML = `<thead><tr><th></th><th>от фланца, мм</th><th>Ø, мм</th><th></th></tr></thead><tbody>${body}</tbody>`;
    return;
  }
  const flangeCell = table.querySelector("tbody tr td.pipe-fixed + td.pipe-fixed");
  if (flangeCell) flangeCell.textContent = `${pts[0].d.toFixed(0)} (канал)`;
  for (const input of table.querySelectorAll("input[data-i]")) {
    if (document.activeElement === input) continue;
    const p = pts[Number(input.dataset.i)];
    if (!p) continue;
    const v = String(p[input.dataset.k]);
    if (input.value !== v) input.value = v;
  }
}

function onPipeProfileTableChange(event) {
  const input = event.target;
  if (!input || !input.dataset || input.dataset.i === undefined) return;
  const i = Number(input.dataset.i);
  const v = Number(input.value);
  const pts = cloneExhaustPipeProfile(geoEditor.pipe);
  if (!pts[i] || !Number.isFinite(v)) {
    renderPipeProfileTable(true);
    return;
  }
  const L = EXHAUST_PIPE_LIMITS;
  if (input.dataset.k === "d") pts[i].d = v;
  else {
    // Точка не перескакивает соседей: порядок стыков задаётся таблицей.
    const lo = pts[i - 1].s + L.segMin;
    const hi = i < pts.length - 1 ? pts[i + 1].s - L.segMin : L.lenMax;
    pts[i].s = Math.min(hi, Math.max(lo, v));
  }
  trySetEditorPipeProfile(pts);
  renderPipeProfileTable(true);
  updateGeometryInfo();
}

function updatePipeProfileInfo() {
  const el = document.getElementById("pipeProfileInfo");
  if (!el || !geoEditor.pipe) return;
  renderPipeProfileTable();
  const ductMm = (engineGeom.rightSpurW ?? 80) / REG.getExhaustPxPerMm();
  const t = getPortTimingSummary();
  const sum = getExhaustPipeProfileSummary(geoEditor.pipe, ductMm, t.exDeg);
  const lines = [
    `Длина от фланца: <b>${sum.lengthMm.toFixed(0)} мм</b> (+${ductMm.toFixed(0)} мм канала в цилиндре, у фланца Ø${geoEditor.pipe[0].d.toFixed(0)} мм — по выходу канала)`,
    `Объём трубы: ${(sum.volume * 1e6).toFixed(0)} см³, срез стингера Ø${sum.outletD.toFixed(0)} мм`,
    sum.diffuserMm !== null ? `Диффузор (волна разрежения): ≈${sum.diffuserMm.toFixed(0)} мм от фланца` : `Диффузора нет — волны разрежения почти не будет`,
    sum.reflectorMm !== null ? `Отражающий конус: ≈${sum.reflectorMm.toFixed(0)} мм от фланца` : `Отражающего конуса нет — запирающего импульса не будет`
  ];
  if (sum.tuneRpm) lines.push(`Настройка (оценка при газе ≈870 K): <b>≈${(Math.round(sum.tuneRpm / 100) * 100).toFixed(0)} об/мин</b>`);
  el.innerHTML = lines.join("<br>");
}

// ───────────── проверка и применение ─────────────

/** Проверка уже пересобранного engineGeom. Возвращает текст ошибки или "". */
function getGeometryProblem() {
  const g = engineGeom;
  const b = getBoreFrame();
  if (b.boreW < 70) return "слишком маленький диаметр цилиндра";
  if (b.boreW > 200) return "слишком большой диаметр цилиндра";
  if (b.boreH < 110) return "слишком короткий цилиндр";
  if (g.crankRadius < 25) return "слишком маленький ход";
  if (g.crankRadius > g.crankcaseRx - 12) return "кривошип не помещается в картер";
  if (g.crankcaseRx > 175) return "слишком большой картер";
  if (g.rodLength < g.crankRadius * 2 + 20) return "шатун слишком короткий для такого хода";
  if (g.pistonMinY - b.boreY < 3) return "поршень в ВМТ упирается в головку";
  const exHalf = g.rightSpurH * 0.5;
  if (g.rightSpurH < 8) return "выпускное окно слишком узкое";
  if (g.rightSpurOffsetY - exHalf < 2 || g.rightSpurOffsetY + exHalf > b.boreH - 2) return "выпускное окно выходит за пределы цилиндра";
  if (g.rightSpurW < 30 || g.rightSpurW > 220) return "длина выпускного патрубка вне диапазона";
  const exOut = getPassThroughOpenings().exhaust;
  if (exOut.outY2 > g.cylinderY + g.cylinderH - 30) return "дно канала выпуска уходит ниже цилиндра";
  if (exOut.outY1 < b.boreY) return "верх канала выпуска поднимается выше зеркала цилиндра";
  const chamberLeftY = b.boreY + Math.max(0, g.chamberLeftR ?? 0);
  const cylBottom = b.boreY + b.boreH;
  const baseCenter = (chamberLeftY + cylBottom) * 0.5;
  const trCenter = baseCenter + g.spurOffsetY;
  if (g.spurGapY < 6) return "перепускное окно слишком узкое";
  if (trCenter - g.spurGapY * 0.5 < chamberLeftY + 2 || trCenter + g.spurGapY * 0.5 > cylBottom - 2) return "перепускное окно выходит за пределы цилиндра";
  const trLayout = getTransferPortLayout();
  if (trLayout.gapDeg < 0) return "перепускные окна не помещаются по окружности цилиндра — сузьте A, B или бустер";
  const exTopY = getPassThroughOpenings().exhaust.y1;
  for (const p of trLayout.ports) {
    if (p.top <= exTopY + 1) return `окно ${p.key === "C" ? "бустера" : p.key} открывается раньше выпуска — газ из цилиндра ударит в картер`;
  }
  if (g.intakeH < 40) return "впуск слишком узкий";
  if (!Number.isFinite(getCrankcaseGasLeftBoundaryX(g.intakeTop - 2, 0))
    || !Number.isFinite(getCrankcaseGasLeftBoundaryX(g.intakeBottom + 18, 0))) return "впуск выходит за пределы картера";
  const entry = g.purgePath[0];
  const dEntry = Math.hypot(entry.x - g.crankcaseCx, entry.y - g.crankcaseCy);
  // По умолчанию вход стоит в стенке картера (≈ R + 13 px от центра); дальше — канал оторван.
  if (dEntry > g.crankcaseRx + 40) return "вход перепускного канала слишком далеко от картера";
  const purge = getPurgeChannelProblem(b);
  if (purge) return purge;
  return getSceneFieldProblem();
}

/** Пересекаются ли отрезки ab и cd (строго, без касания концами). */
function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * Перепускной канал: от картера вверх к изгибу и дальше к окну, без разворотов и петель.
 * Иначе стенки канала (контур со смещением на полуширину) перехлёстываются и канал
 * «заворачивается сам в себя».
 */
function getPurgeChannelProblem(b) {
  const g = engineGeom;
  const pp = g.purgePath;
  if (!pp || pp.length < 5) return "";
  const hw = Math.max(4, g.purgeHalfWidth ?? 16);
  const E = pp[0];
  const B = pp[2];
  const H = pp[pp.length - 1];
  const l1 = Math.hypot(B.x - E.x, B.y - E.y);
  const l2 = Math.hypot(H.x - B.x, H.y - B.y);
  if (l1 < 2.5 * hw) return "перепускной канал: участок от картера до изгиба слишком короткий";
  if (l2 < 2.25 * hw) return "перепускной канал: участок от изгиба до окна слишком короткий";
  if (B.y > E.y - 20) return "перепускной канал должен подниматься от картера к изгибу";
  if (H.y > B.y - 10) return "перепускной канал должен подниматься от изгиба к окну";
  const cosTurn = ((B.x - E.x) * (H.x - B.x) + (B.y - E.y) * (H.y - B.y)) / (l1 * l2);
  if (cosTurn < Math.cos((95 * Math.PI) / 180)) return "перепускной канал загнут слишком круто";
  if (H.x < b.boreX - 80) return "выход перепускного канала слишком далеко от окна";
  // Канал не заходит в картер (кроме входа) и в зеркало цилиндра.
  const gasR = g.crankcaseRx + 6;
  for (let i = 1; i < pp.length; i += 1) {
    const d = Math.hypot(pp[i].x - g.crankcaseCx, pp[i].y - g.crankcaseCy);
    if (d < gasR + (i >= 2 ? hw : 0)) return "перепускной канал заходит в картер";
  }
  const tube = getTubeOutline(pp, hw);
  if (!tube) return "";
  const cylBottom = b.boreY + b.boreH;
  for (const side of [tube.left, tube.right]) {
    for (let i = 0; i < side.length; i += 2) {
      if (side[i + 1] <= cylBottom && side[i] > b.boreX + 2) return "перепускной канал заходит в цилиндр";
    }
  }
  // Контур канала вместе с окном — простой многоугольник (стенки не перехлёстываются).
  const tr = getTransferWindowBounds();
  const poly = [];
  for (let i = 0; i < tube.right.length; i += 2) poly.push(tube.right[i], tube.right[i + 1]);
  poly.push(b.boreX, tr.top, b.boreX, tr.bottom);
  for (let i = tube.left.length - 2; i >= 0; i -= 2) poly.push(tube.left[i], tube.left[i + 1]);
  const n = poly.length / 2;
  for (let i = 0; i < n; i += 1) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j += 1) {
      const j2 = (j + 1) % n;
      if (j2 === i) continue;
      if (segmentsCross(poly[2 * i], poly[2 * i + 1], poly[2 * i2], poly[2 * i2 + 1],
        poly[2 * j], poly[2 * j + 1], poly[2 * j2], poly[2 * j2 + 1])) return "стенки перепускного канала перехлёстываются";
    }
  }
  return "";
}

/**
 * Точки сцены, которые двигает редактор (цилиндр с головкой и рёбрами, картер, перепуск,
 * впуск, резонатор), в координатах разреза. pipe — точки трубы помечены отдельно.
 */
function collectEditableScenePoints() {
  const g = engineGeom;
  const engine = [];
  const pipe = [];
  const gx = g.cylinderX;
  const gy = g.cylinderY;
  engine.push({ x: gx - 40, y: gy - 50 }, { x: gx + g.cylinderW + 40, y: gy - 50 },
    { x: gx - 40, y: gy + g.cylinderH }, { x: gx + g.cylinderW + 40, y: gy + g.cylinderH });
  const rCase = g.crankcaseRx + 30;
  for (let i = 0; i < 24; i += 1) {
    const a = (i / 24) * Math.PI * 2;
    engine.push({ x: g.crankcaseCx + Math.cos(a) * rCase, y: g.crankcaseCy + Math.sin(a) * rCase });
  }
  const hw = (g.purgeHalfWidth ?? 16) + 8;
  for (const pt of g.purgePath || []) engine.push({ x: pt.x - hw, y: pt.y - hw }, { x: pt.x + hw, y: pt.y + hw });
  if (Number.isFinite(g.intakeTop)) engine.push({ x: g.intakeRight, y: g.intakeTop - 10 }, { x: g.intakeRight, y: g.intakeBottom + 10 });
  if (typeof REG.buildExhaustPipeRoute === "function") {
    const R = REG.buildExhaustPipeRoute();
    const k = REG.getExhaustPxPerMm();
    for (let i = 0; i < R.n; i += 2) {
      const r = (0.5 * REG.getExhaustPipeDiameterAt(R.s[i], "expansion") + REG.EXHAUST_PIPE_WALL_MM + 2) * k;
      pipe.push({ x: R.x[i] - R.ty[i] * r, y: R.y[i] + R.tx[i] * r }, { x: R.x[i] + R.ty[i] * r, y: R.y[i] - R.tx[i] * r });
    }
    const j = R.n - 1;
    if (j >= 0) pipe.push({ x: R.x[j], y: R.y[j] });
  }
  return { engine, pipe };
}

/**
 * Всё редактируемое должно оставаться в пределах поля (холста), по которому листают и зумят
 * сцену: и на разрезе в редакторе, и с наклоном цилиндра в полной модели.
 */
function getSceneFieldProblem() {
  if (typeof canvas === "undefined" || !canvas) return "";
  const W = canvas.width;
  const H = canvas.height;
  const m = 8;
  const { engine, pipe } = collectEditableScenePoints();
  const tilts = [0];
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  if (tilt) tilts.push(tilt);
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const side = (pts, t) => {
    const c = Math.cos(t);
    const sn = Math.sin(t);
    for (const p of pts) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const x = cx + dx * c - dy * sn;
      const y = cy + dx * sn + dy * c;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (y < m) return "за верхний край поля";
      if (y > H - m) return "за нижний край поля";
      if (x < m) return "за левый край поля";
      if (x > W - m) return "за правый край поля";
    }
    return "";
  };
  for (const t of tilts) {
    const e = side(engine, t);
    if (e) return `двигатель выходит ${e}`;
  }
  for (const t of tilts) {
    const e = side(pipe, t);
    if (e) return `резонатор выходит ${e}`;
  }
  return "";
}

/** Пересобрать геометрию из raw; при ошибке вернуть прежнюю. */
function tryApplyEditorGeometry(candidate, fallback) {
  EngineModel.rebuildEngineGeometry(candidate);
  const problem = getGeometryProblem();
  if (problem && fallback && problem !== geoEditor.dragBaselineProblem) {
    EngineModel.rebuildEngineGeometry(fallback);
    geoEditor.lastError = problem;
    return false;
  }
  geoEditor.lastError = problem;
  geoEditor.raw = candidate;
  syncExhaustPipeFlangeDiameter();
  refreshChamberCornerRadii();
  applyExhaustDuctGeometry();
  setUnifiedGrayPath(null);
  return true;
}

/** Сбросить всё, что посчитано под старую геометрию: физику, поле течения, частицы. */
function resetSimulationForGeometry() {
  const oldRx = kickStarterBaseGeom.pivotX - (engineGeom.crankcaseCx + 36);
  resetSimulationState();
  // Кикстартер крепится к картеру: сдвигаем вслед за его радиусом.
  const delta = engineGeom.crankcaseRx - oldRx;
  kickStarterBaseGeom.pivotX += delta;
  kickStarter.pivotX += delta;
}

/**
 * Полный сброс состояния симуляции под текущую геометрию: 0D-модель и труба пересоздаются
 * при следующем шаге, поле течения и частицы — заново, мотоцикл останавливается.
 * Используется и как аварийное восстановление, если в физике появились NaN.
 */
function resetSimulationState() {
  refreshChamberCornerRadii();
  applyExhaustDuctGeometry();
  setUnifiedGrayPath(null);
  REG.flowField.staticSignature = "";
  REG.flowField.particlesPerDensityArea = 0;
  REG.flowField.particlesPerDensityAreaSimplified = 0;
  mixtureParticles.length = 0;
  engine.rpm = 0;
  engine.crankAngle = 0;
  engine.totalAngle = 0;
  engine.chamberRatioSamples.length = 0;
  REG.gasModel.initialized = false;
  REG.gasModel.omega = 0;
  REG.gasModel.avgPower = 0;
  REG.gasModel.avgTorque = 0;
  if (typeof REG.exhaustPipe !== "undefined") REG.exhaustPipe.initialized = false;
  if (typeof REG.exhaustPipeRoute !== "undefined") REG.exhaustPipeRoute.key = "";
  if (typeof REG.exhaustSmoke !== "undefined") REG.exhaustSmoke.puffs.length = 0;
  if (typeof REG.resetDrivetrainMotion === "function") REG.resetDrivetrainMotion();
  if (typeof combustionAudioQueue !== "undefined") combustionAudioQueue.length = 0;
  // Ядро — сразу в рабочем состоянии под новую геометрию (предварительно, до первого тика).
  // Не вышло (геометрия негодная) — громко в консоль; модель создаст первый тик, его ошибку
  // поймает и покажет шаг кадра.
  try {
    if (typeof REG.prepareGasModel === "function") REG.prepareGasModel();
  } catch (err) {
    REG.gasModel.initialized = false;
    console.error("Газовая модель под новую геометрию не создана:", err);
  }
}

function enterGeometryEditor() {
  if (geoEditor.active) return;
  geoEditor.active = true;
  geoEditor.raw = cloneRawGeometry(geoEditor.appliedRaw);
  geoEditor.pipe = setExhaustPipeProfile(geoEditor.appliedPipe);
  geoEditor.lastError = "";
  geoEditor.dragId = null;
  geoEditor.hoverId = null;
  // Двигатель останавливается: редактирование идёт на неподвижном механизме.
  engine.rpm = 0;
  REG.gasModel.omega = 0;
  riderControls.throttleHold = false;
  riderControls.throttleKey = false;
  combustionAudioQueue.length = 0;
  setGeometryCrankDeg(0);
  syncGeometryEditorPanel();
}

function exitGeometryEditor(save) {
  if (!geoEditor.active) return;
  if (save) {
    geoEditor.appliedRaw = cloneRawGeometry(geoEditor.raw);
    const ok = globalThis.GeometrySharedConfig.saveGeometry(geoEditor.appliedRaw);
    geoEditor.appliedPipe = cloneExhaustPipeProfile(geoEditor.pipe);
    const okPipe = saveExhaustPipeProfile(geoEditor.appliedPipe);
    if (!ok || !okPipe) geoEditor.lastError = "не удалось сохранить в браузере — геометрия действует до перезагрузки";
  } else {
    EngineModel.rebuildEngineGeometry(geoEditor.appliedRaw);
    setExhaustPipeProfile(geoEditor.appliedPipe);
  }
  geoEditor.pipe = null;
  geoEditor.active = false;
  geoEditor.dragId = null;
  geoEditor.hoverId = null;
  canvas.style.cursor = "";
  resetSimulationForGeometry();
  syncGeometryEditorPanel();
}

function restoreDefaultGeometryInEditor() {
  if (!geoEditor.active) return;
  const defaults = cloneRawGeometry(globalThis.GeometrySharedConfig.normalizeGeometry(globalThis.GeometrySharedConfig.DEFAULT_GEOMETRY));
  tryApplyEditorGeometry(defaults, null);
  setEditorPipeProfile(EXHAUST_PIPE_DEFAULT_PROFILE);
  syncGeometryEditorPanel();
}

function setGeometryCrankDeg(deg) {
  geoEditor.crankDeg = ((Number(deg) % 360) + 360) % 360;
  engine.crankAngle = (geoEditor.crankDeg * Math.PI) / 180;
  const input = document.getElementById("geometryCrankAngle");
  if (input && Number(input.value) !== Math.round(geoEditor.crankDeg)) input.value = String(Math.round(geoEditor.crankDeg));
  setStatText("geometryCrankAngleValue", `${Math.round(geoEditor.crankDeg)}°${geoEditor.crankDeg === 0 ? " (ВМТ)" : geoEditor.crankDeg === 180 ? " (НМТ)" : ""}`);
}

// ───────────── сводка: размеры и фазы ─────────────

/** Фаза окна (град) с верхней кромкой topY: сколько градусов поворота поршень ниже кромки. */
function getPortDurationDeg(topY) {
  const yAt = (deg) => getPistonKinematics((deg * Math.PI) / 180).y;
  // ВМТ и НМТ (со смещением пальца/дезаксажем они не ровно 0° и 180°).
  let tdc = 0;
  let bdc = 0;
  for (let a = 0; a < 360; a += 1) {
    if (yAt(a) < yAt(tdc)) tdc = a;
    if (yAt(a) > yAt(bdc)) bdc = a;
  }
  if (bdc < tdc) bdc += 360;
  if (!(yAt(bdc) > topY)) return 0;
  if (!(yAt(tdc) < topY)) return 360;
  // Кромка на ходе вниз (поршень опускается — y растёт) и на ходе вверх.
  const cross = (a0, a1, down) => {
    for (let i = 0; i < 50; i += 1) {
      const m = 0.5 * (a0 + a1);
      if ((yAt(m) > topY) === down) a1 = m;
      else a0 = m;
    }
    return 0.5 * (a0 + a1);
  };
  const open = cross(tdc, bdc, true);
  const close = cross(bdc, tdc + 360, false);
  return close - open;
}

/** Обратно: верхняя кромка окна (px) для фазы durDeg — бисекция по высоте. */
function getPortTopYForDuration(durDeg) {
  let lo = engineGeom.pistonMinY;                              // фаза 360°
  let hi = engineGeom.pistonMinY + engineGeom.pistonTravel;    // фаза 0°
  for (let i = 0; i < 40; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (getPortDurationDeg(mid) > durDeg) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function getPortTimingSummary() {
  const ex = getPassThroughOpenings().exhaust;
  const layout = getTransferPortLayout();
  const exDeg = getPortDurationDeg(ex.y1);
  const ports = layout.ports.map(p => ({ key: p.key, deg: getPortDurationDeg(p.top) }));
  const trDeg = Math.max(...ports.map(p => p.deg));
  return { exDeg, trDeg, exOpenAt: 180 - exDeg / 2, trOpenAt: 180 - trDeg / 2, ports };
}

function updateGeometryInfo() {
  const el = document.getElementById("geometryInfo");
  if (!el) return;
  const d = REG.getEngineDimensions();
  const t = getPortTimingSummary();
  const lines = [
    `Кубатура: <b>${(d.displacement * 1e6).toFixed(1)} см³</b>`,
    `Диаметр × ход: ${(d.boreM * 1000).toFixed(1)} × ${(d.strokeM * 1000).toFixed(1)} мм`,
    `Степень сжатия: геом. ${d.geometricCompressionRatio.toFixed(1)}, эфф. ${d.trappedCompressionRatio.toFixed(1)}`,
    `Шатун / ход: ${(engineGeom.rodLength / Math.max(1, engineGeom.pistonTravel)).toFixed(2)}`,
    t.exDeg > 0 ? `Фаза выпуска: ${t.exDeg.toFixed(0)}° (открытие ${t.exOpenAt.toFixed(0)}° после ВМТ)` : `Выпуск: поршень не открывает окно`,
    t.trDeg > 0
      ? `Фаза перепуска: ${t.ports.map(p => `${p.key === "C" ? "бустер" : p.key} ${p.deg.toFixed(1)}°`).join(", ")} (первое окно открывается в ${t.trOpenAt.toFixed(0)}° после ВМТ)`
      : `Перепуск: поршень не открывает окна`
  ];
  const sc = getScavengeSpec(getTransferPortLayout().ports);
  const layout = getTransferPortLayout();
  const hMm = (getTransferWindowBounds().bottom - layout.topMin) * layout.mmPx;
  let effW = 0;
  for (const p of layout.ports) effW += p.count * p.widthMm * sc.eff[p.key];
  lines.push(`Перепуск по хорде: ${layout.ports.map(p => `${p.count > 1 ? "2×" : ""}${p.widthMm.toFixed(0)}`).join(" + ")} мм, эффективно ${effW.toFixed(0)} мм (${(effW / (d.boreM * 1000)).toFixed(2)}·D), высота окон ≈${hMm.toFixed(1)} мм`);
  lines.push(`Продувка: качество петли ${(sc.quality * 100).toFixed(0)}%, короткое замыкание в выпуск ${layout.ports.map(p => `${p.key === "C" ? "бустер" : p.key} ${(sc.sc[p.key] * 100).toFixed(0)}%`).join(", ")}`);
  if (t.exDeg > 0 && t.trDeg > 0) {
    const blowdown = (t.exDeg - t.trDeg) * 0.5;
    lines.push(`Свободный выхлоп: ${blowdown.toFixed(0)}°${blowdown < 8 ? " — мало, выхлоп будет задувать в картер" : ""}`);
  }
  if (geoEditor.lastError) lines.push(`<span class="geometry-warning">Ограничение: ${geoEditor.lastError}</span>`);
  el.innerHTML = lines.join("<br>");
  syncTransferPortSliders();
  updatePipeProfileInfo();
}

function syncGeometryEditorPanel() {
  const panel = document.getElementById("geometryEditPanel");
  const idleButtons = document.getElementById("geometryIdleButtons");
  if (panel) panel.hidden = !geoEditor.active;
  if (idleButtons) idleButtons.hidden = geoEditor.active;
  document.body.classList.toggle("geometry-editing", geoEditor.active);
  if (geoEditor.active) {
    renderPipeProfileTable(true);
    updateGeometryInfo();
  }
}

// ───────────── перепускные окна (ползунки) ─────────────

const TR_PORT_SLIDERS = [
  { id: "trADur", port: "A", kind: "dur" },
  { id: "trAWidthMm", port: "A", kind: "raw", key: "trAWidthMm", unit: " мм", digits: 1 },
  { id: "trAAimDeg", port: "A", kind: "raw", key: "trAAimDeg", unit: "°", digits: 0 },
  { id: "trAUpDeg", port: "A", kind: "raw", key: "trAUpDeg", unit: "°", digits: 0 },
  { id: "trBDur", port: "B", kind: "dur" },
  { id: "trBWidthMm", port: "B", kind: "raw", key: "trBWidthMm", unit: " мм", digits: 1 },
  { id: "trBAimDeg", port: "B", kind: "raw", key: "trBAimDeg", unit: "°", digits: 0 },
  { id: "trBUpDeg", port: "B", kind: "raw", key: "trBUpDeg", unit: "°", digits: 0 },
  { id: "trCDur", port: "C", kind: "dur" },
  { id: "trCWidthMm", port: "C", kind: "raw", key: "trCWidthMm", unit: " мм", digits: 1 },
  { id: "trCUpDeg", port: "C", kind: "raw", key: "trCUpDeg", unit: "°", digits: 0 }
];

/** Ползунки показывают действующую геометрию (после ограничений). */
function syncTransferPortSliders() {
  const layout = getTransferPortLayout();
  for (const sl of TR_PORT_SLIDERS) {
    const input = document.getElementById(sl.id);
    if (!input) continue;
    let v;
    let text;
    if (sl.kind === "dur") {
      const p = layout.ports.find(q => q.key === sl.port);
      v = getPortDurationDeg(p.top);
      text = `${v.toFixed(1)}° (открытие ${(180 - v / 2).toFixed(1)}° после ВМТ)`;
    } else {
      v = Number(engineGeom[sl.key]);
      text = `${v.toFixed(sl.digits)}${sl.unit}`;
    }
    if (document.activeElement !== input) input.value = String(v);
    setStatText(`${sl.id}Value`, text);
  }
}

function onTransferPortSliderInput(sl, value) {
  if (!geoEditor.active) return;
  const s = geoEditor.raw;
  const candidate = cloneRawGeometry(s);
  if (sl.kind === "raw") {
    candidate[sl.key] = value;
  } else {
    const tr = getTransferWindowBounds();
    const topY = Math.min(tr.bottom - 2, getPortTopYForDuration(value));
    if (sl.port === "C") {
      // Двигается только окно бустера; верх боковых окон отсчитывается от бустера, поэтому их
      // смещения пересчитываются по фактическому (округлённому до пикселя) верху бустера.
      const dy = topY - tr.top;
      const oldTops = {};
      for (const p of getTransferPortLayout().ports) oldTops[p.key] = p.top;
      candidate.spurGapY = s.spurGapY - dy;
      candidate.spurOffsetY = s.spurOffsetY + dy / 2;
      geoEditor.dragBaselineProblem = getGeometryProblem();
      if (!tryApplyEditorGeometry(candidate, geoEditor.raw)) {
        updateGeometryInfo();
        return;
      }
      const newTop = getTransferWindowBounds().top;
      const fixed = cloneRawGeometry(geoEditor.raw);
      fixed.trADropPx = oldTops.A - newTop;
      fixed.trBDropPx = oldTops.B - newTop;
      tryApplyEditorGeometry(fixed, cloneRawGeometry(s));
      updateGeometryInfo();
      return;
    } else {
      candidate[`tr${sl.port}DropPx`] = topY - tr.top;
    }
  }
  geoEditor.dragBaselineProblem = getGeometryProblem();
  tryApplyEditorGeometry(candidate, geoEditor.raw);
  updateGeometryInfo();
}

function initTransferPortControls() {
  for (const sl of TR_PORT_SLIDERS) {
    const input = document.getElementById(sl.id);
    if (!input) continue;
    input.addEventListener("input", () => onTransferPortSliderInput(sl, Number(input.value)));
    input.addEventListener("change", () => syncTransferPortSliders());
  }
}

// ───────────── мышь ─────────────

function findGeometryHandleAt(x, y) {
  let best = null;
  let bestD = GEO_HANDLE_HIT_RADIUS * (isMobileDevice ? 1.6 : 1);
  for (const h of getAllGeometryHandles()) {
    const p = h.pos();
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestD) {
      bestD = d;
      best = h;
    }
  }
  return best;
}

/** true — событие обработано редактором. */
function handleGeometryEditorPointerDown(event, pos) {
  const h = findGeometryHandleAt(pos.x, pos.y);
  if (!h) return false;
  geoEditor.dragId = h.id;
  geoEditor.pointerId = event.pointerId;
  geoEditor.dragStartRaw = cloneRawGeometry(geoEditor.raw);
  geoEditor.dragStartPos = { x: pos.x, y: pos.y };
  geoEditor.dragStartPipe = cloneExhaustPipeProfile(geoEditor.pipe);
  geoEditor.dragPipeFrame = h.pipe ? h.pos() : null;
  geoEditor.dragBaselineProblem = h.pipe ? getSceneFieldProblem() : getGeometryProblem();
  if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
  return true;
}

function handleGeometryEditorPointerMove(event, pos) {
  if (geoEditor.dragId && event.pointerId === geoEditor.pointerId) {
    const h = getAllGeometryHandles().find(item => item.id === geoEditor.dragId);
    if (!h) return true;
    if (h.pipe) {
      const pts = applyPipeHandleDrag(h.index, geoEditor.dragStartPipe,
        pos.x - geoEditor.dragStartPos.x, pos.y - geoEditor.dragStartPos.y, geoEditor.dragPipeFrame);
      trySetEditorPipeProfile(pts);
      renderPipeProfileTable();
      updateGeometryInfo();
      return true;
    }
    const s = geoEditor.dragStartRaw;
    const candidate = cloneRawGeometry(s);
    h.apply(candidate, s, pos.x - geoEditor.dragStartPos.x, pos.y - geoEditor.dragStartPos.y);
    tryApplyEditorGeometry(candidate, geoEditor.raw);
    updateGeometryInfo();
    return true;
  }
  const hover = findGeometryHandleAt(pos.x, pos.y);
  geoEditor.hoverId = hover ? hover.id : null;
  canvas.style.cursor = hover ? "grab" : "";
  return false;
}

function handleGeometryEditorPointerUp(event) {
  if (!geoEditor.dragId || event.pointerId !== geoEditor.pointerId) return false;
  geoEditor.dragId = null;
  geoEditor.pointerId = null;
  updateGeometryInfo();
  return true;
}

// ───────────── отрисовка ─────────────

function drawGeometryHandles() {
  ctx.save();
  // Затемнение-подсказка: режим редактирования.
  ctx.fillStyle = "rgba(255, 210, 120, 0.9)";
  ctx.font = "bold 15px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const titleX = engineGeom.cylinderX - 60;
  const titleY = Math.max(10, engineGeom.cylinderY - 90);
  ctx.fillText("Редактор геометрии — перетаскивайте точки", titleX, titleY);

  // Ось перепускного канала: видно, куда двигаются его точки.
  const path = engineGeom.purgePath;
  ctx.strokeStyle = "rgba(160, 240, 196, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i += 1) ctx.lineTo(path[i].x, path[i].y);
  ctx.stroke();
  ctx.setLineDash([]);

  let labelHandle = null;
  for (const h of getAllGeometryHandles()) {
    const p = h.pos();
    const active = h.id === geoEditor.dragId || h.id === geoEditor.hoverId;
    if (active) labelHandle = { h, p };
    ctx.beginPath();
    ctx.arc(p.x, p.y, active ? GEO_HANDLE_RADIUS + 3 : GEO_HANDLE_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = h.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = active ? "#ffffff" : "#101722";
    ctx.stroke();
  }
  if (labelHandle) {
    const { h, p } = labelHandle;
    ctx.font = "13px sans-serif";
    const w = ctx.measureText(h.label).width + 14;
    const bx = p.x + 14;
    const by = p.y - 30;
    ctx.fillStyle = "rgba(14, 22, 35, 0.9)";
    ctx.fillRect(bx, by, w, 22);
    ctx.strokeStyle = h.color;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, w, 22);
    ctx.fillStyle = "#e8f0fb";
    ctx.textBaseline = "middle";
    ctx.fillText(h.label, bx + 7, by + 11);
  }
  if (geoEditor.lastError && geoEditor.dragId) {
    ctx.font = "bold 13px sans-serif";
    ctx.fillStyle = "#ff8f8f";
    ctx.textBaseline = "top";
    ctx.fillText(`Ограничение: ${geoEditor.lastError}`, titleX, titleY + 22);
  }
  ctx.restore();
}

/** Резонатор в редакторе: силуэт по редактируемому профилю, швы на стыках конусов. */
function drawEditorExhaustPipe() {
  if (!geoEditor.pipe) return;
  const R = REG.buildExhaustPipeRoute();
  const k = REG.getExhaustPxPerMm();
  const wall = REG.EXHAUST_PIPE_WALL_MM;
  const dAt = (s) => REG.getExhaustPipeDiameterAt(s, "expansion");
  ctx.save();
  ctx.lineJoin = "round";
  REG.traceExhaustPipeBand(0, R.lengthMm, (s) => 0.5 * dAt(s) + wall);
  ctx.fillStyle = "rgb(120, 124, 132)";
  ctx.fill();
  REG.traceExhaustPipeBand(0, R.lengthMm, (s) => 0.5 * dAt(s));
  ctx.fillStyle = "rgb(22, 27, 36)";
  ctx.fill();
  const tmp = {};
  const pts = geoEditor.pipe;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 154, 60, 0.6)";
  ctx.setLineDash([4, 4]);
  for (let j = 1; j < pts.length; j += 1) {
    const a = REG.getExhaustPipePoint(pts[j].s, 0, tmp);
    const r = (0.5 * pts[j].d + wall) * k;
    ctx.beginPath();
    ctx.moveTo(a.x - a.ty * r, a.y + a.tx * r);
    ctx.lineTo(a.x + a.ty * r, a.y - a.tx * r);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();
}

function drawGeometryEditorScene(angleDeg) {
  drawBackground();
  drawEditorExhaustPipe();
  drawEngine(angleDeg);
  drawReedValve();
  drawCarburetor();
  drawGeometryHandles();
}

function initGeometryEditorControls() {
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", fn);
  };
  bind("geometryEditBtn", enterGeometryEditor);
  bind("geometrySaveBtn", () => exitGeometryEditor(true));
  bind("geometryCancelBtn", () => exitGeometryEditor(false));
  bind("geometryDefaultBtn", restoreDefaultGeometryInEditor);
  bind("pipeAddPointBtn", addPipeProfilePoint);
  bind("pipeDefaultBtn", restoreDefaultPipeInEditor);
  const pipeTable = document.getElementById("pipeProfileTable");
  if (pipeTable) {
    pipeTable.addEventListener("change", onPipeProfileTableChange);
    pipeTable.addEventListener("click", (event) => {
      const btn = event.target.closest && event.target.closest("[data-del]");
      if (btn) removePipeProfilePoint(Number(btn.dataset.del));
    });
  }
  const angle = document.getElementById("geometryCrankAngle");
  if (angle) angle.addEventListener("input", () => setGeometryCrankDeg(Number(angle.value)));
  initTransferPortControls();
  syncGeometryEditorPanel();
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.geometryEditor = {
  geoEditor,
  GEO_HANDLES,
  isGeometryEditorActive: REG.isGeometryEditorActive,
  enterGeometryEditor,
  exitGeometryEditor,
  restoreDefaultGeometryInEditor,
  initGeometryEditorControls
};

export { GEO_HANDLES, GEO_HANDLE_HIT_RADIUS, GEO_HANDLE_RADIUS, PIPE_HANDLE_COLOR, TR_PORT_SLIDERS, addPipeProfilePoint, applyPipeHandleDrag, cloneRawGeometry, collectEditableScenePoints, drawEditorExhaustPipe, drawGeometryEditorScene, drawGeometryHandles, enterGeometryEditor, exitGeometryEditor, findGeometryHandleAt, geoEditor, getAllGeometryHandles, getBoreFrame, getGeometryProblem, getPipeHandleFrame, getPipeHandles, getPortDurationDeg, getPortTimingSummary, getPortTopYForDuration, getPurgeChannelProblem, getRawPurgeHeadEnd, getSceneFieldProblem, handleGeometryEditorPointerDown, handleGeometryEditorPointerMove, handleGeometryEditorPointerUp, initGeometryEditorControls, initTransferPortControls, isGeometryEditorActive, onPipeProfileTableChange, onTransferPortSliderInput, removePipeProfilePoint, renderPipeProfileTable, resetSimulationForGeometry, resetSimulationState, restoreDefaultGeometryInEditor, restoreDefaultPipeInEditor, segmentsCross, setEditorPipeProfile, setGeometryCrankDeg, setRawPurgeHead, syncGeometryEditorPanel, syncTransferPortSliders, tryApplyEditorGeometry, trySetEditorPipeProfile, updateGeometryInfo, updatePipeProfileInfo };
