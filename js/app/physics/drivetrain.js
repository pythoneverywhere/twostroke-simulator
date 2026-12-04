import { REG } from "../registry.ts";
import { addThermalHeat, getOilViscosityFactor } from "./thermal.js";
import { getWearClutchFactor } from "./wear.js";
import { clamp01 } from "./engine-geometry.ts";
import { coreInput } from "../../engine-core/env.ts";
import { FINAL, GEAR_TEETH, PRIMARY, getGearRatiosFromTeeth } from "../../engine-core/layout/yz125-layout.ts";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "drivetrainSpec", { get: () => drivetrainSpec, configurable: true, enumerable: true });
Object.defineProperty(REG, "drivetrain", { get: () => drivetrain, configurable: true, enumerable: true });
REG.isSimplifiedEngineModel = isSimplifiedEngineModel;
REG.isFullDrivetrainActive = isFullDrivetrainActive;
REG.getTotalDriveRatio = getTotalDriveRatio;
REG.getGearLabel = getGearLabel;
REG.requestGearShift = requestGearShift;
REG.resetDrivetrainMotion = resetDrivetrainMotion;
REG.beginDrivetrainFrame = beginDrivetrainFrame;
REG.drivetrainCrankStep = drivetrainCrankStep;
REG.endDrivetrainFrame = endDrivetrainFrame;
REG.getEffectiveCoolingAirSpeed = getEffectiveCoolingAirSpeed;
REG.describeDrivetrain = describeDrivetrain;

/**
 * Трансмиссия по мотивам Yamaha YZ125 (2005+): первичная передача шестернями 64/19 на корзину
 * мокрого многодискового сцепления, шестиступенчатая коробка постоянного зацепления,
 * цепь 13/48 на заднее колесо, мотоцикл с гонщиком.
 *
 * Работает только в полной модели двигателя (галочка «Упрощённая модель двигателя» снята).
 * Шаг вызывается из gasModelPhysicsStep на каждом физическом подшаге (10–25 мкс) вместо
 * свободного разгона коленвала.
 *
 * Степени свободы (все скорости ведомой стороны приведены к оси коленвала):
 *   ωe — коленвал + маховик + корзина сцепления (корзина всегда крутится от первички);
 *   ωh — ступица сцепления + первичный вал КПП (+ шестерни вторичного вала, если передача включена);
 *   φ  — закрутка упругой трансмиссии (демпфер корзины, цепь, боковины шины), приведена к колесу;
 *   ωw — заднее колесо; v — скорость мотоцикла.
 * Сцепление — сухое трение с запасом момента Tcap(рычаг, температура дисков): пока момент,
 * нужный для совместного вращения, меньше Tcap — диски сцеплены, иначе проскальзывают
 * с моментом Tcap. Шина — продольная сила по «магической формуле» от проскальзывания.
 */

const drivetrainSpec = {
  // Числа зубьев — из компоновки мотора (engine-core/layout/yz125-layout.ts): шестерни, которые
  // там стоят на валах, и задают передаточные числа.
  primary: PRIMARY.driven / PRIMARY.drive,       // первичная передача 64/19 (модуль 2, межосевое 83 мм)
  final: FINAL.rear / FINAL.front,               // цепь 520: 13 зубьев на выходе, 48 на колесе
  gears: getGearRatiosFromTeeth(),
  gearTeeth: GEAR_TEETH.map(([m, c]) => [m, c]), // [первичный, вторичный]
  wheelRadiusM: 0.33,                            // 100/90-19
  // Инерция колёс — в основном шина с камерой и обод на большом радиусе: заднее 110/90-19
  // (шина ≈5.5 кг на r ≈ 0.29 м, камера, обод 19″, спицы, звезда, диск) ≈0.6 кг·м²,
  // переднее 80/100-21 (шина ≈3.8 кг) ≈0.4 кг·м².
  wheelInertia: 0.6,                             // заднее колесо + звезда + диск, кг·м²
  frontWheelInertia: 0.4,                        // переднее колесо 80/100-21
  basketInertia: 0.0035,                         // корзина на валу КПП, кг·м² (к коленвалу ÷ primary²)
  hubInertia: 0.0024,                            // ступица, диски, первичный вал КПП
  counterInertia: 0.0022,                        // вторичный вал с шестернями
  // Сцепление: 8 фрикционных дисков, 5 пружин. Запас момента на валу КПП при отпущенном рычаге.
  clutchMaxTorqueShaft: 150,                     // Н·м на валу КПП (~2× максимального момента мотора × primary)
  clutchDragShaft: 0.35,                         // вязкое «ведение» мокрых дисков при выжатом рычаге
  clutchFreePlay: 0.22,                          // свободный ход рычага: до него диски сжаты полностью
  clutchFullOff: 0.78,                           // дальше — диски разведены
  clutchHeatCap: 900,                            // Дж/К: диски + корзина + масло рядом
  clutchCoolW: 3.2,                              // Вт/К теплоотдача в масло КПП
  clutchFadeK: 520,                              // выше — фрикционные накладки теряют трение
  // Упругость трансмиссии, приведённая к оси колеса.
  shaftStiffness: 4200,                          // Н·м/рад
  shaftDamping: 32,                              // Н·м·с/рад
  // Мотоцикл (YZ125 ≈ 94 кг с жидкостями) + гонщик.
  bikeMassKg: 94,
  defaultRiderKg: 75,
  wheelbaseM: 1.445,
  cogHeightM: 0.62,
  rearStaticShare: 0.52,
  cdA: 0.62,                                     // гонщик стоя на подножках
  // Грунт: сцепление шины и сопротивление качению.
  grip: 0.95,
  rollingCoef: 0.035,
  brakeRearTorque: 260,
  brakeFrontForce: 1150,
  shiftTime: 0.035,                              // кулачки выходят из зацепления и входят в новую передачу
  clutchPullSpeed: 9                             // 1/с — рычаг, который тянут мышью, идёт за указателем
};

const drivetrain = {
  gear: 0,               // 0 — нейтраль, 1..6
  targetGear: 0,
  shiftTimer: 0,
  drumAngle: 0,          // положение барабана переключения (визуально)
  lever: 0,              // рычаг сцепления: 0 — отпущен, 1 — выжат до руля
  leverKeyHold: false,
  leverPointer: false,
  leverPointerTarget: 0,
  brakeHold: false,
  omegaH: 0,             // ступица, приведённая к коленвалу, рад/с
  phi: 0,
  omegaW: 0,
  v: 0,
  locked: true,
  slipPower: 0,
  clutchTorque: 0,
  clutchCap: 0,
  clutchT: 293,
  wheelTorque: 0,
  tireForce: 0,
  accel: 0,
  hubAngle: 0,           // первичный вал КПП, рад (визуально)
  counterAngle: 0,       // вторичный вал
  wheelAngle: 0,
  distanceM: 0,
  wheelspin: 0,
  clunk: 0,              // удар кулачков при включении (визуально)
  lastShiftMsg: "",
  frame: null
};

/** Упрощённой модели у 2Т больше нет: мотор всегда полный YZ125 (у 4Т — своя подмена в fs-mode.js). */
function isSimplifiedEngineModel() {
  return false;
}

function isFullDrivetrainActive() {
  return !REG.isSimplifiedEngineModel();
}

function readDrivetrainNumber(id, fallback, min, max) {
  const v = Number(coreInput(id)?.value);
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

function getRiderMassKg() {
  return readDrivetrainNumber("riderMass", drivetrainSpec.defaultRiderKg, 0, 140);
}

/**
 * Скорость рычага сцепления (1/с) — и на выжим, и на отпускание, как у ручки газа:
 * ползунок 0..100 → 0.3…9 (полный ход за 3.3…0.11 с), квадратично — точнее на малых скоростях.
 */
function getClutchLeverSpeed() {
  const s = readDrivetrainNumber("clutchSpeed", 50, 0, 100) / 100;
  return 0.3 + s * s * 8.7;
}

function getCurrentGearRatio() {
  if (drivetrain.gear < 1 || drivetrain.shiftTimer > 0) return 0;
  return drivetrainSpec.gears[drivetrain.gear - 1];
}

/** Полное передаточное число коленвал → колесо (0 — нейтраль / идёт переключение). */
function getTotalDriveRatio() {
  const g = getCurrentGearRatio();
  return g > 0 ? drivetrainSpec.primary * g * drivetrainSpec.final : 0;
}

function getGearLabel(g = drivetrain.gear) {
  return g === 0 ? "N" : String(g);
}

/**
 * Порядок для клавиш Q/E: N – 1 – 2 – 3 – 4 – 5 – 6. (На самом барабане YZ нейтраль стоит
 * между 1-й и 2-й, «полщелчка»; с клавиатуры удобнее нейтраль ниже первой.)
 */
const GEAR_SEQUENCE = [0, 1, 2, 3, 4, 5, 6];

function requestGearShift(dir) {
  if (!REG.isFullDrivetrainActive()) return;
  const cur = drivetrain.shiftTimer > 0 ? drivetrain.targetGear : drivetrain.gear;
  const idx = GEAR_SEQUENCE.indexOf(cur);
  const next = GEAR_SEQUENCE[Math.max(0, Math.min(GEAR_SEQUENCE.length - 1, idx + dir))];
  if (next === cur) return;
  drivetrain.targetGear = next;
  // Кулачки выходят из зацепления: на время переключения привод разорван.
  drivetrain.gear = 0;
  drivetrain.shiftTimer = drivetrainSpec.shiftTime;
}

/** Органы управления в реальном времени: рычаг сцепления (Shift / мышь), тормоз. */
function updateClutchLever(dt) {
  const d = drivetrain;
  let target = d.leverKeyHold ? 1 : 0;
  if (d.leverPointer) target = d.leverPointerTarget;
  // Мышью рычаг идёт за указателем; с клавиатуры (Shift) — с заданной скоростью в обе стороны.
  const speed = d.leverPointer ? drivetrainSpec.clutchPullSpeed : getClutchLeverSpeed();
  if (target > d.lever) d.lever = Math.min(target, d.lever + speed * dt);
  else d.lever = Math.max(target, d.lever - speed * dt);
  const drumTarget = GEAR_SEQUENCE.indexOf(d.shiftTimer > 0 ? d.targetGear : d.gear);
  d.drumAngle += (drumTarget - d.drumAngle) * Math.min(1, dt * 22);
  d.clunk = Math.max(0, d.clunk - dt * 4);
}

/** Доля прижатия дисков пружинами по положению рычага (0..1). */
function getClutchEngagement(lever) {
  const s = drivetrainSpec;
  const x = clamp01((s.clutchFullOff - lever) / (s.clutchFullOff - s.clutchFreePlay));
  return x * x * (3 - 2 * x);
}

/** Коэффициент трения накладок от температуры (выгорание при перегреве). */
function getClutchFrictionFactor(T) {
  const over = Math.max(0, T - drivetrainSpec.clutchFadeK);
  return 1 / (1 + Math.pow(over / 90, 2));
}

function resetDrivetrainMotion() {
  const d = drivetrain;
  d.v = 0;
  d.omegaW = 0;
  d.phi = 0;
  d.omegaH = d.gear === 0 ? REG.gasModel.omega : 0;
  d.locked = d.gear === 0;
  d.distanceM = 0;
  d.accel = 0;
}

/** Параметры трансмиссии на кадр (DOM читается один раз, а не на каждом подшаге). */
function beginDrivetrainFrame(dt) {
  const s = drivetrainSpec;
  const d = drivetrain;
  if (d.shiftTimer > 0) {
    d.shiftTimer -= dt;
    if (d.shiftTimer <= 0) {
      d.shiftTimer = 0;
      d.gear = d.targetGear;
      if (d.gear > 0) d.clunk = 1;
    }
  }
  const ratio = getTotalDriveRatio();
  const gearR = getCurrentGearRatio();
  const p2 = s.primary * s.primary;
  const riderKg = getRiderMassKg();
  const mass = s.bikeMassKg + riderKg;
  const r = s.wheelRadiusM;
  const oil = typeof getOilViscosityFactor === "function" ? getOilViscosityFactor() : 1;
  const wearF = typeof getWearClutchFactor === "function" ? getWearClutchFactor() : 1;
  const engage = getClutchEngagement(d.lever) * getClutchFrictionFactor(d.clutchT) * wearF;
  d.frame = {
    ratio,
    gearR,
    mass,
    // Переднее колесо крутится вместе с мотоциклом — добавка к поступательной массе.
    massEff: mass + s.frontWheelInertia / (0.35 * 0.35),
    r,
    basketRef: s.basketInertia / p2,
    hubRef: (s.hubInertia + (gearR > 0 ? s.counterInertia / (gearR * gearR) : s.counterInertia * 0.3)) / p2,
    cap: (s.clutchMaxTorqueShaft * engage) / s.primary,
    drag: (s.clutchDragShaft * Math.min(2.5, oil)) / s.primary,
    // Барабан и шестерни в масле КПП: небольшое вязкое трение вала.
    hubDrag: (0.04 + 0.05 * Math.min(2.5, oil)) / s.primary,
    brake: d.brakeHold,
    slipEnergy: 0,
    time: 0
  };
  d.clutchCap = d.frame.cap;
}

/**
 * Один физический подшаг коленвала с трансмиссией. Возвращает новую угловую скорость коленвала.
 * torqueGas — момент газа на поршне, torqueFriction ≥ 0 — трение мотора (против вращения).
 */
function drivetrainCrankStep(dt, omegaE, torqueGas, torqueFriction, inertiaEngine, seized) {
  const s = drivetrainSpec;
  const d = drivetrain;
  const f = d.frame;
  if (!f) return omegaE;
  const Je = inertiaEngine + f.basketRef;
  const Jh = f.hubRef;
  const ratio = f.ratio;
  const r = f.r;
  // Упругая трансмиссия: момент на колесе от закрутки и разности скоростей.
  let torqueShaftW = 0;
  if (ratio > 0) {
    const rel = d.omegaH / ratio - d.omegaW;
    torqueShaftW = s.shaftStiffness * d.phi + s.shaftDamping * rel;
  }
  const torqueShaftH = ratio > 0 ? torqueShaftW / ratio : 0; // на ступице (к коленвалу)
  const hubDrag = f.hubDrag * Math.tanh(d.omegaH / 20);

  let newE = omegaE;
  let newH = d.omegaH;
  let clutchT = 0;
  const canLock = f.cap > 0.25 && !seized;
  if (seized) d.locked = false;
  if (d.locked && canLock) {
    // Совместное вращение: какой момент должны передать диски?
    const a = (torqueGas - torqueShaftH - hubDrag) / (Je + Jh);
    clutchT = Jh * a + torqueShaftH + hubDrag;
    if (Math.abs(clutchT) > f.cap) d.locked = false;
    else {
      let w = omegaE + a * dt;
      if (w > 0) w = Math.max(0, w - (torqueFriction / (Je + Jh)) * dt);
      else w = 0;
      newE = w;
      newH = w;
    }
  } else d.locked = false;
  if (!d.locked) {
    const slip = omegaE - d.omegaH;
    if (canLock) clutchT = f.cap * Math.sign(slip);
    else clutchT = (f.cap + f.drag) * Math.tanh(slip / 8);
    let w = omegaE + ((torqueGas - clutchT) / Je) * dt;
    if (w > 0) w = Math.max(0, w - (torqueFriction / Je) * dt);
    else w = 0;
    if (seized) w = 0;
    newE = w;
    newH = d.omegaH + ((clutchT - torqueShaftH - hubDrag) / Jh) * dt;
    const slipNew = newE - newH;
    if (canLock && (slipNew === 0 || Math.sign(slipNew) !== Math.sign(slip))) {
      // Скорости сравнялись — диски схватились (сохраняем момент импульса).
      const wc = Math.max(0, (Je * newE + Jh * newH) / (Je + Jh));
      newE = wc;
      newH = wc;
      d.locked = true;
    } else {
      f.slipEnergy += Math.abs(clutchT * slip) * dt;
    }
  }
  if (ratio <= 0 && newH < 0) newH = 0;
  d.clutchTorque = clutchT;

  // Колесо, шина, мотоцикл.
  const mass = f.mass;
  const wheelSlipV = d.omegaW * r - d.v;
  const kappa = wheelSlipV / Math.max(1.5, Math.abs(d.v));
  // Перераспределение веса при разгоне (без отрыва переднего колеса).
  const nRear = Math.max(0, Math.min(mass * 9.81, mass * 9.81 * s.rearStaticShare + (mass * d.accel * s.cogHeightM) / s.wheelbaseM));
  const B = 9, C = 1.6;
  const tireF = s.grip * nRear * Math.sin(C * Math.atan(B * kappa));
  let wNew = d.omegaW + ((torqueShaftW - tireF * r) / s.wheelInertia) * dt;
  let vNew = d.v;
  const roll = s.rollingCoef * mass * 9.81;
  const aero = 0.5 * 1.18 * s.cdA * d.v * d.v;
  vNew += ((tireF - aero) / f.massEff) * dt;
  // Сопротивление качению и тормоза — сухое трение: останавливают, но не толкают назад.
  let resist = roll + (f.brake ? s.brakeFrontForce : 0);
  if (vNew > 0) vNew = Math.max(0, vNew - (resist / f.massEff) * dt);
  else vNew = Math.min(0, vNew + (resist / f.massEff) * dt);
  if (f.brake) {
    const dw = (s.brakeRearTorque / s.wheelInertia) * dt;
    wNew = wNew > 0 ? Math.max(0, wNew - dw) : Math.min(0, wNew + dw);
  }
  // Назад мотоцикл не едет (уклонов нет): обратный ход — только из колебаний трансмиссии.
  if (vNew < 0) vNew = 0;
  if (ratio > 0) d.phi += (d.omegaH / ratio - d.omegaW) * dt;
  else d.phi *= Math.max(0, 1 - dt * 200);
  // dt = 0 бывает (сброс физики, совпавшие метки кадров в Firefox): 0/0 давало NaN во всей модели.
  if (dt > 0) d.accel += ((vNew - d.v) / dt - d.accel) * Math.min(1, dt * 40);
  d.omegaH = newH;
  d.omegaW = wNew;
  d.v = vNew;
  d.wheelTorque = torqueShaftW;
  d.tireForce = tireF;
  d.wheelspin = wheelSlipV;
  d.hubAngle -= (newH / s.primary) * dt;
  const gearR = f.gearR;
  if (gearR > 0) d.counterAngle += (newH / s.primary / gearR) * dt;
  else d.counterAngle += d.omegaW * s.final * dt;
  d.wheelAngle += d.omegaW * dt;
  d.distanceM += d.v * dt;
  f.time += dt;
  return newE;
}

/** Конец кадра: тепло проскальзывания в диски, их остывание. */
function endDrivetrainFrame(dt) {
  const s = drivetrainSpec;
  const d = drivetrain;
  const f = d.frame;
  if (!f) return;
  const slipP = f.time > 0 ? f.slipEnergy / f.time : 0;
  d.slipPower += (slipP - d.slipPower) * Math.min(1, dt * 8);
  const amb = typeof REG.engineThermal !== "undefined" ? REG.engineThermal.ambientK : 293;
  // Масло КПП греется от картера.
  const oilT = typeof REG.engineThermal !== "undefined" ? amb + 0.55 * (REG.engineThermal.T.crank - amb) : amb;
  const accel = typeof REG.engineThermal !== "undefined" ? Math.max(1, REG.engineThermal.accel) : 1;
  // Нагрев идёт в реальном времени (тепло проскальзывания), остывание — с ускорением тепловых процессов.
  d.clutchT += (f.slipEnergy - s.clutchCoolW * (d.clutchT - oilT) * f.time * accel) / s.clutchHeatCap;
  d.clutchT = Math.max(amb - 1, Math.min(1200, d.clutchT));
  if (typeof addThermalHeat === "function" && f.slipEnergy > 0) addThermalHeat("crank", 0.15 * f.slipEnergy);
}

/** Обдув рёбер, м/с: в полной модели — скорость мотоцикла, в упрощённой (мотор на стенде) — нет. */
function getEffectiveCoolingAirSpeed() {
  if (!REG.isFullDrivetrainActive()) return 0;
  return Math.max(0, drivetrain.v);
}

function describeDrivetrain() {
  const d = drivetrain;
  const notes = [];
  if (d.shiftTimer > 0) notes.push("переключение…");
  if (d.lever > 0.6) notes.push("сцепление выжато");
  else if (!d.locked && d.clutchCap > 0.25 && getTotalDriveRatio() > 0) notes.push("пробуксовка сцепления");
  if (d.clutchT > drivetrainSpec.clutchFadeK) notes.push("сцепление перегрето — ведёт и буксует");
  if (Math.abs(d.wheelspin) > 1.5 && d.v < 25) notes.push(d.wheelspin > 0 ? "пробуксовка колеса" : "колесо юзит");
  if (d.brakeHold) notes.push("тормоз");
  return notes.join(", ");
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.drivetrain = drivetrain;

Object.defineProperty(REG, "drivetrainSpec", { value: drivetrainSpec, writable: false, configurable: true, enumerable: true });
Object.defineProperty(REG, "drivetrain", { value: drivetrain, writable: false, configurable: true, enumerable: true });

export { GEAR_SEQUENCE, beginDrivetrainFrame, describeDrivetrain, drivetrain, drivetrainCrankStep, drivetrainSpec, endDrivetrainFrame, getClutchEngagement, getClutchFrictionFactor, getClutchLeverSpeed, getCurrentGearRatio, getEffectiveCoolingAirSpeed, getGearLabel, getRiderMassKg, getTotalDriveRatio, isFullDrivetrainActive, isSimplifiedEngineModel, readDrivetrainNumber, requestGearShift, resetDrivetrainMotion, updateClutchLever };
