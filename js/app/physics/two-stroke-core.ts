/**
 * EngineCore над нынешним 2Т (ТЗ 3.4, Э1.3). Модули физики — одиночки: обёртка ничего не
 * считает сама, а переносит ввод в их состояние, вызывает тот же шаг физики (physics-step.ts)
 * и собирает выход и события. Поэтому физика через обёртку бит в бит та же, что и без неё.
 *
 * Одно ядро на набор модулей: в браузере — то, что рисует экран (основной поток), в Node —
 * одно на процесс; отдельные экземпляры дают Worker / worker_threads (two-stroke-worker.ts).
 *
 * Файл лежит в app/physics, рядом с модулями, которые оборачивает: js/engine-core не
 * импортирует из js/app (ТЗ 3.1). Перенос физики в core/ — ТЗ 3.2.
 */
import type { DrivetrainLoad, EngineBuildSpec, EngineConfigPatch, EngineCore, EngineEvent, EngineInitOptions, EngineOutputs, EngineSettings, EngineTune, WearSnapshot } from "../../engine-core/api.ts";
import { defaultRiderControls, takeControlChanges } from "../../engine-core/rider-inputs.ts";
import type { RiderControls, RiderInputEntry, RiderInputRecord, RiderInputs } from "../../engine-core/rider-inputs.ts";
import { getCoreSettings, setCoreSettings } from "../../engine-core/env.ts";
import { engineSelection, setEnginePart } from "../../engine-core/parts/engine-build.ts";
import type { SlotId } from "../../engine-core/parts/part-types.ts";
import { PhysicsRng } from "../../physics-rng.ts";
import { REG } from "../registry.ts";
import { physicsClock, stepEnginePhysics } from "./physics-step.ts";
import { applyRiderControls, applyRiderAction } from "./rider-apply.ts";
import { engine, throttleHandle } from "./engine-state.ts";
import { gasModel, getRevLimiterRpm, prepareGasModel } from "./gas-model.js";
import { engineThermal, warmUpEngineThermal } from "./thermal.js";
import { carbState } from "./carburetor.ts";
import { drivetrain } from "./drivetrain.js";
import { applyWearSnapshot, engineWear } from "./wear.js";

/** Модули на JS без типов: то, что обёртка у них читает. */
interface GasModelView {
  initialized: boolean;
  vol: { cyl: { p: number; T: number }; crank: { p: number }; intake: { p: number } };
  omega: number;
  totalAngle: number;
  avgTorque: number;
  avgPower: number;
  lastImep: number;
  deliveryRatio: number;
  trappingEfficiency: number;
  lastTrappedAfr: number | null;
  displacement: number;
  primaryCompressionRatio: number;
  combustionStats: { misfires: number };
  crankBurn: { events: number };
  fixedOmega: number | null;
  totals: EngineOutputs["totals"];
}
interface ThermalView {
  T: { head: number; barrel: number; crown: number; crank: number; pipe: number };
  seized: boolean;
  rodBroken: boolean;
}
interface WearEventView {
  kind: string;
  part: string;
  title: string;
  cause: string;
  rpm: number;
}
const gm = gasModel as unknown as GasModelView;
const th = engineThermal as unknown as ThermalView;
const wearEvents = (engineWear as unknown as { events: WearEventView[] }).events;

/** Снимок износа в формате wear.js (saveEngineWear). */
function snapshotWear(): WearSnapshot {
  const w = engineWear as unknown as { hours: number; parts: WearSnapshot["parts"]; log: WearSnapshot["log"] };
  const t = engineThermal as unknown as { holed: number; rodWear: number };
  return JSON.parse(JSON.stringify({ v: 1, hours: w.hours, parts: w.parts, holed: t.holed, rodWear: t.rodWear, log: w.log.slice(-20) }));
}

function createTwoStrokeCore(): EngineCore {
  // Органы управления, применённые к физике (как они стоят сейчас).
  const controls: RiderControls = defaultRiderControls();
  let simClock = 0;
  let stepSimDt = 0;
  let angleDeg = 0;
  let events: EngineEvent[] = [];
  const seenWearEvents = new WeakSet<object>();
  let wasSeized = Boolean(th.seized);
  let wasRodBroken = Boolean(th.rodBroken);
  let lastBackfires = gm.crankBurn.events || 0;
  let recording: { prev: RiderControls; startTick: number; entries: RiderInputEntry[] } | null = null;

  /** Смена настроек: сразу (между шагами — это граница тика) и в запись, с номером тика. */
  function applyConfigure(patch: EngineConfigPatch): void {
    const p = setCoreSettings(patch);
    if (!recording || !(p.tune || p.ambient || p.rider || p.sim)) return;
    const copy = JSON.parse(JSON.stringify(p)) as EngineConfigPatch;
    const tick = physicsClock.ticks;
    const last = recording.entries[recording.entries.length - 1];
    if (last && last.tick === tick) last.configure = { ...last.configure, ...copy };
    else recording.entries.push({ tick, configure: copy });
  }

  function applyInputs(inputs: RiderInputs | null | undefined): void {
    if (!inputs) return;
    // Органы управления: пишутся целиком (как их держит водитель), в запись — только изменения.
    if (inputs.controls) {
      takeControlChanges(controls, inputs.controls);
      applyRiderControls(controls);
    }
    const actions = inputs.actions && inputs.actions.length ? inputs.actions : null;
    if (actions) for (const a of actions) applyRiderAction(a);
    if (recording) {
      const changes = takeControlChanges(recording.prev, inputs.controls);
      if (changes || actions) {
        const entry: RiderInputEntry = { tick: physicsClock.ticks };
        if (changes) entry.controls = changes;
        if (actions) entry.actions = JSON.parse(JSON.stringify(actions));
        const last = recording.entries[recording.entries.length - 1];
        // Несколько вызовов до одного тика (кадр без тиков) — одна запись.
        if (last && last.tick === entry.tick) {
          if (entry.controls) last.controls = { ...last.controls, ...entry.controls };
          if (entry.actions) last.actions = [...(last.actions || []), ...entry.actions];
        } else recording.entries.push(entry);
      }
    }
  }

  /** События — по изменениям состояния после шага; физика о них не знает. */
  function collectEvents(): void {
    const tick = physicsClock.ticks;
    for (const e of wearEvents) {
      if (seenWearEvents.has(e)) continue;
      seenWearEvents.add(e);
      events.push({ tick, kind: "failure", part: e.part, failure: e.kind, title: e.title, cause: e.cause, rpm: e.rpm });
    }
    const seized = Boolean(th.seized);
    if (seized !== wasSeized) events.push({ tick, kind: seized ? "seized" : "unseized" });
    wasSeized = seized;
    const rod = Boolean(th.rodBroken);
    if (rod && !wasRodBroken) events.push({ tick, kind: "rodBroken" });
    wasRodBroken = rod;
    const bf = gm.crankBurn.events || 0;
    if (bf > lastBackfires) events.push({ tick, kind: "backfire", count: bf - lastBackfires });
    lastBackfires = bf;
    if (events.length > 1000) events = events.slice(-1000); // никто не читает — не копим бесконечно
  }

  const core: EngineCore = {
    platform: "yz125",
    init(build: EngineBuildSpec | null, tune: EngineTune | null, wear: WearSnapshot | null, opts: EngineInitOptions = {}): void {
      const patch: EngineConfigPatch = {};
      if (tune) patch.tune = tune;
      if (opts.ambient) patch.ambient = opts.ambient;
      if (opts.rider) patch.rider = opts.rider;
      if (opts.sim) patch.sim = opts.sim;
      setCoreSettings(patch);
      if (build && build.selection) {
        for (const [slot, id] of Object.entries(build.selection)) {
          if (!id || engineSelection[slot as SlotId] === id) continue;
          if (!setEnginePart(slot as SlotId, id)) throw new Error(`EngineCore.init: деталь «${id}» не ставится на место «${slot}»`);
        }
      }
      // Износ — как при загрузке из сохранения (через JSON: те же числа, что из хранилища),
      // но мимо хранилища: в браузере старый ключ износа больше не пишется (Э1.7).
      if (wear) applyWearSnapshot(JSON.parse(JSON.stringify(wear)));
      if (opts.seed != null) PhysicsRng.seed(opts.seed);
      // После init ядро в рабочем состоянии ещё до первого тика: газовая модель — сразу.
      prepareGasModel();
      simClock = 0;
      events = [];
    },
    configure(patch: EngineConfigPatch): void {
      applyConfigure(patch);
    },
    readSettings(): EngineSettings {
      return getCoreSettings();
    },
    step(dt: number, inputs?: RiderInputs | null): void {
      // Модельные часы кадра — как в orchestrator.js: начало шага, затем + dt.
      const start = simClock;
      simClock += dt;
      applyInputs(inputs);
      const r = stepEnginePhysics(dt, start);
      angleDeg = r.angleDeg;
      stepSimDt = r.simDt;
      collectEvents();
    },
    readOutputs(): EngineOutputs {
      const T = th.T;
      return {
        tick: physicsClock.ticks,
        simTimeSec: simClock,
        stepSimDt,
        crankAngleDeg: angleDeg,
        totalAngleRad: engine.totalAngle,
        rpm: engine.rpm,
        torqueNm: gm.avgTorque,
        powerW: gm.avgPower,
        imepPa: gm.lastImep,
        deliveryRatio: gm.deliveryRatio,
        trappingEfficiency: gm.trappingEfficiency,
        trappedAfr: gm.lastTrappedAfr,
        pCylPa: gm.vol.cyl.p,
        pCrankPa: gm.vol.crank.p,
        pIntakePa: gm.vol.intake.p,
        TCylK: gm.vol.cyl.T,
        temps: { headK: T.head, barrelK: T.barrel, crownK: T.crown, crankK: T.crank, pipeK: T.pipe },
        fuelFlowKgS: carbState.avgFuelFlow,
        bowlFuelKg: carbState.bowlFuel,
        misfires: gm.combustionStats.misfires,
        throttle: throttleHandle.position,
        clutchLever: drivetrain.lever,
        gear: drivetrain.gear,
        seized: Boolean(th.seized),
        rodBroken: Boolean(th.rodBroken),
        totals: { ...gm.totals },
        displacementM3: gm.displacement,
        revLimiterRpm: getRevLimiterRpm(),
        crankcaseCompressionRatio: gm.primaryCompressionRatio
      };
    },
    readWear: snapshotWear,
    readEvents(): EngineEvent[] {
      const out = events;
      events = [];
      return out;
    },
    connectLoad(load: DrivetrainLoad): void {
      // Тормоз стенда: идеальный регулятор держит вал (gas-model.js, fixedOmega).
      gm.fixedOmega = load.kind === "brake" ? (load.rpm * 2 * Math.PI) / 60 : null;
    },
    warmUp(): void {
      warmUpEngineThermal();
    },
    startInputRecording(): void {
      recording = { prev: { ...controls }, startTick: physicsClock.ticks, entries: [] };
      // Начальные настройки и органы управления — первой записью: повтор начинается с них.
      recording.entries.push({ tick: physicsClock.ticks, configure: getCoreSettings(), controls: { ...controls } });
    },
    stopInputRecording(): RiderInputRecord {
      const r = recording;
      recording = null;
      if (!r) return { v: 1, startTick: physicsClock.ticks, endTick: physicsClock.ticks, entries: [] };
      return { v: 1, startTick: r.startTick, endTick: physicsClock.ticks, entries: r.entries };
    }
  };
  REG.engineCore = core; // для отладки из консоли: TwostrokeRegistry.engineCore.readOutputs()
  return core;
}

export { createTwoStrokeCore, snapshotWear };
