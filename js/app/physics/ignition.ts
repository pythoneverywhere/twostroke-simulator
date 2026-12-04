import { engine } from "./engine-state.ts";
import { REG } from "../registry.ts";
import { coreStorage } from "../../engine-core/env.ts";

Object.defineProperty(REG, "ignitionMap", { get: () => ignitionMap, set: (v) => { ignitionMap = v; }, configurable: true, enumerable: true });

/**
 * Карта зажигания: опережение (° до ВМТ) по оборотам, линейная интерполяция между точками.
 * Редактируется перетаскиванием точек на графике, хранится в localStorage.
 */
// v2: новая модель горения и диапазон −20…50°; карты v1 подобраны под старую модель.
const IGNITION_MAP_STORAGE_KEY = "twostroke.ignition-map.v2";

const IGNITION_MAP_RPM = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000];

// По умолчанию — снято с модели на стенде (максимум момента с запасом 3–5° до детонации):
// прокрутка кикстартером — 8° (раньше — обратный удар), холостой ход ≈15° (разбавленный
// заряд горит медленно), 2–3 тыс. под нагрузкой — 10–14° (детонация на малых оборотах),
// средние — 12–14°, верх — 15–18° (угол сгорания растёт с оборотами).
const DEFAULT_IGNITION_MAP = [8, 18, 14, 10, 12, 14, 12, 12, 15, 15, 15, 16, 18];

// Отрицательный угол — искра ПОСЛЕ ВМТ (так глубоко запаздывать никто не настраивает,
// но мотор должен честно показать, что из этого выходит).
const IGNITION_MAP_MIN_DEG = -20;

const IGNITION_MAP_MAX_DEG = 50;

let ignitionMap = loadIgnitionMap();

function loadIgnitionMap() {
  try {
    const raw = JSON.parse(coreStorage.getItem(IGNITION_MAP_STORAGE_KEY) || "null");
    if (Array.isArray(raw) && raw.length === IGNITION_MAP_RPM.length && raw.every(v => Number.isFinite(Number(v)))) {
      return raw.map(v => clampIgnitionDeg(Number(v)));
    }
  } catch {
    // повреждённая запись — берём карту по умолчанию
  }
  return DEFAULT_IGNITION_MAP.slice();
}

function saveIgnitionMap() {
  try {
    coreStorage.setItem(IGNITION_MAP_STORAGE_KEY, JSON.stringify(ignitionMap));
  } catch {
    // хранилище недоступно
  }
}

function clampIgnitionDeg(v: number): number {
  return Math.max(IGNITION_MAP_MIN_DEG, Math.min(IGNITION_MAP_MAX_DEG, v));
}

function getIgnitionAdvanceAtRpm(rpm: number): number {
  const r = Math.max(0, rpm);
  const last = IGNITION_MAP_RPM.length - 1;
  if (r >= IGNITION_MAP_RPM[last]) return ignitionMap[last];
  for (let i = 0; i < last; i += 1) {
    const r0 = IGNITION_MAP_RPM[i];
    const r1 = IGNITION_MAP_RPM[i + 1];
    if (r <= r1) {
      const t = (r - r0) / (r1 - r0);
      return ignitionMap[i] + (ignitionMap[i + 1] - ignitionMap[i]) * t;
    }
  }
  return ignitionMap[last];
}

/** Угол искры для текущих оборотов (читает gas-model.js раз за кадр). */
function getIgnitionAdvanceDeg() {
  return getIgnitionAdvanceAtRpm(engine.rpm);
}

export { DEFAULT_IGNITION_MAP, IGNITION_MAP_MAX_DEG, IGNITION_MAP_MIN_DEG, IGNITION_MAP_RPM, IGNITION_MAP_STORAGE_KEY, clampIgnitionDeg, getIgnitionAdvanceAtRpm, getIgnitionAdvanceDeg, ignitionMap, loadIgnitionMap, saveIgnitionMap };
