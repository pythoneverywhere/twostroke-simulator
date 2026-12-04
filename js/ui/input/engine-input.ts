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
import { REG } from "../../app/registry.ts";
import { canvas as canvasEl, combustionAudioQueue, engineAudio, keyboardKick } from "../../app/core.js";
import { initEngineAudio } from "../../app/audio/engine-sound.js";
import { electricStarter } from "../../app/physics/electric-starter.js";
import { getClutchLeverFromPointer } from "../../app/render/transmission-render.js";
import { kickStarter, killSwitch, throttleHandle } from "../../app/physics/engine-state.ts";
import { clamp01 } from "../../app/physics/engine-geometry.ts";
import { KICK_PEDAL_SWING_RAD, addKickStroke, getKickPressFromPointer, isKickPedalFolded, isKickStarterHandleHit, isThrottleHandleHit, releaseKickStarterHold, updateKickStarterDrag } from "./kick-throttle.ts";
import { getCanvasPos } from "../viewport/scene-fit.ts";
import { onScreenChange, screenAllows } from "../main.ts";

const canvas = canvasEl as HTMLCanvasElement;
/** Звук (engine-sound.js): контекст появляется при первом жесте. */
const audio = engineAudio as { ctx: AudioContext | null; lastCombustionEventAudioTime: number };

type WorldPos = { x: number; y: number };

function isEngineInputOn(): boolean {
  return screenAllows("engineInput");
}

/** Звук включается первым жестом пользователя (требование браузера). */
function resumeEngineAudio(): void {
  initEngineAudio();
  if (audio.ctx && audio.ctx.state === "suspended") audio.ctx.resume();
}

function capturePointer(event: PointerEvent): void {
  REG.activePointerId = event.pointerId;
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
    REG.toggleFuelTap();
    return true;
  }
  const barHit = REG.getHandlebarHit(pos.x, pos.y);
  if (barHit === "kill") {
    capturePointer(event);
    killSwitch.pointer = true;
    return true;
  }
  if (barHit === "start") {
    capturePointer(event);
    electricStarter.buttonPointer = true;
    return true;
  }
  if (barHit === "clutch") {
    capturePointer(event);
    REG.drivetrain.leverPointer = true;
    REG.drivetrain.leverPointerMode = "scale";
    REG.drivetrain.leverPointerTarget = getClutchLeverFromPointer(pos.x, pos.y);
    return true;
  }
  if (barHit === "brake") {
    capturePointer(event);
    REG.drivetrain.brakePointer = true;
    REG.drivetrain.brakeHold = true;
    return true;
  }
  if (altView) return false;
  if (isThrottleHandleHit(pos.x, pos.y)) {
    capturePointer(event);
    throttleHandle.isHolding = true;
    return true;
  }
  if (!REG.isElectricStarterEnabled() && isKickStarterHandleHit(pos.x, pos.y)) {
    capturePointer(event);
    const now = performance.now();
    const press = getKickPressFromPointer(pos.x, pos.y);
    kickStarter.isHolding = true;
    // Схватились за сложенную педаль YZ — сначала она откидывается, рычаг ещё не идёт.
    kickStarter.press = isKickPedalFolded() ? 0 : press;
    kickStarter.lastMoveTime = now;
    kickStarter.lastPress = press;
    return true;
  }
  return false;
}

/** Ведение пальца/мыши, захваченных органом управления (рычаг сцепления, педаль кика). */
function handleEnginePointerMove(event: PointerEvent): void {
  if (REG.activePointerId === null || event.pointerId !== REG.activePointerId) return;
  if (event.pointerType !== "mouse") event.preventDefault();
  if (throttleHandle.isHolding) return;
  if (REG.drivetrain.leverPointer) {
    if (REG.drivetrain.leverPointerMode === "scale") {
      const p = getCanvasPos(event);
      REG.drivetrain.leverPointerTarget = getClutchLeverFromPointer(p.x, p.y);
    }
    return;
  }
  if (kickStarter.isHolding) {
    const pos = getCanvasPos(event);
    updateKickStarterDrag(pos.x, pos.y, performance.now());
  }
}

/** Отпустить всё, что держит указатель. */
function releasePointerInteraction(): void {
  if (throttleHandle.isHolding) throttleHandle.isHolding = false;
  if (kickStarter.isHolding) releaseKickStarterHold();
  REG.drivetrain.leverPointer = false;
  killSwitch.pointer = false;
  electricStarter.buttonPointer = false;
  if (REG.drivetrain.brakePointer) {
    REG.drivetrain.brakePointer = false;
    REG.drivetrain.brakeHold = false;
  }
  REG.activePointerId = null;
}

function handleEnginePointerUp(event: PointerEvent): void {
  if (REG.activePointerId === null || event.pointerId !== REG.activePointerId) return;
  releasePointerInteraction();
}

/** Отпустить все органы управления (потеря фокуса окна, уход на экран без мотора). */
function releaseAllEngineControls(): void {
  throttleHandle.isKeyHolding = false;
  REG.drivetrain.leverKeyHold = false;
  REG.drivetrain.brakeHold = false;
  killSwitch.key = false;
  electricStarter.buttonKey = false;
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
  // до ≈550–800 об/мин, если компрессия не затормозит (момент — в gas-model.js).
  addKickStroke(KICK_PEDAL_SWING_RAD, 5.5 + 2.5 * cadence);
  kickStarter.unfoldHoldT = 1.4;
  kickStarter.unfold = Math.max(kickStarter.unfold || 0, 0.75); // нога откидывает педаль
  kickStarter.press = Math.max(kickStarter.press, 0.26 + cadence * 0.44);
  kickStarter.flash = Math.max(kickStarter.flash, 0.15 + cadence * 0.36);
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
        electricStarter.buttonKey = true;
        resumeEngineAudio();
      } else {
        performQuickKick();
      }
      return;
    case "KeyF":
      REG.toggleFuelTap();
      return;
    case "KeyI":
      killSwitch.key = true;
      return;
    case "ShiftLeft":
    case "ShiftRight":
      REG.drivetrain.leverKeyHold = true;
      return;
    case "KeyE":
      REG.requestGearShift(1);
      return;
    case "KeyQ":
      REG.requestGearShift(-1);
      return;
    case "KeyS":
      REG.drivetrain.brakeHold = true;
      return;
    case "KeyW":
      throttleHandle.isKeyHolding = true;
      resumeEngineAudio();
      return;
    default:
  }
}

/** Отпускание клавиш обрабатывается всегда: клавиша, нажатая на одном экране, не должна «залипнуть». */
function onEngineKeyUp(event: KeyboardEvent): void {
  switch (event.code) {
    case "KeyK":
      electricStarter.buttonKey = false;
      return;
    case "KeyI":
      killSwitch.key = false;
      return;
    case "ShiftLeft":
    case "ShiftRight":
      // Обе клавиши Shift: отпускаем, только если не зажата вторая.
      if (!event.shiftKey) REG.drivetrain.leverKeyHold = false;
      return;
    case "KeyS":
      REG.drivetrain.brakeHold = false;
      return;
    case "KeyW":
      throttleHandle.isKeyHolding = false;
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
