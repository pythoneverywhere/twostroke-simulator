import { EXHAUST_PIPE_PROFILES, cloneExhaustPipeProfile } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { REG } from "../../engine-core/registry.ts";

REG.isGeometryEditorActive = isGeometryEditorActive;

const geoEditor = {
  active: false,
  // Геометрия, на которой сейчас работает симулятор (сохранённая или по умолчанию).
  appliedRaw: cloneRawGeometry(globalThis.GeometrySharedConfig.getGeometryConfig()),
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

function cloneRawGeometry(g) {
  const out = { ...g };
  if (Array.isArray(g.purgePath)) out.purgePath = g.purgePath.map(pt => ({ x: pt.x, y: pt.y }));
  return out;
}

function isGeometryEditorActive() {
  return geoEditor.active;
}

export { cloneRawGeometry, geoEditor, isGeometryEditorActive };
