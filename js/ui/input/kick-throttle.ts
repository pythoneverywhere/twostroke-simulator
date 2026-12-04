import { REG } from "../../app/registry.ts";
import { canvasWrap as canvasWrapEl, getKickStarterPivotPosition, getWorldFromClient } from "../../app/core.js";
import { kickStarter } from "../../app/physics/engine-state.ts";
import { clamp01 } from "../../app/physics/engine-geometry.ts";
import { kickDrive } from "../../app/physics/controls.ts";

const canvasWrap = canvasWrapEl as HTMLElement;

REG.getKickGeom = getKickGeom;

/**
 * Геометрия кикстартера: в упрощённой модели — прежний рычаг у картера, в полной — вал
 * кикстартера YZ125 за сцеплением (transmission-render.js), рычаг назад-вверх.
 */
function getKickGeom() {
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return REG.getFullKickGeom();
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
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) return REG.getYzKickPoints().pedal;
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
  return REG.getHandlebarHit(x, y) === "throttle";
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
    kickStarter.press = 0;
    kickStarter.lastPress = press;
    kickStarter.lastMoveTime = nowMs;
    return;
  }
  const dt = Math.max(0.001, (nowMs - kickStarter.lastMoveTime) / 1000);
  const deltaPress = press - kickStarter.lastPress;
  const pressSpeed = deltaPress / dt;
  kickStarter.press = press;
  if (deltaPress > 0.002) {
    // Нога толкает педаль: ход педали и её скорость передаются валу через храповик (kickDrive).
    const speedNorm = clamp01((pressSpeed - 1.3) / 6.8);
    addKickStroke(deltaPress * KICK_PEDAL_SWING_RAD, pressSpeed * KICK_PEDAL_SWING_RAD);
    kickStarter.flash = Math.max(kickStarter.flash, 0.16 + speedNorm * 0.65);
  }
  kickStarter.lastPress = press;
  kickStarter.lastMoveTime = nowMs;
}

/*
 * Кикстартер как механизм: педаль через сектор и шестерни (≈1 : 10.6) и храповик крутит
 * коленвал. Полный ход педали ≈1.6 рад (≈92°) — это ≈2.7 оборота вала. Нога давит до ~1000 Н
 * на плече 0.25 м (≈21 Н·м на валу с КПД 0.9) и не быстрее ~9 рад/с: сильный удар крутит вал
 * до 700–900 об/мин, а компрессия и трение тормозят — всё это в моменте на валу (gas-model.js).
 * Храповик передаёт момент только вперёд: завёлся мотор и обогнал педаль — нога «проваливается».
 */
const KICK_PEDAL_SWING_RAD = 1.6;

const KICK_GEAR_RATIO = 10.6;

// Н·м на коленвале
const KICK_PEDAL_SPEED_MAX = 9;

// Н·м на рад/с недогона: нога «держит» скорость педали
const KICK_STROKE_MAX_S = 0.7;

/** Добавить ход педали pedalRad (рад) при её скорости pedalSpeed (рад/с). */
function addKickStroke(pedalRad: number, pedalSpeed: number) {
  const full = KICK_PEDAL_SWING_RAD * KICK_GEAR_RATIO;
  kickDrive.budget = Math.min(full, kickDrive.budget + Math.max(0, pedalRad) * KICK_GEAR_RATIO);
  kickDrive.omegaT = Math.min(KICK_PEDAL_SPEED_MAX, Math.max(0, pedalSpeed)) * KICK_GEAR_RATIO;
  kickDrive.tLeft = KICK_STROKE_MAX_S;
}

function releaseKickStarterHold() {
  kickStarter.isHolding = false;
}

/** true — в полной модели педаль ещё сложена (кикнуть нельзя). */
function isKickPedalFolded() {
  if (typeof REG.isFullDrivetrainActive !== "function" || !REG.isFullDrivetrainActive()) return false;
  return (kickStarter.unfold || 0) < 0.7;
}

export { KICK_GEAR_RATIO, KICK_PEDAL_SPEED_MAX, KICK_PEDAL_SWING_RAD, KICK_STROKE_MAX_S, addKickStroke, getKickGeom, getKickHandlePosition, getKickLeverAngle, getKickPressFromPointer, getThrottleHandlePosition, isKickPedalFolded, isKickStarterHandleHit, isThrottleHandleHit, releaseKickStarterHold, updateKickStarterDrag };
