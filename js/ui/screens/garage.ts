/**
 * Экран «Гараж» (ТЗ Э1.9): конфиги — рецепты настройки игрока (profile.configs), бывшая вкладка
 * «Конфиги» стенда. Здесь только показ экрана: разметка — index.html (#garageScreen), логика —
 * как была, js/app/settings/configs.js; вынос в js/game — Э7. Мотоциклы и моторы в гараже — Э8.
 *
 * Физика здесь на паузе, как в меню. Применённый конфиг меняет мотор сразу (тем же путём, что и
 * раньше со вкладки), а заработает мотор, когда игрок вернётся на стенд или верстак.
 * Ссылка с конфигом (#cfg=…) открывает этот экран (configs.js → requestScreen).
 */
import { navigate, registerScreen } from "../main.ts";
import type { Screen, ScreenId } from "./screen.ts";

const root = document.getElementById("garageScreen") as HTMLElement;

root.addEventListener("click", (event) => {
  const go = (event.target as HTMLElement).closest<HTMLElement>("[data-go]");
  if (go) navigate(go.dataset.go as ScreenId);
});

const garageScreen: Screen = {
  id: "garage",
  title: "Гараж",
  features: new Set(["nav"]),
  enter() {
    root.hidden = false;
  },
  leave() {
    root.hidden = true;
  }
};

registerScreen(garageScreen);

export { garageScreen };
