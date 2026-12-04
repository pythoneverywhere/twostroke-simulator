import { REG } from "../../engine-core/registry.ts";
import { canvasWrap as canvasWrapEl, getKickStarterPivotPosition, getWorldFromClient } from "../../app/core.js";
import { kickStarter } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { kickDrag, pushRiderAction, riderControls } from "./rider-input.ts";
import { KICK_GEAR_RATIO, KICK_PEDAL_SPEED_MAX, KICK_PEDAL_SWING_RAD, KICK_STROKE_MAX_S, addKickStroke } from "../../engine-core/two-stroke/controls.ts";
import { getFullKickGeom, getHandlebarHit, getYzKickPoints } from "../../app/render/transmission-render.js";

const canvasWrap = canvasWrapEl as HTMLElement;

REG.getKickGeom = getKickGeom;

/**
 * Геометрия кикстартера: в упрощённой модели — прежний рычаг у картера, в полной — вал
 * кикстартера YZ125 за сцеплением (transmission-render.js), рычаг назад-вверх.
 */
function getKickGeom() {
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return getFullKickGeom();
  return {
    pivot: getKickStarterPivotPosition(),
    length: kickStarter.length,
    rest: kickStarter.restAngle,
    down: kickStarter.downAngle,
    hitR: 16
  };
}

function getKickLeverAngle() {
  const kg = REG.getKickGeom();
  return kg.rest + (kg.down - kg.rest) * kickStarter.press;
}

function getKickHandlePosition() {
  // Полная модель: педаль там, где она нарисована (рычаг складной).
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return getYzKickPoints().pedal;
  const kg = REG.getKickGeom();
  const angle = getKickLeverAngle();
  return {
    x: kg.pivot.x + Math.cos(angle) * kg.length,
    y: kg.pivot.y + Math.sin(angle) * kg.length
  };
}

function isKickStarterHandleHit(x: number, y: number) {
  const h = getKickHandlePosition();
  return Math.hypot(x - h.x, y - h.y) <= REG.getKickGeom().hitR;
}

function getThrottleHandlePosition() {
  const rect = canvasWrap.getBoundingClientRect();
  const screenX = rect.left + 40;     // левый верхний угол экрана
  const screenY = rect.top + 42;
  return getWorldFromClient(screenX, screenY);
}

function isThrottleHandleHit(x: number, y: number) {
  return getHandlebarHit(x, y) === "throttle";
}

function getKickPressFromPointer(x: number, y: number) {
  const kg = REG.getKickGeom();
  let angle = Math.atan2(y - kg.pivot.y, x - kg.pivot.x);
  // Угол относительно положения покоя в (−π, π]: рычаг YZ проходит через «назад» (±180°).
  let rel = angle - kg.rest;
  rel = rel - Math.PI * 2 * Math.round(rel / (Math.PI * 2));
  return clamp01(rel / (kg.down - kg.rest));
}

function updateKickStarterDrag(x: number, y: number, nowMs: number) {
  const press = getKickPressFromPointer(x, y);
  // Полная модель (YZ): пока складная педаль не откинута, рычаг не толкнуть — нога соскальзывает.
  if (isKickPedalFolded()) {
    pushRiderAction({ type: "kickPedal", press: 0 });
    kickDrag.lastPress = press;
    kickDrag.lastMoveTime = nowMs;
    return;
  }
  const dt = Math.max(0.001, (nowMs - kickDrag.lastMoveTime) / 1000);
  const deltaPress = press - kickDrag.lastPress;
  const pressSpeed = deltaPress / dt;
  if (deltaPress > 0.002) {
    // Нога толкает педаль: ход педали и её скорость передаются валу через храповик (kickDrive).
    const speedNorm = clamp01((pressSpeed - 1.3) / 6.8);
    pushRiderAction({
      type: "kickPedal",
      press,
      stroke: { pedalRad: deltaPress * KICK_PEDAL_SWING_RAD, pedalSpeed: pressSpeed * KICK_PEDAL_SWING_RAD },
      flash: 0.16 + speedNorm * 0.65
    });
  } else {
    pushRiderAction({ type: "kickPedal", press });
  }
  kickDrag.lastPress = press;
  kickDrag.lastMoveTime = nowMs;
}

function releaseKickStarterHold() {
  riderControls.kickHold = false;
}

/** true — в полной модели педаль ещё сложена (кикнуть нельзя). */
function isKickPedalFolded() {
  if (typeof REG.isFullDrivetrainActive !== "function" || !REG.isFullDrivetrainActive()) return false;
  return (kickStarter.unfold || 0) < 0.7;
}

export { KICK_GEAR_RATIO, KICK_PEDAL_SPEED_MAX, KICK_PEDAL_SWING_RAD, KICK_STROKE_MAX_S, addKickStroke, getKickGeom, getKickHandlePosition, getKickLeverAngle, getKickPressFromPointer, getThrottleHandlePosition, isKickPedalFolded, isKickStarterHandleHit, isThrottleHandleHit, releaseKickStarterHold, updateKickStarterDrag };
