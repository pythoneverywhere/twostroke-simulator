/**
 * Карта зажигания: опережение (° до ВМТ) по оборотам, линейная интерполяция между точками.
 * Редактируется перетаскиванием точек на графике, хранится в localStorage.
 */
// v2: новая модель горения и диапазон −20…50°; карты v1 подобраны под старую модель.
const IGNITION_MAP_STORAGE_KEY = "twostroke.ignition-map.v2";
const IGNITION_MAP_RPM = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000];
// По умолчанию — снято с модели на стенде (максимум момента с запасом 3–5° до детонации):
// прокрутка кикстартером — 8° (раньше — обратный удар), холостой ход ≈15° (разбавленный
// заряд горит медленно), 2–3 тыс. под нагрузкой — 10–14° (детонация на малых оборотах),
// средние — 12–14°, верх — 15–18° (угол сгорания растёт с оборотами).
const DEFAULT_IGNITION_MAP = [8, 18, 14, 10, 12, 14, 12, 12, 15, 15, 15, 16, 18];
// Отрицательный угол — искра ПОСЛЕ ВМТ (так глубоко запаздывать никто не настраивает,
// но мотор должен честно показать, что из этого выходит).
const IGNITION_MAP_MIN_DEG = -20;
const IGNITION_MAP_MAX_DEG = 50;

let ignitionMap = loadIgnitionMap();
const ignitionMapUi = {
  canvas: null,
  ctx: null,
  dragIndex: -1,
  hoverIndex: -1,
  pointerId: null
};

function loadIgnitionMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(IGNITION_MAP_STORAGE_KEY) || "null");
    if (Array.isArray(raw) && raw.length === IGNITION_MAP_RPM.length && raw.every(v => Number.isFinite(Number(v)))) {
      return raw.map(v => clampIgnitionDeg(Number(v)));
    }
  } catch {
    // повреждённая запись — берём карту по умолчанию
  }
  return DEFAULT_IGNITION_MAP.slice();
}

function saveIgnitionMap() {
  try {
    localStorage.setItem(IGNITION_MAP_STORAGE_KEY, JSON.stringify(ignitionMap));
  } catch {
    // хранилище недоступно
  }
}

function clampIgnitionDeg(v) {
  return Math.max(IGNITION_MAP_MIN_DEG, Math.min(IGNITION_MAP_MAX_DEG, v));
}

function getIgnitionAdvanceAtRpm(rpm) {
  const r = Math.max(0, rpm);
  const last = IGNITION_MAP_RPM.length - 1;
  if (r >= IGNITION_MAP_RPM[last]) return ignitionMap[last];
  for (let i = 0; i < last; i += 1) {
    const r0 = IGNITION_MAP_RPM[i];
    const r1 = IGNITION_MAP_RPM[i + 1];
    if (r <= r1) {
      const t = (r - r0) / (r1 - r0);
      return ignitionMap[i] + (ignitionMap[i + 1] - ignitionMap[i]) * t;
    }
  }
  return ignitionMap[last];
}

/** Угол искры для текущих оборотов (читает gas-model.js раз за кадр). */
function getIgnitionAdvanceDeg() {
  return getIgnitionAdvanceAtRpm(engine.rpm);
}

function resetIgnitionMap() {
  ignitionMap = DEFAULT_IGNITION_MAP.slice();
  saveIgnitionMap();
  drawIgnitionMap();
}

// ───────────── график ─────────────

function getIgnitionMapLayout() {
  const c = ignitionMapUi.canvas;
  const padL = 52;
  const padR = 16;
  const padT = 16;
  const padB = 40;
  return {
    w: c.width,
    h: c.height,
    x0: padL,
    x1: c.width - padR,
    y0: padT,
    y1: c.height - padB
  };
}

function ignitionMapToPx(rpm, deg) {
  const L = getIgnitionMapLayout();
  const rMax = IGNITION_MAP_RPM[IGNITION_MAP_RPM.length - 1];
  return {
    x: L.x0 + (rpm / rMax) * (L.x1 - L.x0),
    y: L.y1 - ((deg - IGNITION_MAP_MIN_DEG) / (IGNITION_MAP_MAX_DEG - IGNITION_MAP_MIN_DEG)) * (L.y1 - L.y0)
  };
}

function ignitionMapDegFromPx(y) {
  const L = getIgnitionMapLayout();
  const t = (L.y1 - y) / Math.max(1, L.y1 - L.y0);
  return clampIgnitionDeg(Math.round((IGNITION_MAP_MIN_DEG + t * (IGNITION_MAP_MAX_DEG - IGNITION_MAP_MIN_DEG)) * 2) / 2);
}

function getIgnitionMapPointerPos(event) {
  const c = ignitionMapUi.canvas;
  const rect = c.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * c.width,
    y: ((event.clientY - rect.top) / rect.height) * c.height
  };
}

function findIgnitionMapPoint(pos) {
  // Ближайшая по горизонтали точка: столбцы широкие, попасть легко и пальцем.
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < IGNITION_MAP_RPM.length; i += 1) {
    const p = ignitionMapToPx(IGNITION_MAP_RPM[i], ignitionMap[i]);
    const d = Math.abs(p.x - pos.x);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const L = getIgnitionMapLayout();
  const colHalf = ((L.x1 - L.x0) / (IGNITION_MAP_RPM.length - 1)) * 0.5;
  return bestD <= colHalf + 4 ? best : -1;
}

function drawIgnitionMap() {
  const { canvas: c, ctx: g } = ignitionMapUi;
  if (!c || !g) return;
  const L = getIgnitionMapLayout();
  g.clearRect(0, 0, L.w, L.h);
  g.fillStyle = "#0f1724";
  g.fillRect(0, 0, L.w, L.h);

  g.font = "18px sans-serif";
  g.lineWidth = 1;
  // сетка по градусам
  for (let deg = IGNITION_MAP_MIN_DEG; deg <= IGNITION_MAP_MAX_DEG; deg += 10) {
    const y = ignitionMapToPx(0, deg).y;
    g.strokeStyle = deg === 0 ? "rgba(255, 210, 120, 0.55)" : "rgba(120, 150, 190, 0.22)";
    g.beginPath();
    g.moveTo(L.x0, y);
    g.lineTo(L.x1, y);
    g.stroke();
    g.fillStyle = "#8ea3bd";
    g.textAlign = "right";
    g.textBaseline = "middle";
    g.fillText(`${deg}°`, L.x0 - 8, y);
  }
  // сетка по оборотам
  for (let i = 0; i < IGNITION_MAP_RPM.length; i += 1) {
    const x = ignitionMapToPx(IGNITION_MAP_RPM[i], 0).x;
    g.strokeStyle = "rgba(120, 150, 190, 0.12)";
    g.beginPath();
    g.moveTo(x, L.y0);
    g.lineTo(x, L.y1);
    g.stroke();
    if (i % 2 === 0) {
      g.fillStyle = "#8ea3bd";
      g.textAlign = "center";
      g.textBaseline = "top";
      g.fillText(`${IGNITION_MAP_RPM[i] / 1000}`, x, L.y1 + 8);
    }
  }
  g.fillStyle = "#6f86a3";
  g.textAlign = "right";
  g.textBaseline = "top";
  g.fillText("тыс. об/мин", L.x1, L.y1 + 8);
  g.fillStyle = "rgba(255, 210, 120, 0.75)";
  g.textAlign = "left";
  g.textBaseline = "bottom";
  g.fillText("ВМТ", L.x0 + 6, ignitionMapToPx(0, 0).y - 3);

  // кривая
  g.strokeStyle = "#7fc1ff";
  g.lineWidth = 3;
  g.lineJoin = "round";
  g.beginPath();
  for (let i = 0; i < IGNITION_MAP_RPM.length; i += 1) {
    const p = ignitionMapToPx(IGNITION_MAP_RPM[i], ignitionMap[i]);
    if (i === 0) g.moveTo(p.x, p.y);
    else g.lineTo(p.x, p.y);
  }
  g.stroke();

  // точки
  for (let i = 0; i < IGNITION_MAP_RPM.length; i += 1) {
    const p = ignitionMapToPx(IGNITION_MAP_RPM[i], ignitionMap[i]);
    const active = i === ignitionMapUi.dragIndex || i === ignitionMapUi.hoverIndex;
    g.beginPath();
    g.arc(p.x, p.y, active ? 9 : 7, 0, Math.PI * 2);
    g.fillStyle = active ? "#ffffff" : "#cfe6ff";
    g.fill();
    g.strokeStyle = "#2b5d93";
    g.lineWidth = 2;
    g.stroke();
    if (active) {
      g.fillStyle = "#ffffff";
      g.textAlign = "center";
      g.textBaseline = "bottom";
      g.fillText(`${ignitionMap[i].toFixed(1)}°`, p.x, p.y - 12);
    }
  }

  // текущая рабочая точка
  const rMax = IGNITION_MAP_RPM[IGNITION_MAP_RPM.length - 1];
  const rpm = Math.min(rMax, Math.max(0, engine.rpm));
  const cur = ignitionMapToPx(rpm, getIgnitionAdvanceAtRpm(rpm));
  g.strokeStyle = "rgba(255, 170, 80, 0.6)";
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cur.x, L.y0);
  g.lineTo(cur.x, L.y1);
  g.stroke();
  g.beginPath();
  g.arc(cur.x, cur.y, 6, 0, Math.PI * 2);
  g.fillStyle = "#ffaa50";
  g.fill();

  const readout = document.getElementById("ignitionMapReadout");
  if (readout) {
    const adv = getIgnitionAdvanceAtRpm(engine.rpm);
    const where = adv >= 0 ? `${adv.toFixed(1)}° до ВМТ` : `${(-adv).toFixed(1)}° после ВМТ`;
    readout.textContent = `Сейчас: ${Math.round(engine.rpm)} об/мин → ${where}`;
  }
}

function isIgnitionMapVisible() {
  const group = document.getElementById("ignitionMapGroup");
  return isSettingsPaneVisible(group);
}

function initIgnitionMapControls() {
  const c = document.getElementById("ignitionMapCanvas");
  if (!c) return;
  ignitionMapUi.canvas = c;
  ignitionMapUi.ctx = c.getContext("2d");

  c.addEventListener("pointerdown", (event) => {
    const pos = getIgnitionMapPointerPos(event);
    const idx = findIgnitionMapPoint(pos);
    if (idx < 0) return;
    event.preventDefault();
    ignitionMapUi.dragIndex = idx;
    ignitionMapUi.pointerId = event.pointerId;
    if (c.setPointerCapture) c.setPointerCapture(event.pointerId);
    ignitionMap[idx] = ignitionMapDegFromPx(pos.y);
    drawIgnitionMap();
  });
  c.addEventListener("pointermove", (event) => {
    const pos = getIgnitionMapPointerPos(event);
    if (ignitionMapUi.dragIndex >= 0 && event.pointerId === ignitionMapUi.pointerId) {
      ignitionMap[ignitionMapUi.dragIndex] = ignitionMapDegFromPx(pos.y);
    } else {
      ignitionMapUi.hoverIndex = findIgnitionMapPoint(pos);
    }
    drawIgnitionMap();
  });
  const endDrag = (event) => {
    if (ignitionMapUi.dragIndex < 0 || event.pointerId !== ignitionMapUi.pointerId) return;
    ignitionMapUi.dragIndex = -1;
    ignitionMapUi.pointerId = null;
    saveIgnitionMap();
    drawIgnitionMap();
  };
  c.addEventListener("pointerup", endDrag);
  c.addEventListener("pointercancel", endDrag);
  c.addEventListener("pointerleave", () => {
    ignitionMapUi.hoverIndex = -1;
    drawIgnitionMap();
  });

  const resetBtn = document.getElementById("ignitionMapResetBtn");
  if (resetBtn) resetBtn.addEventListener("click", resetIgnitionMap);
  const group = document.getElementById("ignitionMapGroup");
  if (group) group.addEventListener("toggle", drawIgnitionMap);
  drawIgnitionMap();
}

/** Обновление живой метки на графике (вызывается вместе с блоком показателей). */
function updateIgnitionMapView() {
  if (isIgnitionMapVisible() && ignitionMapUi.dragIndex < 0) drawIgnitionMap();
}

window.TwostrokeModules = window.TwostrokeModules || {};
window.TwostrokeModules.ignitionMap = {
  IGNITION_MAP_RPM,
  DEFAULT_IGNITION_MAP,
  getIgnitionAdvanceAtRpm,
  getIgnitionAdvanceDeg,
  resetIgnitionMap,
  initIgnitionMapControls
};
