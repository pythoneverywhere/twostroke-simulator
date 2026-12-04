/**
 * Маршрутизатор экранов (ТЗ Э1.1): главное меню → Верстак | Стенд | Гонка | Магазин | Гараж |
 * Мастерская | Онлайн. Текущий экран — в адресе (#/dyno), поэтому «назад» в браузере работает,
 * а перезагрузка оставляет на том же экране. На <body> — data-screen и класс на каждую
 * включённую возможность экрана (screen-has-settings и т.п.): по ним CSS прячет чужие панели.
 *
 * Экраны регистрируются модулями js/ui/screens/*; первый переход — startScreens() после того,
 * как все модули сцены загружены (разборка, ракурсы и т.п. уже созданы). Текущий экран,
 * screenAllows и onScreenChange — в screens/screen-state.ts (их берут и модули app/).
 */
import { engineAudio } from "../app/core.js";
import { isScreenId } from "./screens/screen.ts";
import { getCurrentScreen, getCurrentScreenId, notifyScreenChange, onScreenChange, screenAllows, setCurrentScreen } from "./screens/screen-state.ts";
import type { Screen, ScreenFeature, ScreenId } from "./screens/screen.ts";

const screens = new Map<ScreenId, Screen>();

const ALL_FEATURES: readonly ScreenFeature[] = ["physics", "engineInput", "views", "assembly", "settings", "timeScale", "hud"];

function registerScreen(screen: Screen): void {
  screens.set(screen.id, screen);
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
  const prev = getCurrentScreen();
  if (!next || next === prev) return;
  if (prev && prev.leave) prev.leave(id);
  setCurrentScreen(next);
  const body = document.body;
  body.dataset.screen = id;
  for (const f of ALL_FEATURES) body.classList.toggle(`screen-has-${f}`, next.features.has(f));
  if (next.enter) next.enter(prev ? prev.id : null);
  syncAudioWithPhysics();
  notifyScreenChange(id, prev ? prev.id : null);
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
  const current = getCurrentScreen();
  if (current && current.draw) current.draw(angleDeg);
}

export { drawCurrentScreen, getCurrentScreen, getCurrentScreenId, navigate, onScreenChange, registerScreen, screenAllows, startScreens };
