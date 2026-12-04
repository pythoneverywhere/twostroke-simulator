/**
 * Связь физики с интерфейсом: индикаторы, кнопки и сохранение состояния при закрытии страницы.
 * Само ядро физики (js/engine-core/two-stroke/*) к DOM не обращается — всё «браузерное» вокруг него здесь.
 */
import { REG } from "../../engine-core/registry.ts";
import { chargeStarterBattery, electricStarter, getStarterBatteryOcv, getStarterBatteryR, isStarterButtonPressed, saveElectricStarterState, starterSpec } from "../../engine-core/two-stroke/electric-starter.js";
import { engineWear, saveEngineWear } from "../../engine-core/two-stroke/wear.js";
import { riderControls } from "../../ui/input/rider-input.ts";

REG.updateElectricStarterReadout = updateElectricStarterReadout;

let starterReadoutLast = 0;
function updateElectricStarterReadout(force) {
  const now = performance.now();
  if (!force && now - starterReadoutLast < 150) return;
  starterReadoutLast = now;
  const s = electricStarter;
  const on = REG.isElectricStarterEnabled();
  document.body.classList.toggle("estart-on", on);
  const hud = document.getElementById("hudBattery");
  const cranking = s.relay || s.uiCurrent > 2;
  if (hud) {
    hud.textContent = cranking
      ? `${s.uiV.toFixed(1)} В · ${Math.round(s.uiCurrent)} А`
      : `${s.uiV.toFixed(1)} В · ${Math.round(s.soc * 100)}%`;
    hud.classList.toggle("warn", s.soc < 0.25 || (cranking && s.uiV < 8));
  }
  const el = document.getElementById("starterReadout");
  if (!el || el.offsetParent === null) return;
  const lines = [
    `АКБ: ${s.uiV.toFixed(2)} В, заряд ${Math.round(s.soc * 100)}% (${(s.soc * starterSpec.battAh).toFixed(2)} А·ч), ЭДС ${getStarterBatteryOcv(s.soc).toFixed(2)} В, внутр. сопротивление ${(getStarterBatteryR(s.soc) * 1000).toFixed(0)} мОм`,
    `Реле: ${s.relay ? "замкнуто" : "разомкнуто"}${s.interlock && isStarterButtonPressed() ? " — блокировка: выжмите сцепление или включите нейтраль" : ""}`,
    `Мотор: ${Math.round(s.uiRpm)} об/мин, ток ${Math.round(s.uiCurrent)} А, якорь ${Math.round(s.tempK - 273.15)} °C${s.tempK > starterSpec.hotK ? " — перегрет, дайте остыть" : ""}`,
    `Муфта свободного хода: ${s.engaged ? "ведёт коленвал" : s.omegaM > 1 ? "обгон (мотор свободен)" : "—"}`
  ];
  el.textContent = lines.join("\n");
}

window.addEventListener("beforeunload", () => {
  if (engineWear.dirty) saveEngineWear();
});
window.addEventListener("beforeunload", saveElectricStarterState);
{
  const btn = document.getElementById("starterChargeBtn");
  if (btn) btn.addEventListener("click", () => {
    chargeStarterBattery();
    updateElectricStarterReadout(true);
  });
  const cb = document.getElementById("electricStarter");
  if (cb) cb.addEventListener("change", () => {
    riderControls.starterKey = false;
    riderControls.starterPointer = false;
    updateElectricStarterReadout(true);
  });
}

export { starterReadoutLast, updateElectricStarterReadout };
