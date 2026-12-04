/**
 * Ввод водителя → состояние органов управления физики (ручка газа, кикстартер, сцепление,
 * тормоз, глушение, стартер). Вызывается на границе тика: из EngineCore.step (2Т) и, пока 4Т
 * не переехал на EngineCore (Э8), из кадра приложения перед шагом 4Т — объекты те же.
 *
 * Разовые действия делают ровно то, что раньше делали обработчики клавиш и мыши в момент
 * события; переключение передачи и краник — через реестр (4Т их подменяет).
 */
import type { RiderAction, RiderControls, RiderInputs } from "../../engine-core/rider-inputs.ts";
import { REG } from "../registry.ts";
import { KICK_PEDAL_SWING_RAD, addKickStroke } from "./controls.ts";
import { kickStarter, killSwitch, throttleHandle } from "./engine-state.ts";
import { drivetrain } from "./drivetrain.js";
import { electricStarter } from "./electric-starter.js";

interface DrivetrainControls {
  leverKeyHold: boolean;
  leverPointer: boolean;
  leverPointerTarget: number;
  brakeHold: boolean;
}
interface StarterControls {
  buttonKey: boolean;
  buttonPointer: boolean;
}
const dt = drivetrain as unknown as DrivetrainControls;
const es = electricStarter as unknown as StarterControls;

/** Записать органы управления (только заданные поля) в состояние физики. */
function applyRiderControls(c: Partial<RiderControls>): void {
  if (c.throttleHold !== undefined) throttleHandle.isHolding = c.throttleHold;
  if (c.throttleKey !== undefined) throttleHandle.isKeyHolding = c.throttleKey;
  if (c.throttleTarget !== undefined) throttleHandle.pointerTarget = c.throttleTarget;
  if (c.kickHold !== undefined) kickStarter.isHolding = c.kickHold;
  if (c.killKey !== undefined) killSwitch.key = c.killKey;
  if (c.killPointer !== undefined) killSwitch.pointer = c.killPointer;
  if (c.starterKey !== undefined) es.buttonKey = c.starterKey;
  if (c.starterPointer !== undefined) es.buttonPointer = c.starterPointer;
  if (c.clutchKey !== undefined) dt.leverKeyHold = c.clutchKey;
  if (c.clutchPointer !== undefined) dt.leverPointer = c.clutchPointer;
  if (c.clutchTarget !== undefined) dt.leverPointerTarget = c.clutchTarget;
  if (c.brakeHold !== undefined) dt.brakeHold = c.brakeHold;
}

function applyRiderAction(a: RiderAction): void {
  switch (a.type) {
    case "kickPedal":
      // Педаль ведут мышью/пальцем: положение, и если нога толкнула — ход через храповик.
      kickStarter.press = a.press;
      if (a.stroke) addKickStroke(a.stroke.pedalRad, a.stroke.pedalSpeed);
      if (a.flash !== undefined) kickStarter.flash = Math.max(kickStarter.flash, a.flash);
      return;
    case "quickKick": {
      // Полный ход педали; частые удары — злее нога (педаль быстрее): 5.5…8 рад/с, т.е. вал
      // до ≈550–800 об/мин, если компрессия не затормозит (момент — в gas-model.js).
      const c = a.cadence;
      addKickStroke(KICK_PEDAL_SWING_RAD, 5.5 + 2.5 * c);
      kickStarter.unfoldHoldT = 1.4;
      kickStarter.unfold = Math.max(kickStarter.unfold || 0, 0.75); // нога откидывает педаль
      kickStarter.press = Math.max(kickStarter.press, 0.26 + c * 0.44);
      kickStarter.flash = Math.max(kickStarter.flash, 0.15 + c * 0.36);
      return;
    }
    case "shift":
      REG.requestGearShift(a.dir);
      return;
    case "fuelTap":
      REG.toggleFuelTap();
      return;
    default:
  }
}

/** Ввод целиком: органы управления, затем действия по порядку. */
function applyRiderInputs(inputs: RiderInputs | null | undefined): void {
  if (!inputs) return;
  if (inputs.controls) applyRiderControls(inputs.controls);
  if (inputs.actions) for (const a of inputs.actions) applyRiderAction(a);
}

export { applyRiderAction, applyRiderControls, applyRiderInputs };
