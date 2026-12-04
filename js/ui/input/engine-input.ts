/**
 * Общий ввод мотора (ТЗ Э1.2): газ, сцепление, кик/стартер, передачи, тормоз, глушение,
 * краник — с клавиатуры и мышью по рулю, ручке газа и педали кика. Работает на экранах,
 * где включено engineInput (верстак, стенд); на остальных клавиши мотора не действуют,
 * а удерживаемые органы управления отпускаются при уходе с экрана.
 *
 * Клавиши: W — газ, K — кик (с электростартером — держать), F — краник, I — глушение,
 * Shift — сцепление, Q/E — передача вниз/вверх, S — тормоз.
 * Навигация по сцене (зум, листание, щипок) и разбор событий холста — canvas-input.ts.
 */
import { REG } from "../../engine-core/registry.ts";
import { activePointerId, canvas as canvasEl, combustionAudioQueue, engineAudio, keyboardKick, setActivePointerId } from "../../app/core.js";
import { initEngineAudio } from "../../app/audio/engine-sound.js";
import { getClutchLeverFromPointer, getHandlebarHit } from "../../app/render/transmission-render.js";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { getKickPressFromPointer, isKickPedalFolded, isKickStarterHandleHit, isThrottleHandleHit, releaseKickStarterHold, updateKickStarterDrag } from "./kick-throttle.ts";
import { getCanvasPos } from "../viewport/scene-fit.ts";
import { kickDrag, pointerHolds, pushRiderAction, riderControls } from "./rider-input.ts";
import { onScreenChange, screenAllows } from "../main.ts";

const canvas = canvasEl as HTMLCanvasElement;
/** Звук (engine-sound.js): контекст появляется при первом жесте. */
const audio = engineAudio as { ctx: AudioContext | null; lastCombustionEventAudioTime: number };

type WorldPos = { x: number; y: number };

/** Сцепление пальцем: рычаг идёт за указателем по шкале (UI, в физику не идёт). */
let clutchPointerMode: "scale" | null = null;

function isEngineInputOn(): boolean {
  return screenAllows("engineInput");
}

/** Звук включается первым жестом пользователя (требование браузера). */
function resumeEngineAudio(): void {
  initEngineAudio();
  if (audio.ctx && audio.ctx.state === "suspended") audio.ctx.resume();
}

function capturePointer(event: PointerEvent): void {
  setActivePointerId(event.pointerId);
  if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
}

/**
 * Нажатие на холсте по органам управления мотора. true — нажатие забрано.
 * altView — открыт ракурс (views/engine-views.js): сцены разреза нет, работают только руль и рукоятки.
 */
function handleEnginePointerDown(event: PointerEvent, pos: WorldPos, altView: boolean): boolean {
  if (!isEngineInputOn()) return false;
  const localPos: WorldPos = REG.isFullDrivetrainActive() ? REG.engineLocalFromWorld(pos.x, pos.y) : pos;
  if (!altView && REG.isFuelTapHit(localPos.x, localPos.y)) {
    pushRiderAction({ type: "fuelTap" });
    return true;
  }
  const barHit = getHandlebarHit(pos.x, pos.y);
  if (barHit === "kill") {
    capturePointer(event);
    riderControls.killPointer = true;
    return true;
  }
  if (barHit === "start") {
    capturePointer(event);
    riderControls.starterPointer = true;
    return true;
  }
  if (barHit === "clutch") {
    capturePointer(event);
    riderControls.clutchPointer = true;
    clutchPointerMode = "scale";
    riderControls.clutchTarget = getClutchLeverFromPointer(pos.x, pos.y);
    return true;
  }
  if (barHit === "brake") {
    capturePointer(event);
    pointerHolds.brake = true;
    riderControls.brakeHold = true;
    return true;
  }
  if (altView) return false;
  if (isThrottleHandleHit(pos.x, pos.y)) {
    capturePointer(event);
    riderControls.throttleHold = true;
    return true;
  }
  if (!REG.isElectricStarterEnabled() && isKickStarterHandleHit(pos.x, pos.y)) {
    capturePointer(event);
    const now = performance.now();
    const press = getKickPressFromPointer(pos.x, pos.y);
    riderControls.kickHold = true;
    // Схватились за сложенную педаль YZ — сначала она откидывается, рычаг ещё не идёт.
    pushRiderAction({ type: "kickPedal", press: isKickPedalFolded() ? 0 : press });
    kickDrag.lastMoveTime = now;
    kickDrag.lastPress = press;
    return true;
  }
  return false;
}

/** Ведение пальца/мыши, захваченных органом управления (рычаг сцепления, педаль кика). */
function handleEnginePointerMove(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  if (event.pointerType !== "mouse") event.preventDefault();
  if (riderControls.throttleHold) return;
  if (riderControls.clutchPointer) {
    if (clutchPointerMode === "scale") {
      const p = getCanvasPos(event);
      riderControls.clutchTarget = getClutchLeverFromPointer(p.x, p.y);
    }
    return;
  }
  if (riderControls.kickHold) {
    const pos = getCanvasPos(event);
    updateKickStarterDrag(pos.x, pos.y, performance.now());
  }
}

/** Отпустить всё, что держит указатель. */
function releasePointerInteraction(): void {
  if (riderControls.throttleHold) riderControls.throttleHold = false;
  if (riderControls.kickHold) releaseKickStarterHold();
  riderControls.clutchPointer = false;
  riderControls.killPointer = false;
  riderControls.starterPointer = false;
  if (pointerHolds.brake) {
    pointerHolds.brake = false;
    riderControls.brakeHold = false;
  }
  setActivePointerId(null);
}

function handleEnginePointerUp(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  releasePointerInteraction();
}

/** Отпустить все органы управления (потеря фокуса окна, уход на экран без мотора). */
function releaseAllEngineControls(): void {
  riderControls.throttleKey = false;
  riderControls.clutchKey = false;
  riderControls.brakeHold = false;
  riderControls.killKey = false;
  riderControls.starterKey = false;
  releasePointerInteraction();
  combustionAudioQueue.length = 0;
  audio.lastCombustionEventAudioTime = 0;
}

/** Один удар по кику «ногой» (клавиша K, кнопка «Кик» на телефоне): толчок вала, частота ударов — сила. */
function performQuickKick(): void {
  if (!isEngineInputOn()) return;
  // С электростартером кикстартера нет.
  if (REG.isElectricStarterEnabled()) return;
  resumeEngineAudio();
  const nowMs = performance.now();
  const dt = keyboardKick.lastHitMs > 0 ? Math.max(0.03, (nowMs - keyboardKick.lastHitMs) / 1000) : 0.3;
  keyboardKick.lastHitMs = nowMs;
  const cadence = clamp01((0.26 - dt) / 0.2);
  // Полный ход педали; частые удары — злее нога (педаль быстрее): 5.5…8 рад/с, т.е. вал
  // до ≈550–800 об/мин, если компрессия не затормозит (момент — в gas-model.js). Ход педали,
  // откидывание складной педали и вспышка — в ядре (rider-apply.ts).
  pushRiderAction({ type: "quickKick", cadence });
}

function onEngineKeyDown(event: KeyboardEvent): void {
  if (event.repeat) return;
  if (!isEngineInputOn()) return;
  // Ввод в поля панели и редактор геометрии не должны крутить двигатель.
  if (REG.isGeometryEditorActive()) return;
  switch (event.code) {
    case "KeyK":
      // K — стартер: с электростартером держать кнопку, иначе удар по кику.
      if (REG.isElectricStarterEnabled()) {
        riderControls.starterKey = true;
        resumeEngineAudio();
      } else {
        performQuickKick();
      }
      return;
    case "KeyF":
      pushRiderAction({ type: "fuelTap" });
      return;
    case "KeyI":
      riderControls.killKey = true;
      return;
    case "ShiftLeft":
    case "ShiftRight":
      riderControls.clutchKey = true;
      return;
    case "KeyE":
      pushRiderAction({ type: "shift", dir: 1 });
      return;
    case "KeyQ":
      pushRiderAction({ type: "shift", dir: -1 });
      return;
    case "KeyS":
      riderControls.brakeHold = true;
      return;
    case "KeyW":
      riderControls.throttleKey = true;
      resumeEngineAudio();
      return;
    default:
  }
}

/** Отпускание клавиш обрабатывается всегда: клавиша, нажатая на одном экране, не должна «залипнуть». */
function onEngineKeyUp(event: KeyboardEvent): void {
  switch (event.code) {
    case "KeyK":
      riderControls.starterKey = false;
      return;
    case "KeyI":
      riderControls.killKey = false;
      return;
    case "ShiftLeft":
    case "ShiftRight":
      // Обе клавиши Shift: отпускаем, только если не зажата вторая.
      if (!event.shiftKey) riderControls.clutchKey = false;
      return;
    case "KeyS":
      riderControls.brakeHold = false;
      return;
    case "KeyW":
      riderControls.throttleKey = false;
      return;
    default:
  }
}

function initEngineInput(): void {
  window.addEventListener("keydown", onEngineKeyDown);
  window.addEventListener("keyup", onEngineKeyUp);
  window.addEventListener("blur", releaseAllEngineControls);
  onScreenChange(() => {
    if (!isEngineInputOn()) releaseAllEngineControls();
  });
}

initEngineInput();

export {
  handleEnginePointerDown, handleEnginePointerMove, handleEnginePointerUp, isEngineInputOn, performQuickKick,
  releaseAllEngineControls, releasePointerInteraction, resumeEngineAudio
};
