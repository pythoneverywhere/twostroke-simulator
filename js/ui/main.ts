/**
 * Маршрутизатор экранов (ТЗ Э1.1): главное меню → Верстак | Стенд | Гонка | Магазин | Гараж |
 * Мастерская | Онлайн. Текущий экран — в адресе (#/dyno), поэтому «назад» в браузере работает,
 * а перезагрузка оставляет на том же экране. На <body> — data-screen и класс на каждую
 * включённую возможность экрана (screen-has-settings и т.п.): по ним CSS прячет чужие панели.
 *
 * Экраны регистрируются модулями js/ui/screens/*; первый переход — startScreens() после того,
 * как все модули сцены загружены (разборка, ракурсы и т.п. уже созданы).
 */
import { REG } from "../engine-core/registry.ts";
import { engineAudio } from "../app/core.js";
import { isScreenId } from "./screens/screen.ts";
import type { Screen, ScreenFeature, ScreenId } from "./screens/screen.ts";

const screens = new Map<ScreenId, Screen>();
const listeners: ((id: ScreenId, from: ScreenId | null) => void)[] = [];
let current: Screen | null = null;

const ALL_FEATURES: readonly ScreenFeature[] = ["physics", "engineInput", "views", "assembly", "settings", "timeScale", "hud"];

function registerScreen(screen: Screen): void {
  screens.set(screen.id, screen);
}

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

function screenFromHash(): ScreenId {
  const m = /^#\/?([a-z]*)/.exec(location.hash || "");
  const id = m && m[1] ? m[1] : "menu";
  return isScreenId(id) && screens.has(id) ? id : "menu";
}

function hashFor(id: ScreenId): string {
  return id === "menu" ? "#/" : `#/${id}`;
}

/** Пауза/продолжение звука вместе с физикой. */
function syncAudioWithPhysics(): void {
  const ctx = engineAudio.ctx as AudioContext | null;
  if (!ctx) return;
  if (screenAllows("physics")) {
    if (ctx.state === "suspended") ctx.resume();
  } else if (ctx.state === "running") {
    ctx.suspend();
  }
}

function applyScreen(id: ScreenId): void {
  const next = screens.get(id);
  if (!next || next === current) return;
  const prev = current;
  if (prev && prev.leave) prev.leave(id);
  current = next;
  const body = document.body;
  body.dataset.screen = id;
  for (const f of ALL_FEATURES) body.classList.toggle(`screen-has-${f}`, next.features.has(f));
  if (next.enter) next.enter(prev ? prev.id : null);
  syncAudioWithPhysics();
  for (const cb of listeners) cb(id, prev ? prev.id : null);
}

/** Перейти на экран (запись в истории браузера). */
function navigate(id: ScreenId): void {
  if (location.hash !== hashFor(id)) location.hash = hashFor(id);
  else applyScreen(id);
}

/** Первый экран — из адреса; дальше экраны меняются по hashchange. */
function startScreens(): void {
  window.addEventListener("hashchange", () => applyScreen(screenFromHash()));
  applyScreen(screenFromHash());
}

/** Кадр текущего экрана. */
function drawCurrentScreen(angleDeg: number): void {
  if (current && current.draw) current.draw(angleDeg);
}

// Для модулей, подключённых раньше маршрутизатора (ракурсы, вид снаружи, обучение).
REG.screenAllows = screenAllows;
REG.onScreenChange = onScreenChange;
REG.navigateScreen = navigate;

export { drawCurrentScreen, getCurrentScreen, getCurrentScreenId, navigate, onScreenChange, registerScreen, screenAllows, startScreens };
