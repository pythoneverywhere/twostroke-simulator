/**
 * Ввод водителя на стороне UI (ТЗ Э1.3): клавиатура, мышь, руль на телефоне пишут сюда, а не в
 * состояние физики. Кадр приложения (orchestrator.js) забирает накопленное takeRiderInputs() и
 * передаёт в EngineCore.step — ядро применяет его на границе тика.
 *
 * riderControls — то, что сейчас держит водитель (читать можно и UI: «держат ли газ»);
 * разовые действия копятся в очереди до следующего шага.
 */
import { defaultRiderControls } from "../../engine-core/rider-inputs.ts";
import type { RiderAction, RiderControls, RiderInputs } from "../../engine-core/rider-inputs.ts";

const riderControls: RiderControls = defaultRiderControls();
const pendingActions: RiderAction[] = [];

function pushRiderAction(action: RiderAction): void {
  pendingActions.push(action);
}

/** Для шага ядра: копия органов управления и накопленные действия (очередь опустошается). */
function takeRiderInputs(): RiderInputs {
  const actions = pendingActions.splice(0, pendingActions.length);
  return actions.length ? { controls: { ...riderControls }, actions } : { controls: { ...riderControls } };
}

/** Педаль кика: что UI помнит о ведении пальцем (для скорости хода), в физику не идёт. */
const kickDrag = { lastPress: 0, lastMoveTime: 0 };

/** Тормоз держит именно палец/мышь (а не клавиша S) — чтобы отпускание указателя не снимало S. */
const pointerHolds = { brake: false };

export { kickDrag, pointerHolds, pushRiderAction, riderControls, takeRiderInputs };
