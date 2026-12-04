import { engine } from "./engine-state.ts";
import { REG } from "../registry.ts";
import { coreTune } from "../../engine-core/env.ts";
import { DEFAULT_IGNITION_MAP, IGNITION_MAP_MAX_DEG, IGNITION_MAP_MIN_DEG, IGNITION_MAP_RPM, clampIgnitionDeg } from "../../engine-core/tune/engine-tune.ts";

/**
 * Карта зажигания: опережение (° до ВМТ) по оборотам, линейная интерполяция между точками.
 * Карта — часть настройки мотора (EngineTune.ignition.mapDeg, ТЗ Э1.5): её меняет ядро
 * (init / configure), а редактор на графике — через ядро. Сетка оборотов, карта по умолчанию и
 * пределы — engine-core/tune/engine-tune.ts.
 */
Object.defineProperty(REG, "ignitionMap", { get: () => getIgnitionMap(), configurable: true, enumerable: true });

/** Текущая карта (не менять на месте: новая карта — через EngineCore.configure). */
function getIgnitionMap(): readonly number[] {
  return coreTune().ignition.mapDeg;
}

function getIgnitionAdvanceAtRpm(rpm: number): number {
  const ignitionMap = coreTune().ignition.mapDeg;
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

export { DEFAULT_IGNITION_MAP, IGNITION_MAP_MAX_DEG, IGNITION_MAP_MIN_DEG, IGNITION_MAP_RPM, clampIgnitionDeg, getIgnitionAdvanceAtRpm, getIgnitionAdvanceDeg, getIgnitionMap };
