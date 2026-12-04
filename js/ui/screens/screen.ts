/**
 * Экран игры (ТЗ Э1.1). Экран решает, что из общего приложения у него включено, и рисует
 * свою сцену. Переходы между экранами — js/ui/main.ts.
 */

type ScreenId = "menu" | "workbench" | "dyno" | "race" | "shop" | "garage" | "workshop" | "online";

/**
 * Что включено на экране:
 *  physics     — идёт физика и звук (иначе пауза: состояние мотора сохраняется);
 *  engineInput — управление мотором: газ, сцепление, кик, передачи, глушение, краник;
 *  views       — ракурсы 1–8, рентген, вид «целиком» (иначе всегда живой разрез);
 *  assembly    — разборка и сборка на верстаке;
 *  settings    — панель настроек с вкладками;
 *  timeScale   — скорость времени (виджет и стрелки);
 *  hud         — окошко оборотов и состояния;
 *  nav         — полоска «Меню · Верстак · Стенд · Гараж · Мастерская» (рабочие экраны).
 */
type ScreenFeature = "physics" | "engineInput" | "views" | "assembly" | "settings" | "timeScale" | "hud" | "nav";

interface Screen {
  id: ScreenId;
  title: string;
  features: ReadonlySet<ScreenFeature>;
  /** Экран стал текущим (from — откуда пришли, null при запуске). */
  enter?(from: ScreenId | null): void;
  /** Экран перестаёт быть текущим. */
  leave?(to: ScreenId): void;
  /** Кадр: нарисовать сцену экрана (angleDeg — угол коленвала после шага физики). */
  draw?(angleDeg: number): void;
}

const SCREEN_IDS: readonly ScreenId[] = ["menu", "workbench", "dyno", "race", "shop", "garage", "workshop", "online"];

function isScreenId(s: string): s is ScreenId {
  return (SCREEN_IDS as readonly string[]).includes(s);
}

export { SCREEN_IDS, isScreenId };
export type { Screen, ScreenFeature, ScreenId };
