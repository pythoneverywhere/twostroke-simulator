/**
 * Текущий экран (ТЗ Э1.1, Э1.9): какой экран открыт, что на нём включено и подписка на смену.
 * Модуль без зависимостей (кроме типов): его импортируют и маршрутизатор (ui/main.ts), и старые
 * модули app/ (ракурсы, вид снаружи, обучение) — без цикла импортов ui/main ↔ app. Экран меняет
 * только маршрутизатор (setCurrentScreen + notifyScreenChange).
 */
import type { Screen, ScreenFeature, ScreenId } from "./screen.ts";

let current: Screen | null = null;
const listeners: ((id: ScreenId, from: ScreenId | null) => void)[] = [];

function getCurrentScreen(): Screen | null {
  return current;
}

function getCurrentScreenId(): ScreenId | null {
  return current ? current.id : null;
}

/** Включено ли на текущем экране (до запуска экранов — всё, как в прежнем симуляторе). */
function screenAllows(feature: ScreenFeature): boolean {
  return current ? current.features.has(feature) : true;
}

/** Подписка на смену экрана; если экран уже выбран — вызывается сразу. */
function onScreenChange(cb: (id: ScreenId, from: ScreenId | null) => void): void {
  listeners.push(cb);
  if (current) cb(current.id, null);
}

/** Маршрутизатор: экран стал текущим. */
function setCurrentScreen(screen: Screen): void {
  current = screen;
}

/** Маршрутизатор: оповестить подписчиков (в порядке подписки). */
function notifyScreenChange(id: ScreenId, from: ScreenId | null): void {
  for (const cb of listeners) cb(id, from);
}

export { getCurrentScreen, getCurrentScreenId, notifyScreenChange, onScreenChange, screenAllows, setCurrentScreen };
