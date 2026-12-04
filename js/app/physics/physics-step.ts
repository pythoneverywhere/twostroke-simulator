/**
 * Шаг физики 2Т на один кадр — без отрисовки. Его вызывают и приложение (update-step.js, затем
 * поле давления и частицы для картинки), и прогоны без браузера (стенд, сервер): код один.
 *
 * Фиксированный шаг: физика идёт тиками PHYSICS_TICK_SEC реального времени (модельного —
 * тик × замедление), сколько бы кадров в секунду ни рисовал экран. Остаток кадра переносится в
 * следующий. Поэтому одни и те же действия дают один и тот же результат на 30, 60 и 144 Гц —
 * без этого игрок со слабым телефоном получал бы другой мотор (на 30 Гц 4Т терял 4–5 % момента).
 * Органы управления (ручка газа, кик, сцепление) тоже обновляются на каждом тике.
 *
 * Возвращает { angleDeg, simDt }; simDt — модельное время, прошедшее за кадр (0 — тиков не было).
 */
import { REG } from "../registry.ts";
import { updateKickStarter, updateThrottleHandle } from "./controls.ts";
import { updateEngineCycle } from "./gas-model.js";
import { updateClutchLever } from "./drivetrain.js";
import { engine } from "./engine-state.ts";
import { angleToDegrees } from "./engine-geometry.ts";
// Длительность тика физики, с реального времени (240 Гц) — общая с записью ввода (engine-core/tick.ts).
import { PHYSICS_TICK_SEC } from "../../engine-core/tick.ts";

// Сравнение накопленного времени с тиком — с запасом на ошибки округления (1/60 = 4 тика).
const TICK_EPS = 1e-9;
const physicsClock: { carry: number; ticks: number } = { carry: 0, ticks: 0 };

/** Начать заново (новый заезд, сброс): остаток кадра и счётчик тиков обнуляются. */
function resetPhysicsClock(): void {
  physicsClock.carry = 0;
  physicsClock.ticks = 0;
}

/** Один тик: органы управления, затем цикл двигателя. */
export interface PhysicsStepResult {
  /** Угол коленвала после шага, градусы (0…360). */
  angleDeg: number;
  /** Модельное время, прошедшее за кадр, с (0 — тиков не было). */
  simDt: number;
}

function physicsTick(simStepStart: number, continueFrame: boolean): PhysicsStepResult {
  updateThrottleHandle(PHYSICS_TICK_SEC);
  updateKickStarter(PHYSICS_TICK_SEC);
  updateClutchLever(PHYSICS_TICK_SEC);
  const simDt = PHYSICS_TICK_SEC * REG.getTimeScale();
  const angleDeg: number = updateEngineCycle(simDt, simStepStart, continueFrame);
  physicsClock.ticks += 1;
  return { angleDeg, simDt };
}

function stepEnginePhysics(dt: number, simStepStart: number): PhysicsStepResult {
  // Редактор геометрии: двигатель стоит, коленвал повёрнут на выбранный угол.
  if (REG.isGeometryEditorActive()) return { angleDeg: angleToDegrees(engine.crankAngle), simDt: 0 };
  // Пустой кадр (метка времени не сдвинулась) — физику не трогаем.
  if (!(dt > 0)) return { angleDeg: angleToDegrees(engine.crankAngle), simDt: 0 };
  physicsClock.carry += dt;
  let angleDeg: number = angleToDegrees(engine.crankAngle);
  let simTotal = 0;
  let first = true;
  while (physicsClock.carry >= PHYSICS_TICK_SEC - TICK_EPS) {
    physicsClock.carry -= PHYSICS_TICK_SEC;
    const r = physicsTick(simStepStart + simTotal, !first);
    angleDeg = r.angleDeg;
    simTotal += r.simDt;
    first = false;
  }
  if (physicsClock.carry < 0) physicsClock.carry = 0;
  return { angleDeg, simDt: simTotal };
}

export { PHYSICS_TICK_SEC, physicsClock, resetPhysicsClock, stepEnginePhysics };
