import { coreStorage } from "../env.ts";
(function () {
  "use strict";

  // v2: геометрия YZ125 и крепление поршня за палец; сохранения v1 (старая кинематика) не читаются.
  const STORAGE_KEY = "twostroke.geometry-editor-config.v2";

  // Геометрия по мотивам Yamaha YZ125 (2005+), масштаб ≈0.447 мм/px (ход 54.5 мм = 122 px):
  // диаметр 54.0 мм, ход 54.5 мм (124.9 см³), шатун 110 мм между центрами (L/R ≈ 4.0),
  // геометрическая степень сжатия ≈10.7, выпуск ≈196° (открытие 82° после ВМТ),
  // перепуск ≈130° (открытие 115°), свободный выхлоп ≈33°.
  // Пять перепускных окон, как у YZ: главные A (пара у выпуска), вспомогательные B (пара за
  // ними) и бустер C напротив выпуска. Бустер с его каналом лежит в плоскости разреза
  // (нарисованный канал продувки), окна A и B — на стенке цилиндра за плоскостью разреза.
  // trXDropPx — насколько верх окна ниже верха окна бустера (px, + — позже открытие),
  // trXWidthMm — ширина окна по хорде, trXAimDeg — разворот струи от радиуса к задней стенке,
  // trXUpDeg — угол подъёма струи к головке.
  const DEFAULT_GEOMETRY = {
    cylinderX: 121.5,
    cylinderY: 110.42,
    cylinderW: 153,
    cylinderH: 298.6,
    crankcaseCx: 198,
    crankcaseCy: 504,
    crankcaseRx: 124,
    crankcaseRy: 124,
    chamberLeftR: 10,
    chamberRightR: 10,
    bodyStroke: 6,
    purgeEntryX: 92,
    purgeEntryY: 430,
    purgeBendX: 96,
    purgeBendY: 330,
    purgeHeadX: 122,
    purgeHeadY: 262,
    purgeHalfWidth: 16,
    purgeRightHeadLen: 98,
    spurGapY: 29,
    spurOffsetY: -6.22,
    purgeHeadLen: 72.8,
    rightSpurW: 110,          // длина выпускного канала до фланца трубы
    rightSpurH: 62,
    rightSpurOffsetY: 103.58,
    exhaustFlare: 16,         // расширение канала выпуска от окна к фланцу (поровну вверх и вниз), px (≈7 мм)
    intakeW: 93.96207584830339,
    intakeH: 80,
    intakeOffsetY: 0.15099715099719901,
    reedRootOffsetFromPortX: -84,
    reedTipInsetX: 5,
    reedMaxLift: 10,
    reedClosePressure: 0.10,
    reedOpenVacuum: 0.025,
    pistonHeight: 108,        // юбка 48 мм
    pistonPinH: 56,           // компрессионная высота (днище → ось пальца) 25 мм
    pistonInset: 16,
    pistonCrownR: 0,
    crankRadius: 61,
    rodLength: 246,           // 110 мм между центрами
    rodXOffset: 0,
    crankPinAngleOffsetDeg: 0,
    trADropPx: 0,
    trAWidthMm: 16,
    trAAimDeg: 50,
    trAUpDeg: 12,
    trBDropPx: 0,
    trBWidthMm: 13,
    trBAimDeg: 45,
    trBUpDeg: 18,
    trCWidthMm: 17,
    trCUpDeg: 55,
    purgePath: [
      { x: 92, y: 430 },
      { x: 94, y: 380 },
      { x: 96, y: 330 },
      { x: 109, y: 296 },
      { x: 122, y: 262 }
    ]
  };

  const DEFAULT_PRESSURE = {
    phaseDeg: 308.9960000000001,
    autoPlay: false,
    cycleSpeed: 63,
    compressionGain: 50,
    diffusion: 0.55,
    damping: 0.999,
    visualGain: 0.2
  };

  const DEFAULT_PARTICLES = {
    spawnCount: 30,
    spawnSpeed: 44,
    pressureResponse: 60,
    inertia: 0.995,
    damping: 1,
    life: 20,
    radius: 8
  };

  const DEFAULT_SIMULATION = {
    idleThrottle: 7,
    exhaustWidth: 18,
    reedStiffness: 50,
    ignitionAdvanceDeg: 10,
    smartIgnitionAdvance: true,
    afterfireEnabled: true,
    resonatorEnabled: false,
    simplifiedPhysics: false,
    throttleSpeed: 45,
    masterVolume: 100
  };

  const DEFAULT_EDITOR_CONFIG = {
    meta: {
      format: "twostroke.geometry-editor-config",
      version: 3
    },
    geometry: { ...DEFAULT_GEOMETRY },
    pressure: { ...DEFAULT_PRESSURE },
    particles: { ...DEFAULT_PARTICLES },
    simulation: { ...DEFAULT_SIMULATION }
  };

  const PRESSURE_NUMERIC_KEYS = ["phaseDeg", "cycleSpeed", "compressionGain", "diffusion", "damping", "visualGain"];
  const PARTICLES_NUMERIC_KEYS = ["spawnCount", "spawnSpeed", "pressureResponse", "inertia", "damping", "life", "radius"];
  const SIMULATION_NUMERIC_KEYS = ["idleThrottle", "exhaustWidth", "reedStiffness", "ignitionAdvanceDeg", "throttleSpeed", "masterVolume"];
  const SIMULATION_BOOL_KEYS = ["smartIgnitionAdvance", "afterfireEnabled", "resonatorEnabled", "simplifiedPhysics"];

  function normalizePurgePath(raw, fallback) {
    if (!Array.isArray(raw)) return fallback.map(pt => ({ x: pt.x, y: pt.y }));
    const normalized = raw
      .map((pt) => {
        const x = Number(pt?.x);
        const y = Number(pt?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return { x, y };
      })
      .filter(Boolean);
    return normalized.length >= 2 ? normalized : fallback.map(pt => ({ x: pt.x, y: pt.y }));
  }

  function normalizeGeometry(raw) {
    const out = {
      ...DEFAULT_GEOMETRY,
      purgePath: DEFAULT_GEOMETRY.purgePath.map(pt => ({ x: pt.x, y: pt.y }))
    };
    if (!raw || typeof raw !== "object") return out;
    for (const key of Object.keys(DEFAULT_GEOMETRY).filter(k => k !== "purgePath")) {
      const n = Number(raw[key]);
      if (Number.isFinite(n)) out[key] = n;
    }
    out.purgePath = normalizePurgePath(raw.purgePath, DEFAULT_GEOMETRY.purgePath);
    return out;
  }

  function normalizeNumericSection(raw, defaults, keys) {
    const out = { ...defaults };
    if (!raw || typeof raw !== "object") return out;
    for (const key of keys) {
      const n = Number(raw[key]);
      if (Number.isFinite(n)) out[key] = n;
    }
    return out;
  }

  function normalizeSimulation(raw) {
    const out = normalizeNumericSection(raw, DEFAULT_SIMULATION, SIMULATION_NUMERIC_KEYS);
    if (!raw || typeof raw !== "object") return out;
    for (const key of SIMULATION_BOOL_KEYS) {
      if (typeof raw[key] === "boolean") out[key] = raw[key];
    }
    return out;
  }

  function readStoredSnapshot() {
    try {
      const raw = coreStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (err) {
      // Не молча (Э1.12): сохранённая геометрия потеряна — мотор будет заводским.
      console.warn(`Геометрия редактора (${STORAGE_KEY}) повреждена или недоступна — взята заводская.`, err);
      return null;
    }
  }

  function getGeometryFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return null;
    const candidate = (snapshot.geometry && typeof snapshot.geometry === "object")
      ? snapshot.geometry
      : snapshot;
    return normalizeGeometry(candidate);
  }

  function getEditorConfigFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
      return {
        ...DEFAULT_EDITOR_CONFIG,
        geometry: normalizeGeometry(DEFAULT_EDITOR_CONFIG.geometry),
        pressure: { ...DEFAULT_PRESSURE },
        particles: { ...DEFAULT_PARTICLES },
        simulation: { ...DEFAULT_SIMULATION }
      };
    }
    const hasFullSnapshot = !!(
      snapshot.geometry
      && snapshot.pressure
      && snapshot.particles
      && snapshot.simulation
    );
    if (!hasFullSnapshot) {
      return {
        ...DEFAULT_EDITOR_CONFIG,
        geometry: normalizeGeometry(DEFAULT_EDITOR_CONFIG.geometry),
        pressure: { ...DEFAULT_PRESSURE },
        particles: { ...DEFAULT_PARTICLES },
        simulation: { ...DEFAULT_SIMULATION }
      };
    }
    const geometry = getGeometryFromSnapshot(snapshot);
    const pressure = normalizeNumericSection(snapshot.pressure, DEFAULT_PRESSURE, PRESSURE_NUMERIC_KEYS);
    pressure.autoPlay = typeof snapshot.pressure?.autoPlay === "boolean"
      ? snapshot.pressure.autoPlay
      : DEFAULT_PRESSURE.autoPlay;
    const particles = normalizeNumericSection(snapshot.particles, DEFAULT_PARTICLES, PARTICLES_NUMERIC_KEYS);
    const simulation = normalizeSimulation(snapshot.simulation);
    return {
      meta: {
        format: "twostroke.geometry-editor-config",
        version: 3
      },
      geometry: geometry || normalizeGeometry(DEFAULT_GEOMETRY),
      pressure,
      particles,
      simulation
    };
  }

  function getGeometryConfig() {
    const snapshot = readStoredSnapshot();
    const geometry = getGeometryFromSnapshot(snapshot);
    return geometry || { ...DEFAULT_GEOMETRY };
  }

  function getEditorConfig() {
    const snapshot = readStoredSnapshot();
    return getEditorConfigFromSnapshot(snapshot);
  }

  function saveGeometryConfigSnapshot(snapshot) {
    try {
      const source = snapshot && typeof snapshot === "object" ? snapshot : {};
      const normalized = getEditorConfigFromSnapshot(source.geometry ? source : { geometry: source });
      const nextSnapshot = {
        meta: {
          format: "twostroke.geometry-editor-config",
          version: 3
        },
        geometry: normalized.geometry,
        pressure: normalized.pressure,
        particles: normalized.particles,
        simulation: normalized.simulation
      };
      coreStorage.setItem(STORAGE_KEY, JSON.stringify(nextSnapshot));
      return true;
    } catch {
      return false;
    }
  }

  /** Сохраняет только геометрию; остальные разделы снимка берутся из текущего сохранения. */
  function saveGeometry(geometry) {
    try {
      const current = getEditorConfig();
      const nextSnapshot = {
        meta: {
          format: "twostroke.geometry-editor-config",
          version: 3
        },
        geometry: normalizeGeometry(geometry),
        pressure: current.pressure,
        particles: current.particles,
        simulation: current.simulation
      };
      coreStorage.setItem(STORAGE_KEY, JSON.stringify(nextSnapshot));
      return true;
    } catch {
      return false;
    }
  }

  // Форма выпускного канала в разрезе: от окна к фланцу канал расширяется на exhaustFlare —
  // верх уходит вверх на долю upFrac, дно вниз на остаток; последние (1 − kneeFrac) длины — прямые.
  const EXHAUST_DUCT = { flareFrac: 0.5, kneeFrac: 0.7, upFrac: 0.5 };

  // flare — заданное в геометрии расширение дна (exhaustFlare, px); без него — доля высоты окна.
  function getExhaustDuctFlarePx(windowH, flare) {
    const f = Number(flare);
    if (Number.isFinite(f)) return Math.round(Math.max(0, f));
    return Math.round(Math.max(0, windowH) * EXHAUST_DUCT.flareFrac);
  }

  // Полное расширение, разложенное на подъём верха (up) и опускание дна (down), px.
  function getExhaustDuctFlareSplitPx(windowH, flare) {
    const total = getExhaustDuctFlarePx(windowH, flare);
    const down = Math.round(total * (1 - EXHAUST_DUCT.upFrac));
    return { total, up: total - down, down };
  }

  globalThis.GeometrySharedConfig = {
    EXHAUST_DUCT,
    getExhaustDuctFlarePx,
    getExhaustDuctFlareSplitPx,
    STORAGE_KEY,
    DEFAULT_GEOMETRY: { ...DEFAULT_GEOMETRY },
    DEFAULT_EDITOR_CONFIG: {
      ...DEFAULT_EDITOR_CONFIG,
      geometry: normalizeGeometry(DEFAULT_EDITOR_CONFIG.geometry),
      pressure: { ...DEFAULT_PRESSURE },
      particles: { ...DEFAULT_PARTICLES },
      simulation: { ...DEFAULT_SIMULATION }
    },
    normalizeGeometry,
    getGeometryConfig,
    getEditorConfig,
    saveGeometryConfigSnapshot,
    saveGeometry
  };
})();

export const GeometrySharedConfig = globalThis.GeometrySharedConfig;
