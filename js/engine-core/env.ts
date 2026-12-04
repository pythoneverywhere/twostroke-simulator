/**
 * Окружение ядра физики: откуда физика берёт настройки и где хранит своё состояние.
 *
 * Настройки — объекты EngineSettings (tune/engine-tune.ts): регулировки мотора, условия,
 * водитель, симуляция. Физика читает их здесь (coreTune() и др.), DOM не трогает; меняет их
 * EngineCore (init / configure), а в приложении — поля интерфейса через ядро (ТЗ Э1.5).
 * Хранилище — localStorage в браузере, память без него (стенд в Node, сервер, Worker).
 */
import { defaultEngineSettings } from "./tune/legacy.ts";
import { migrateConfigPatch } from "./tune/engine-tune.ts";
import type { Ambient, EngineConfigPatch, EngineSettings, EngineTune, RiderSetup, SimSettings } from "./tune/engine-tune.ts";

/** Текущие настройки ядра. До первой установки — по умолчанию (= поля index.html при запуске). */
const settings: EngineSettings = defaultEngineSettings();

function coreTune(): EngineTune {
  return settings.tune;
}
function coreAmbient(): Ambient {
  return settings.ambient;
}
function coreRider(): RiderSetup {
  return settings.rider;
}
function coreSim(): SimSettings {
  return settings.sim;
}

/** Заменить присланные объекты (проверенные копии). Возвращает проверенное изменение. */
function setCoreSettings(patch: EngineConfigPatch): EngineConfigPatch {
  const p = migrateConfigPatch(patch);
  if (p.tune) settings.tune = p.tune;
  if (p.ambient) settings.ambient = p.ambient;
  if (p.rider) settings.rider = p.rider;
  if (p.sim) settings.sim = p.sim;
  return p;
}

/** Копия текущих настроек. */
function getCoreSettings(): EngineSettings {
  return JSON.parse(JSON.stringify(settings)) as EngineSettings;
}

const memoryStore = new Map<string, string>();
let browserStorage: Storage | null = null;
try {
  browserStorage = typeof localStorage !== "undefined" ? localStorage : null;
} catch {
  browserStorage = null; // доступ к хранилищу запрещён
}

/** Хранилище состояния (износ, заряд батареи, карта зажигания…): localStorage или память. */
const coreStorage = {
  useMemory(): void {
    browserStorage = null;
    memoryStore.clear();
  },
  getItem(key: string): string | null {
    if (browserStorage) return browserStorage.getItem(key);
    return memoryStore.has(key) ? (memoryStore.get(key) as string) : null;
  },
  setItem(key: string, value: string): void {
    if (browserStorage) browserStorage.setItem(key, value);
    else memoryStore.set(key, String(value));
  },
  removeItem(key: string): void {
    if (browserStorage) browserStorage.removeItem(key);
    else memoryStore.delete(key);
  }
};

/**
 * Настоящие часы — только для картинки, физика их не читает (тест слоёв разрешает их только
 * здесь): метка вспышки свечи на верстаке (engine.benchSpark) и окно усреднения AFR в индикаторе
 * (recordChamberRatioSample). Всё, что попадает в состояние мотора, журнал или профиль, — по
 * модельному времени.
 */
const coreClock = {
  /** Монотонные мс (performance.now) — для анимаций и индикаторов. */
  uiMs(): number {
    return performance.now();
  }
};

/** Какой мотор стоит в сцене (в браузере — выбор на странице). */
function getEngineKind(): "2t" | "4t" {
  const kind = (globalThis as { ENGINE_KIND?: unknown }).ENGINE_KIND;
  return kind === "4t" ? "4t" : "2t";
}

export { coreAmbient, coreClock, coreRider, coreSim, coreStorage, coreTune, getCoreSettings, getEngineKind, setCoreSettings };
