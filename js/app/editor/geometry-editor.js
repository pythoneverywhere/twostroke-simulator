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

const geoEditor = {
  active: false,
  // Геометрия, на которой сейчас работает симулятор (сохранённая или по умолчанию).
  appliedRaw: cloneRawGeometry(window.GeometrySharedConfig.getGeometryConfig()),
  // Редактируемая копия.
  raw: null,
  dragId: null,
  hoverId: null,
  pointerId: null,
  dragStartRaw: null,
  dragStartPos: null,
  // Нарушение, которое было уже до начала перетаскивания (его не блокируем).
  dragBaselineProblem: "",
  crankDeg: 0,
  lastError: "",
  // Профиль резонатора: действующий и редактируемый (мм от фланца, внутренний Ø).
  appliedPipe: cloneExhaustPipeProfile(EXHAUST_PIPE_PROFILES.expansion),
  pipe: null,
  dragStartPipe: null,
  // Касательная и нормаль трубы в точке на момент захвата (координаты холста).
  dragPipeFrame: null
};

const PIPE_HANDLE_COLOR = "#ff9a3c";

function cloneRawGeometry(g) {
  const out = { ...g };
  if (Array.isArray(g.purgePath)) out.purgePath = g.purgePath.map(pt => ({ x: pt.x, y: pt.y }));
  return out;
}

function isGeometryEditorActive() {
  return geoEditor.active;
}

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
    label: "Верх перепускного окна (начало продувки)",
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
  const c = getExhaustPipePoint(p.s, 0, {});
  const r = 0.5 * p.d * getExhaustPxPerMm();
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
  const k = getExhaustPxPerMm();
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
  setEditorPipeProfile(pts);
  renderPipeProfileTable(true);
  updateGeometryInfo();
}

function updatePipeProfileInfo() {
  const el = document.getElementById("pipeProfileInfo");
  if (!el || !geoEditor.pipe) return;
  renderPipeProfileTable();
  const ductMm = (engineGeom.rightSpurW ?? 80) / getExhaustPxPerMm();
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
  if (g.intakeH < 40) return "впуск слишком узкий";
  if (!Number.isFinite(getCrankcaseGasLeftBoundaryX(g.intakeTop - 2, 0))
    || !Number.isFinite(getCrankcaseGasLeftBoundaryX(g.intakeBottom + 18, 0))) return "впуск выходит за пределы картера";
  const entry = g.purgePath[0];
  const dEntry = Math.hypot(entry.x - g.crankcaseCx, entry.y - g.crankcaseCy);
  // По умолчанию вход стоит в стенке картера (≈ R + 13 px от центра); дальше — канал оторван.
  if (dEntry > g.crankcaseRx + 40) return "вход перепускного канала слишком далеко от картера";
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
  unifiedGrayPath = null;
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
  unifiedGrayPath = null;
  flowField.staticSignature = "";
  flowField.particlesPerDensityArea = 0;
  flowField.particlesPerDensityAreaSimplified = 0;
  mixtureParticles.length = 0;
  engine.rpm = 0;
  engine.crankAngle = 0;
  engine.totalAngle = 0;
  engine.chamberRatioSamples.length = 0;
  gasModel.initialized = false;
  gasModel.omega = 0;
  gasModel.avgPower = 0;
  gasModel.avgTorque = 0;
  if (typeof exhaustPipe !== "undefined") exhaustPipe.initialized = false;
  if (typeof exhaustPipeRoute !== "undefined") exhaustPipeRoute.key = "";
  if (typeof exhaustSmoke !== "undefined") exhaustSmoke.puffs.length = 0;
  if (typeof resetDrivetrainMotion === "function") resetDrivetrainMotion();
  if (typeof combustionAudioQueue !== "undefined") combustionAudioQueue.length = 0;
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
  gasModel.omega = 0;
  throttleHandle.isHolding = false;
  throttleHandle.isKeyHolding = false;
  combustionAudioQueue.length = 0;
  setGeometryCrankDeg(0);
  syncGeometryEditorPanel();
}

function exitGeometryEditor(save) {
  if (!geoEditor.active) return;
  if (save) {
    geoEditor.appliedRaw = cloneRawGeometry(geoEditor.raw);
    const ok = window.GeometrySharedConfig.saveGeometry(geoEditor.appliedRaw);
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
  const defaults = cloneRawGeometry(window.GeometrySharedConfig.normalizeGeometry(window.GeometrySharedConfig.DEFAULT_GEOMETRY));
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

function getPortTimingSummary() {
  const ex = getPassThroughOpenings().exhaust;
  const tr = getTransferWindowBounds();
  let exDeg = 0;
  let trDeg = 0;
  let exOpenAt = null;
  let trOpenAt = null;
  const step = 0.5;
  for (let deg = 0; deg < 360; deg += step) {
    const y = getPistonKinematics((deg * Math.PI) / 180).y;
    if (y > ex.y1) {
      exDeg += step;
      if (exOpenAt === null) exOpenAt = deg;
    }
    if (y > tr.top) {
      trDeg += step;
      if (trOpenAt === null) trOpenAt = deg;
    }
  }
  return { exDeg, trDeg, exOpenAt, trOpenAt };
}

function updateGeometryInfo() {
  const el = document.getElementById("geometryInfo");
  if (!el) return;
  const d = getEngineDimensions();
  const t = getPortTimingSummary();
  const lines = [
    `Кубатура: <b>${(d.displacement * 1e6).toFixed(1)} см³</b>`,
    `Диаметр × ход: ${(d.boreM * 1000).toFixed(1)} × ${(d.strokeM * 1000).toFixed(1)} мм`,
    `Степень сжатия: геом. ${d.geometricCompressionRatio.toFixed(1)}, эфф. ${d.trappedCompressionRatio.toFixed(1)}`,
    `Шатун / ход: ${(engineGeom.rodLength / Math.max(1, engineGeom.pistonTravel)).toFixed(2)}`,
    t.exDeg > 0 ? `Фаза выпуска: ${t.exDeg.toFixed(0)}° (открытие ${t.exOpenAt.toFixed(0)}° после ВМТ)` : `Выпуск: поршень не открывает окно`,
    t.trDeg > 0 ? `Фаза перепуска: ${t.trDeg.toFixed(0)}° (открытие ${t.trOpenAt.toFixed(0)}° после ВМТ)` : `Перепуск: поршень не открывает окно`
  ];
  if (t.exDeg > 0 && t.trDeg > 0) {
    const blowdown = (t.exDeg - t.trDeg) * 0.5;
    lines.push(`Свободный выхлоп: ${blowdown.toFixed(0)}°${blowdown < 8 ? " — мало, выхлоп будет задувать в картер" : ""}`);
  }
  if (geoEditor.lastError) lines.push(`<span class="geometry-warning">Ограничение: ${geoEditor.lastError}</span>`);
  el.innerHTML = lines.join("<br>");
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
  geoEditor.dragBaselineProblem = getGeometryProblem();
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
      setEditorPipeProfile(pts);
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
  const R = buildExhaustPipeRoute();
  const k = getExhaustPxPerMm();
  const wall = EXHAUST_PIPE_WALL_MM;
  const dAt = (s) => getExhaustPipeDiameterAt(s, "expansion");
  ctx.save();
  ctx.lineJoin = "round";
  traceExhaustPipeBand(0, R.lengthMm, (s) => 0.5 * dAt(s) + wall);
  ctx.fillStyle = "rgb(120, 124, 132)";
  ctx.fill();
  traceExhaustPipeBand(0, R.lengthMm, (s) => 0.5 * dAt(s));
  ctx.fillStyle = "rgb(22, 27, 36)";
  ctx.fill();
  const tmp = {};
  const pts = geoEditor.pipe;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 154, 60, 0.6)";
  ctx.setLineDash([4, 4]);
  for (let j = 1; j < pts.length; j += 1) {
    const a = getExhaustPipePoint(pts[j].s, 0, tmp);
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
  syncGeometryEditorPanel();
}

window.TwostrokeModules = window.TwostrokeModules || {};
window.TwostrokeModules.geometryEditor = {
  geoEditor,
  GEO_HANDLES,
  isGeometryEditorActive,
  enterGeometryEditor,
  exitGeometryEditor,
  restoreDefaultGeometryInEditor,
  initGeometryEditorControls
};
