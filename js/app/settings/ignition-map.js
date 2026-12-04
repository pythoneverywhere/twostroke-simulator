import { REG } from "../../engine-core/registry.ts";
import { isSettingsPaneVisible } from "../dom/settings-menu.js";
import { engine } from "../../engine-core/two-stroke/engine-state.ts";
import { DEFAULT_IGNITION_MAP, IGNITION_MAP_MAX_DEG, IGNITION_MAP_MIN_DEG, IGNITION_MAP_RPM, clampIgnitionDeg, getIgnitionAdvanceAtRpm, getIgnitionAdvanceDeg, getIgnitionMap } from "../../engine-core/two-stroke/ignition.ts";
import { setIgnitionMap } from "../../ui/settings/engine-settings.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).

REG.updateIgnitionMapView = updateIgnitionMapView;


const ignitionMapUi = {
  canvas: null,
  ctx: null,
  dragIndex: -1,
  hoverIndex: -1,
  pointerId: null
};


function resetIgnitionMap() {
  setIgnitionMap(DEFAULT_IGNITION_MAP);
  drawIgnitionMap();
}

/** Перетащили точку карты: новая карта — в настройку мотора (EngineTune), сохранение — по отпусканию. */
function moveIgnitionMapPoint(idx, deg) {
  const map = getIgnitionMap().slice();
  map[idx] = deg;
  setIgnitionMap(map, { persist: false });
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
  const ignitionMap = getIgnitionMap();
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
  const ignitionMap = getIgnitionMap();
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
    moveIgnitionMapPoint(idx, ignitionMapDegFromPx(pos.y));
    drawIgnitionMap();
  });
  c.addEventListener("pointermove", (event) => {
    const pos = getIgnitionMapPointerPos(event);
    if (ignitionMapUi.dragIndex >= 0 && event.pointerId === ignitionMapUi.pointerId) {
      moveIgnitionMapPoint(ignitionMapUi.dragIndex, ignitionMapDegFromPx(pos.y));
    } else {
      ignitionMapUi.hoverIndex = findIgnitionMapPoint(pos);
    }
    drawIgnitionMap();
  });
  const endDrag = (event) => {
    if (ignitionMapUi.dragIndex < 0 || event.pointerId !== ignitionMapUi.pointerId) return;
    ignitionMapUi.dragIndex = -1;
    ignitionMapUi.pointerId = null;
    setIgnitionMap(getIgnitionMap());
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

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.ignitionMap = {
  IGNITION_MAP_RPM,
  DEFAULT_IGNITION_MAP,
  getIgnitionAdvanceAtRpm,
  getIgnitionAdvanceDeg,
  resetIgnitionMap,
  initIgnitionMapControls
};

export { DEFAULT_IGNITION_MAP, IGNITION_MAP_MAX_DEG, IGNITION_MAP_MIN_DEG, IGNITION_MAP_RPM, clampIgnitionDeg, drawIgnitionMap, findIgnitionMapPoint, getIgnitionAdvanceAtRpm, getIgnitionAdvanceDeg, getIgnitionMapLayout, getIgnitionMapPointerPos, ignitionMapDegFromPx, ignitionMapToPx, ignitionMapUi, initIgnitionMapControls, isIgnitionMapVisible, moveIgnitionMapPoint, resetIgnitionMap, updateIgnitionMapView };
