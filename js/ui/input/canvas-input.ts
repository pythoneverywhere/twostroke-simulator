/**
 * События холста сцены и навигация по ней (ТЗ Э1.2). Порядок разбора нажатия:
 *   Ctrl + ЛКМ — листание (компьютер) → редактор геометрии → разборка (верстак) →
 *   органы управления мотора (engine-input.ts) → листание/щипок пальцами (телефон).
 * Колесо: листание, Ctrl + колесо — зум к курсору. Стрелки — скорость времени.
 */
import { REG } from "../../engine-core/registry.ts";
import {
  applyDesktopViewTransform, beginMobilePan, beginMobilePinch, canvas as canvasEl, canvasWrap as canvasWrapEl,
  desktopPan, desktopView, engineAudio, isMobileDevice, mobileGesturePointers, updateMobilePan, updateMobilePinch
} from "../../app/core.js";
import { initEngineAudio } from "../../app/audio/engine-sound.js";
import { geoEditor } from "../../app/editor/editor-state.js";
import { applyDeviceLayout, getCanvasPos } from "../viewport/scene-fit.ts";
import { handleEnginePointerDown, handleEnginePointerMove, handleEnginePointerUp } from "./engine-input.ts";
import { screenAllows } from "../main.ts";
import { handleAssemblyPointerDown, handleAssemblyPointerMove } from "../../app/assembly/engine-assembly.js";
import { isAltEngineView } from "../../app/views/engine-views.js";

const canvas = canvasEl as HTMLCanvasElement;
const canvasWrap = canvasWrapEl as HTMLElement;
/** Звук (engine-sound.js): контекст появляется при первом жесте. */
const audio = engineAudio as { ctx: AudioContext | null };
const pan = desktopPan as Omit<typeof desktopPan, "pointerId"> & { pointerId: number | null };

function addMobileGesturePointer(event: PointerEvent): void {
  mobileGesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (mobileGesturePointers.size >= 2) beginMobilePinch();
  else beginMobilePan(event);
}

/** Палец убран: щипок переходит в листание оставшимся пальцем. */
function removeMobileGesturePointer(event: PointerEvent): void {
  mobileGesturePointers.delete(event.pointerId);
  if (mobileGesturePointers.size >= 2) beginMobilePinch();
  else if (mobileGesturePointers.size === 1) {
    const [remaining] = [...mobileGesturePointers.values()];
    beginMobilePan({ clientX: remaining.x, clientY: remaining.y });
  }
}

function onCanvasPointerDown(event: PointerEvent): void {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if (event.pointerType !== "mouse") event.preventDefault();
  if (!isMobileDevice && event.ctrlKey) {
    pan.active = true;
    pan.pointerId = event.pointerId;
    pan.startX = event.clientX;
    pan.startY = event.clientY;
    pan.startTx = desktopView.tx;
    pan.startTy = desktopView.ty;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    return;
  }
  const pos = getCanvasPos(event);
  if (REG.isGeometryEditorActive()) {
    if (REG.handleGeometryEditorPointerDown(event, pos)) return;
    if (isMobileDevice) addMobileGesturePointer(event);
    return;
  }
  // В ракурсах (views/engine-views.js) сцены разреза нет — работают только руль и рукоятки.
  const altView = isAltEngineView();
  // Разборка: клик по детали в разрезе или по верстаку (engine-assembly.js).
  if (!altView && screenAllows("assembly") && handleAssemblyPointerDown(event, pos)) return;
  if (handleEnginePointerDown(event, pos, altView)) return;
  if (altView) return;
  if (isMobileDevice) addMobileGesturePointer(event);
}

function onWindowPointerMove(event: PointerEvent): void {
  handleAssemblyPointerMove(event);
  if (!isMobileDevice && pan.active && pan.pointerId === event.pointerId) {
    desktopView.tx = pan.startTx + (event.clientX - pan.startX);
    desktopView.ty = pan.startTy + (event.clientY - pan.startY);
    applyDesktopViewTransform();
    return;
  }
  if (REG.isGeometryEditorActive()) {
    if (event.target === canvas || geoEditor.dragId) {
      if (REG.handleGeometryEditorPointerMove(event, getCanvasPos(event))) {
        if (event.pointerType !== "mouse") event.preventDefault();
        return;
      }
    }
  }
  if (isMobileDevice && mobileGesturePointers.has(event.pointerId)) {
    if (event.pointerType !== "mouse") event.preventDefault();
    mobileGesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (mobileGesturePointers.size >= 2) updateMobilePinch();
    else updateMobilePan(event);
    return;
  }
  handleEnginePointerMove(event);
}

function onWindowPointerEnd(event: PointerEvent): void {
  if (REG.handleGeometryEditorPointerUp(event)) return;
  if (!isMobileDevice && pan.active && pan.pointerId === event.pointerId) {
    pan.active = false;
    pan.pointerId = null;
    return;
  }
  if (isMobileDevice && mobileGesturePointers.has(event.pointerId)) {
    removeMobileGesturePointer(event);
    return;
  }
  handleEnginePointerUp(event);
}

/** Стрелки — скорость времени (с автоповтором при удержании). ← / ↓ медленнее, → / ↑ быстрее. */
function onTimeScaleKey(event: KeyboardEvent): void {
  const dir = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 } as Record<string, number>)[event.code];
  if (!dir || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!screenAllows("timeScale")) return;
  const t = event.target as HTMLElement | null;
  // Сфокусированный ползунок/поле сами обрабатывают стрелки.
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  const input = document.getElementById("timeScale") as HTMLInputElement | null;
  if (!input) return;
  event.preventDefault();
  const step = 5;
  const v = Math.max(0, Math.min(100, Number(input.value) + dir * step));
  if (v === Number(input.value)) return;
  input.value = String(v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Колесо на компьютере (как в Figma): Ctrl/Meta + колесо (или щипок на тачпаде) — зум к курсору,
 * просто колесо — листание сцены вместо прокрутки страницы.
 */
function onCanvasWheel(event: WheelEvent): void {
  if (isMobileDevice) return;
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) {
    const wrapRect = canvasWrap.getBoundingClientRect();
    const localX = event.clientX - wrapRect.left;
    const localY = event.clientY - wrapRect.top;
    const worldX = (localX - desktopView.tx) / desktopView.scale;
    const worldY = (localY - desktopView.ty) / desktopView.scale;
    const scaleFactor = Math.exp(-event.deltaY * 0.0016);
    desktopView.scale = Math.max(desktopView.minScale, Math.min(desktopView.maxScale, desktopView.scale * scaleFactor));
    desktopView.tx = localX - worldX * desktopView.scale;
    desktopView.ty = localY - worldY * desktopView.scale;
    applyDesktopViewTransform();
    return;
  }
  desktopView.tx -= event.deltaX;
  desktopView.ty -= event.deltaY;
  applyDesktopViewTransform();
}

function initCanvasInput(): void {
  // Первый жест включает звук (требование браузера) — но не в меню: там физика и звук на паузе.
  window.addEventListener("pointerdown", () => {
    if (!screenAllows("physics")) return;
    initEngineAudio();
    if (audio.ctx && audio.ctx.state === "suspended") audio.ctx.resume();
  });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("pointerdown", onCanvasPointerDown);
  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerup", onWindowPointerEnd);
  window.addEventListener("pointercancel", onWindowPointerEnd);
  window.addEventListener("keydown", onTimeScaleKey);
  window.addEventListener("blur", () => {
    mobileGesturePointers.clear();
    pan.active = false;
    pan.pointerId = null;
  });
  canvas.addEventListener("wheel", onCanvasWheel, { passive: false });
  window.addEventListener("resize", () => applyDeviceLayout());
  // Телефон: поворот экрана меняет раскладку не сразу — пересчитываем после него.
  window.addEventListener("orientationchange", () => setTimeout(applyDeviceLayout, 250));
}

initCanvasInput();

export { onCanvasPointerDown };
