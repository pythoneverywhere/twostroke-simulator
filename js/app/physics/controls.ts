import { coreInput } from "../../engine-core/env.ts";
import { REG } from "../registry.ts";
import { CHAMBER_RATIO_AVG_WINDOW_MS, engine, kickStarter, throttleHandle } from "./engine-state.ts";

REG.getIdleThrottleBase = getIdleThrottleBase;

// Винт холостого хода — упор золотника: 1 оборот ≈ 0.5% подъёма (≈0.2 мм у диффузора 38 мм;
// винт упирается в косой срез золотника, поэтому подъём меньше шага резьбы). Сечение под
// плоским золотником — сегмент круга (getThrottleArea), на штатных 0.8 оборота ≈1.4 мм² щели
// плюс подсос мимо золотника.
const IDLE_SCREW_PERCENT_PER_TURN = 0.5;

function getIdleScrewTurns() {
  const v = Number(coreInput("idleScrew")?.value);
  return Number.isFinite(v) ? Math.max(0, Math.min(5, v)) : REG.CARB_DEFAULTS.idleScrewTurns;
}

function getIdleThrottleBase() {
  return (getIdleScrewTurns() * IDLE_SCREW_PERCENT_PER_TURN) / 100;
}

const KICK_LEG_TORQUE_MAX = 21;

// рад/с педали
const KICK_LEG_GAIN = 2.0;

// дольше нога педаль не давит
const kickDrive: { budget: number; omegaT: number; tLeft: number } = { budget: 0, omegaT: 0, tLeft: 0 };

/** Момент ноги на коленвале за физический подшаг, Н·м (omega — рад/с вала). */
function kickStarterTorque(dt: number, omega: number): number {
  if (!(kickDrive.budget > 0) || !(kickDrive.tLeft > 0)) {
    kickDrive.budget = 0;
    return 0;
  }
  kickDrive.tLeft -= dt;
  const wT = kickDrive.omegaT;
  const engaged = omega < wT;
  // Педаль идёт вместе с валом, пока храповик зацеплен, иначе — со скоростью ноги.
  kickDrive.budget -= (engaged ? Math.max(0, omega) : wT) * dt;
  if (!engaged) return 0;
  return Math.min(KICK_LEG_TORQUE_MAX, KICK_LEG_GAIN * (wT - omega));
}

function getThrottle(): number {
  return throttleHandle.position;
}

function recordChamberRatioSample(airFuelRatio: number, sampleTimeMs: number): void {
  if (!Number.isFinite(airFuelRatio) || airFuelRatio <= 0) return;
  engine.chamberRatioSamples.push({ timeMs: sampleTimeMs, ratio: airFuelRatio });
  const minTimeMs = sampleTimeMs - CHAMBER_RATIO_AVG_WINDOW_MS;
  while (engine.chamberRatioSamples.length > 0 && engine.chamberRatioSamples[0].timeMs < minTimeMs) {
    engine.chamberRatioSamples.shift();
  }
}

function getThrottleHandleSpeed(): number {
  const slider = Math.max(0, Math.min(100, Number(coreInput("throttle")?.value)));
  return 0.35 + (slider / 100) * 8.75;
}

function updateKickStarter(dt: number): void {
  if (!kickStarter.isHolding) {
    kickStarter.press = Math.max(0, kickStarter.press - dt * 9.5);
  }
  kickStarter.flash = Math.max(0, kickStarter.flash - dt * 2.4);
  // Складная педаль кикстартера YZ: откидывается, когда за рычаг берутся (мышь / K),
  // и складывается обратно, когда рычаг вернулся вверх и его отпустили.
  const holdT = Math.max(0, (kickStarter.unfoldHoldT || 0) - dt);
  kickStarter.unfoldHoldT = holdT;
  const want = kickStarter.isHolding || kickStarter.press > 0.03 || holdT > 0;
  const u = kickStarter.unfold || 0;
  kickStarter.unfold = want ? Math.min(1, u + dt * 4.5) : Math.max(0, u - dt * 2.2);
}

function updateThrottleHandle(dt: number): void {
  const speed = getThrottleHandleSpeed();
  const idle = REG.getIdleThrottleBase();
  let target = idle;
  if (throttleHandle.isKeyHolding) target = 1;
  else if (throttleHandle.isHolding) {
    const p = throttleHandle.pointerTarget;
    target = p !== null && Number.isFinite(p) ? Math.max(idle, p) : 1;
  }
  const dir = target > throttleHandle.position ? 1 : -1;
  const delta = speed * dt * dir;
  if (dir > 0) throttleHandle.position = Math.min(target, throttleHandle.position + delta);
  else throttleHandle.position = Math.max(target, throttleHandle.position + delta);
}

export { IDLE_SCREW_PERCENT_PER_TURN, KICK_LEG_GAIN, KICK_LEG_TORQUE_MAX, getIdleScrewTurns, getIdleThrottleBase, getThrottle, getThrottleHandleSpeed, kickDrive, kickStarterTorque, recordChamberRatioSample, updateKickStarter, updateThrottleHandle };
