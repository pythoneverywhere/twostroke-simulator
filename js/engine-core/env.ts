/**
 * Окружение ядра физики: откуда физика берёт настройки и где хранит своё состояние.
 *
 * В браузере (по умолчанию) настройки — это поля панели (`document.getElementById`), хранилище —
 * localStorage: поведение то же, что и до выделения ядра. Без браузера (стенд в Node, сервер,
 * проверка заездов) настройки задаются объектом `{ id: значение }` — как value / checked полей
 * панели, — а хранилище живёт в памяти. Физика обращается только сюда, а не к DOM.
 */

/** То, что физика читает у поля настройки (подмножество HTMLInputElement). */
export interface CoreInputField {
  value: string;
  checked: boolean;
}

/** Значение настройки: строка/число → value, булево → checked, null — такого поля нет. */
export type CoreInputValue = string | number | boolean | null;
export type CoreInputValues = Record<string, CoreInputValue>;

const hasDom = typeof document !== "undefined" && typeof document.getElementById === "function";

/** Набор настроек без браузера: id → поле (null — поля нет). null вместо Map — читать из DOM. */
let inputs: Map<string, CoreInputField | null> | null = null;
let strictInputs = true;

/**
 * Перевести ядро на настройки из объекта (без DOM).
 * strict: обращение к неизвестному id — ошибка (чтобы не пропустить настройку, влияющую на физику).
 */
function useInputValues(values: CoreInputValues, { strict = true }: { strict?: boolean } = {}): void {
  inputs = new Map();
  strictInputs = strict;
  for (const [id, v] of Object.entries(values)) setInputValue(id, v);
}

/** Поменять одну настройку (без DOM). */
function setInputValue(id: string, v: CoreInputValue): void {
  if (!inputs) inputs = new Map();
  if (v === null) {
    inputs.set(id, null); // поля нет — как getElementById → null
    return;
  }
  const el = inputs.get(id) || { value: "", checked: false };
  if (typeof v === "boolean") el.checked = v;
  else el.value = String(v);
  inputs.set(id, el);
}

/** Какие настройки физика запрашивала (для сверки набора настроек без браузера). */
const requestedIds = new Set<string>();
function getRequestedInputIds(): string[] {
  return [...requestedIds].sort();
}

/** Поле настройки по id: { value, checked } (в браузере — сам элемент) или null, если его нет. */
function coreInput(id: string): CoreInputField | null {
  requestedIds.add(id);
  if (inputs) {
    const el = inputs.get(id);
    if (el === undefined && strictInputs) throw new Error(`Ядро физики: нет настройки «${id}»`);
    return el || null;
  }
  return hasDom ? (document.getElementById(id) as HTMLInputElement | null) : null;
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

/** Какой мотор стоит в сцене (в браузере — выбор на странице). */
function getEngineKind(): "2t" | "4t" {
  const kind = (globalThis as { ENGINE_KIND?: unknown }).ENGINE_KIND;
  return kind === "4t" ? "4t" : "2t";
}

export { coreInput, coreStorage, getEngineKind, getRequestedInputIds, setInputValue, useInputValues };
