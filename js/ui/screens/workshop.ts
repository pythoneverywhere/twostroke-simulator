/**
 * Экран «Мастерская» (ТЗ Э1.9): состояние деталей и их замена — бывшая вкладка «Ремонт» стенда.
 * Здесь только показ экрана: разметка — index.html (#workshopScreen), логика ремонта — как была,
 * js/app/settings/repair-tab.js (2Т) и js/fourstroke/fs-mode.js (4Т); вынос в js/game — Э7.
 * Ремонт бесплатный и мгновенный — временно, до денег (Э5) и цен мастерской (Э7.4).
 *
 * Физика здесь на паузе, как в меню: мотор ждёт в том состоянии, в каком его оставили. Мотор,
 * оставленный на стенде работающим, мастерская не глушит — детали меняются только на
 * заглушённом (canRepairEngine), поэтому показываем «Мотор работает» и кнопку «На стенд».
 */
import { canRepairEngine } from "../../engine-core/two-stroke/wear.js";
import { navigate, registerScreen } from "../main.ts";
import type { Screen, ScreenId } from "./screen.ts";

const root = document.getElementById("workshopScreen") as HTMLElement;
const pane = document.getElementById("repairGroup") as HTMLElement;
const engineNotice = document.getElementById("workshopEngineNotice") as HTMLElement;

root.addEventListener("click", (event) => {
  const go = (event.target as HTMLElement).closest<HTMLElement>("[data-go]");
  if (go) navigate(go.dataset.go as ScreenId);
});

const workshopScreen: Screen = {
  id: "workshop",
  title: "Мастерская",
  features: new Set(["nav"]),
  enter() {
    root.hidden = false;
    // У 4Т состояние «работает/заглушен» показывает своя сводка (fs-mode.js).
    engineNotice.hidden = window.ENGINE_KIND === "4t" || canRepairEngine();
    // repair-tab.js перестраивает карточки по событию «toggle» на блоке (как при показе вкладки).
    pane.dispatchEvent(new Event("toggle"));
  },
  leave() {
    root.hidden = true;
  }
};

registerScreen(workshopScreen);

export { workshopScreen };
