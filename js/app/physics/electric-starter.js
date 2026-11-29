/**
 * Электростартер (включается в настройках вместо кикстартера).
 *
 * Схема как у современных кроссовых 2Т (KTM/Husqvarna 250–300 с e-start):
 *   АКБ 12 В (AGM 4 А·ч) → тяговое реле (соленоид под сиденьем) → коллекторный мотор
 *   постоянного тока с постоянными магнитами (~0.45 кВт) → шестерня мотора 9 зуб. → двойная
 *   промежуточная 42/12 → шестерня 70 зуб. на муфте свободного хода (обгонная муфта) на
 *   коленвале. Общее передаточное 42/9 · 70/12 = 27.2.
 *
 * Мотор: U = E + R·I + L·dI/dt, E = Ke·ω, M = Kt·I (Kt = Ke в СИ). Ток ограничен
 * сопротивлением якоря, щёток, проводов и внутренним сопротивлением АКБ, поэтому напряжение
 * на клеммах проседает под нагрузкой (≈10 В при пусковом токе ~140 А) и ещё немного —
 * поляризацией пластин (восстанавливается за ~0.1 с после снятия нагрузки). Медь якоря греется
 * током: R растёт на 0.39 %/K — долгая прокрутка слабеет.
 *
 * Обгонная муфта передаёт момент только от мотора к коленвалу: пока мотор «догоняет» вал,
 * они вращаются как одно целое (инерция якоря, приведённая через i², добавляется к валу);
 * завёлся двигатель и вал обогнал мотор — муфта проскальзывает, мотор разгружается и
 * воет выше, а после отпускания кнопки выбегает сам. Если вал остановился, а якорь ещё
 * крутится, муфта заклинивает с ударом (обмен моментом импульса).
 *
 * Реле: втягивается выше ~7.8 В, отпадает ниже ~6.3 В. Разряженная АКБ под пусковым током
 * проседает ниже напряжения отпускания — реле начинает «трещать» (цикл втянулось → просадка →
 * отпало → напряжение восстановилось). В полной модели — блокировка: на передаче стартер
 * крутит только с выжатым сцеплением (датчик рычага), как на настоящих мотоциклах.
 *
 * Работающий двигатель подзаряжает АКБ от генератора (до ~4 А выше 2000 об/мин).
 */

const ELECTRIC_STARTER_STORAGE_KEY = "twostroke.electric-starter.v1";

const starterSpec = {
  ratio: (42 / 9) * (70 / 12), // ≈27.2: мотор → коленвал
  pinionTeeth: 9,
  idlerBig: 42,
  idlerSmall: 12,
  crankGearTeeth: 70,
  eff: 0.85,           // КПД двух зубчатых пар и муфты
  Ke: 0.0086,          // В·с/рад (= Kt, Н·м/А): ≈13 500 об/мин без нагрузки
  Rm20: 0.058,         // якорь + щётки при 20 °C, Ом
  Rwire: 0.011,        // плюсовой провод, контакты реле, масса
  L: 45e-6,            // индуктивность якоря, Гн
  Jm: 1.5e-5,          // якорь, кг·м² (приведённая к валу: 1.5e-5·27.2² ≈ 0.011)
  Tf0: 0.075,          // трение щёток и подшипников, Н·м
  cv: 9e-6,            // вязкое трение, Н·м·с/рад
  battAh: 4,
  battR0: 0.018,       // внутреннее сопротивление заряженной АКБ, Ом
  polR0: 0.012,        // поляризация пластин: сопротивление и постоянная времени
  polTau: 0.09,
  relayPullV: 7.8,
  relayDropV: 6.3,
  relayPullT: 0.012,   // время втягивания реле, с
  relayDropT: 0.007,   // время отпускания
  coilA: 3.5,          // ток обмотки реле, А
  heatCap: 160,        // теплоёмкость якоря, Дж/К
  coolG: 0.55,         // теплоотдача корпуса, Вт/К
  hotK: 273.15 + 150,  // «пахнет лаком»: подсказка дать остыть
  chargeMaxA: 4.2      // генератор
};

const electricStarter = {
  buttonKey: false,      // клавиша K (держать)
  buttonPointer: false,  // жёлтая кнопка на руле (мышь / палец)
  relay: false,          // контакты тягового реле замкнуты
  relayTimer: 0,         // накопленное время до смены состояния реле
  omegaM: 0,             // якорь, рад/с
  angleM: 0,             // угол якоря (для рисунка), рад
  current: 0,            // ток мотора, А
  vTerm: 12.7,           // напряжение на клеммах АКБ, В
  vPol: 0,               // падение на поляризации пластин, В
  soc: 1,                // заряд АКБ 0..1
  tempK: 293.15,         // температура якоря
  engaged: false,        // обгонная муфта заклинена (мотор ведёт вал)
  interlock: false,      // блокировка: передача включена, сцепление не выжато
  // Средние за кадр — для интерфейса.
  uiCurrent: 0,
  uiV: 12.7,
  uiRpm: 0,
  frameI: 0, frameV: 0, frameT: 0,
  saveT: 0
};

function isElectricStarterEnabled() {
  const el = document.getElementById("electricStarter");
  return Boolean(el && el.checked);
}

function isStarterButtonPressed() {
  return electricStarter.buttonKey || electricStarter.buttonPointer;
}

/** Напряжение холостого хода АКБ по заряду (свинцово-кислотная AGM). */
function getStarterBatteryOcv(soc) {
  const s = clamp01(soc);
  // 11.8 В пустая … 12.9 В полная, у самого дна — круче.
  return 11.0 + 0.8 * Math.sqrt(s) + 1.1 * s;
}

function getStarterBatteryR(soc) {
  const d = 1 - clamp01(soc);
  return starterSpec.battR0 * (1 + 2.5 * d * d + 6 * Math.pow(d, 6));
}

function getStarterMotorR() {
  return starterSpec.Rm20 * (1 + 0.0039 * (electricStarter.tempK - 293.15));
}

/** Блокировка стартера: на передаче — только с выжатым сцеплением. */
function isStarterInterlocked() {
  if (typeof isFullDrivetrainActive !== "function" || !isFullDrivetrainActive()) return false;
  const d = drivetrain;
  const inGear = d.gear !== 0 || d.shiftTimer > 0;
  return inGear && d.lever < 0.75;
}

function loadElectricStarterState() {
  try {
    const raw = JSON.parse(localStorage.getItem(ELECTRIC_STARTER_STORAGE_KEY) || "null");
    if (raw && Number.isFinite(raw.soc)) electricStarter.soc = clamp01(raw.soc);
  } catch {
    // хранилище недоступно
  }
}

function saveElectricStarterState() {
  try {
    localStorage.setItem(ELECTRIC_STARTER_STORAGE_KEY, JSON.stringify({ soc: Math.round(electricStarter.soc * 10000) / 10000 }));
  } catch {
    // хранилище недоступно
  }
}

function chargeStarterBattery() {
  electricStarter.soc = 1;
  saveElectricStarterState();
  updateElectricStarterReadout(true);
}

/** Параметры на кадр (DOM — один раз за кадр). Возвращает null, если стартера нет. */
function beginElectricStarterFrame() {
  const s = electricStarter;
  if (!isElectricStarterEnabled()) {
    s.relay = false;
    s.current = 0;
    s.omegaM = 0;
    s.engaged = false;
    if (typeof engineSound !== "undefined") engineSound.setStarter(0, 0, 0);
    return null;
  }
  s.interlock = isStarterInterlocked();
  s.frameI = 0;
  s.frameV = 0;
  s.frameT = 0;
  const editor = typeof isGeometryEditorActive === "function" && isGeometryEditorActive();
  return { want: isStarterButtonPressed() && !s.interlock && !editor };
}

/** Тяговое реле: втягивается/отпадает с задержкой, порог — напряжение на обмотке. */
function stepStarterRelay(dt, want) {
  const s = electricStarter;
  const sp = starterSpec;
  const coilV = s.vTerm;
  const shouldClose = want && coilV >= (s.relay ? sp.relayDropV : sp.relayPullV);
  if (shouldClose === s.relay) {
    s.relayTimer = 0;
    return;
  }
  s.relayTimer += dt;
  if (s.relayTimer < (shouldClose ? sp.relayPullT : sp.relayDropT)) return;
  s.relayTimer = 0;
  s.relay = shouldClose;
  // Щелчок якоря реле (замыкание громче: якорь бьёт по упору и контакты дребезжат).
  if (typeof engineSound !== "undefined") engineSound.impulse(3, shouldClose ? 1 : 0.45);
}

/**
 * Подшаг стартера до интегрирования коленвала.
 * omegaE — скорость вала, engineTorque — момент газа минус трение, inertia — инерция вала.
 * Возвращает { torque, inertia, omegaE } — добавку к моменту и инерции и (после удара муфты)
 * скорость вала.
 */
function electricStarterSubstep(dt, F, omegaE, engineTorque, inertia, seized) {
  const s = electricStarter;
  const sp = starterSpec;
  const res = { torque: 0, inertia: 0, omegaE };
  stepStarterRelay(dt, F.want);

  const ocv = getStarterBatteryOcv(s.soc);
  const Rb = getStarterBatteryR(s.soc);
  const Rm = getStarterMotorR();
  const Rtot = Rb + Rm + sp.Rwire;
  const ratio = sp.ratio;
  const Jref = sp.Jm * ratio * ratio;

  // Обгонная муфта: якорь крутится быстрее вала (вал встал раньше) — заклинивает с ударом.
  let wc = omegaE * ratio;
  if (s.omegaM > wc + 2 && !seized) {
    const wE = (inertia * omegaE + (Jref * s.omegaM) / ratio) / (inertia + Jref);
    const dw = s.omegaM / ratio - wE;
    if (typeof engineSound !== "undefined") engineSound.impulse(4, Math.min(2, dw / 25));
    res.omegaE = wE;
    wc = wE * ratio;
    s.omegaM = wc;
  } else if (seized && s.omegaM > wc) {
    // Вал заклинен: якорь упирается через муфту в неподвижный вал.
    if (s.omegaM > 30 && typeof engineSound !== "undefined") engineSound.impulse(4, Math.min(2, s.omegaM / 400));
    s.omegaM = wc;
  }

  // Ток якоря (неявная схема: устойчиво при любом шаге). Разомкнутое реле — тока нет.
  const vSrc = s.relay ? ocv - s.vPol : 0;
  const coupledCandidate = s.omegaM >= wc - 1;
  const wForEmf = coupledCandidate ? wc : s.omegaM;
  if (s.relay) {
    s.current = (s.current + (dt / sp.L) * (vSrc - sp.Ke * wForEmf)) / (1 + (dt * Rtot) / sp.L);
    if (s.current < 0) s.current = 0; // обратного тока нет: мотор не генерирует в АКБ выше холостого
  } else {
    s.current = 0;
  }
  const I = s.current;

  const motorT = (w) => sp.Ke * I - sp.Tf0 * Math.tanh(w / 3) - sp.cv * w;
  s.engaged = false;
  if (coupledCandidate && !seized) {
    // Догоняет ли мотор вал? Сравниваем свободные ускорения (в единицах вала).
    const aMotor = motorT(wc) / sp.Jm / ratio;
    const aEngine = engineTorque / Math.max(1e-6, inertia);
    if (aMotor >= aEngine && (I > 0.5 || wc > 1)) {
      s.engaged = true;
      res.torque = motorT(wc) * ratio * (motorT(wc) > 0 ? sp.eff : 1 / sp.eff);
      res.inertia = Jref;
    }
  }
  if (!s.engaged) {
    // Свободный якорь: разгоняется током или выбегает на трении щёток.
    let w = s.omegaM + (motorT(s.omegaM) / sp.Jm) * dt;
    if (w < 0 || (s.omegaM <= 0 && sp.Ke * I < sp.Tf0)) w = 0;
    if (seized) w = Math.min(w, wc);
    s.omegaM = w;
  }

  // АКБ: разряд стартером и реле, заряд генератором работающего двигателя.
  const rpm = (res.omegaE * 60) / (2 * Math.PI);
  const coil = F.want ? sp.coilA : 0;
  const charge = rpm > 1200 ? sp.chargeMaxA * clamp01((rpm - 1200) / 1800) * clamp01((1 - s.soc) * 20) : 0;
  const iBatt = I + coil - charge;
  s.soc = clamp01(s.soc - (iBatt * dt) / (sp.battAh * 3600));
  const dSoc = 1 - s.soc;
  const polTarget = iBatt * sp.polR0 * (1 + 4 * dSoc * dSoc);
  s.vPol += (polTarget - s.vPol) * Math.min(1, dt / sp.polTau);
  s.vTerm = ocv - iBatt * Rb - s.vPol;

  // Нагрев якоря током.
  const Tamb = typeof engineThermal !== "undefined" && engineThermal.ambientK ? engineThermal.ambientK : 293.15;
  s.tempK += ((I * I * Rm - sp.coolG * (s.tempK - Tamb)) / sp.heatCap) * dt;

  s.frameI += I * dt;
  s.frameV += s.vTerm * dt;
  s.frameT += dt;
  return res;
}

/** После шага вала: якорь, сцепленный муфтой, идёт со скоростью вала. Звук стартера. */
function electricStarterAfterSubstep(dt, omegaE) {
  const s = electricStarter;
  const sp = starterSpec;
  if (s.engaged) s.omegaM = Math.max(0, omegaE * sp.ratio);
  s.angleM = (s.angleM + s.omegaM * dt) % (Math.PI * 2 * 1000);
  if (typeof engineSound !== "undefined") {
    // Нагрузка на зубья: момент мотора (для воя шестерён).
    const load = s.engaged ? Math.max(0, sp.Ke * s.current - sp.Tf0) / (sp.Ke * 200) : 0;
    engineSound.setStarter(s.omegaM / (2 * Math.PI), s.current, load);
  }
}

/** Конец кадра: средние для интерфейса, сохранение заряда. */
function endElectricStarterFrame(dtReal) {
  const s = electricStarter;
  if (s.frameT > 0) {
    const k = Math.min(1, dtReal * 10);
    s.uiCurrent += (s.frameI / s.frameT - s.uiCurrent) * k;
    s.uiV += (s.frameV / s.frameT - s.uiV) * k;
  }
  s.uiRpm += ((s.omegaM * 60) / (2 * Math.PI) - s.uiRpm) * Math.min(1, dtReal * 10);
  s.saveT += dtReal;
  if (s.saveT > 5) {
    s.saveT = 0;
    saveElectricStarterState();
  }
}

/** Мотор стартера на сцене стоит на месте вала кикстартера. */
function getElectricStarterPosition() {
  const full = typeof isFullDrivetrainActive === "function" && isFullDrivetrainActive();
  if (full) {
    const kg = getFullKickGeom();
    return { x: kg.pivot.x, y: kg.pivot.y, k: getTransmissionLayout().k, cableDir: -1 };
  }
  const p = getKickStarterPivotPosition();
  const k = 1 / Math.max(1e-6, (gasModel.mPerPx || 0.00035) * 1000);
  return { x: p.x - 6, y: p.y - 2, k, cableDir: 1 };
}

let starterReadoutLast = 0;
function updateElectricStarterReadout(force) {
  const now = performance.now();
  if (!force && now - starterReadoutLast < 150) return;
  starterReadoutLast = now;
  const s = electricStarter;
  const on = isElectricStarterEnabled();
  document.body.classList.toggle("estart-on", on);
  const hud = document.getElementById("hudBattery");
  const cranking = s.relay || s.uiCurrent > 2;
  if (hud) {
    hud.textContent = cranking
      ? `${s.uiV.toFixed(1)} В · ${Math.round(s.uiCurrent)} А`
      : `${s.uiV.toFixed(1)} В · ${Math.round(s.soc * 100)}%`;
    hud.classList.toggle("warn", s.soc < 0.25 || (cranking && s.uiV < 8));
  }
  const el = document.getElementById("starterReadout");
  if (!el || el.offsetParent === null) return;
  const lines = [
    `АКБ: ${s.uiV.toFixed(2)} В, заряд ${Math.round(s.soc * 100)}% (${(s.soc * starterSpec.battAh).toFixed(2)} А·ч), ЭДС ${getStarterBatteryOcv(s.soc).toFixed(2)} В, внутр. сопротивление ${(getStarterBatteryR(s.soc) * 1000).toFixed(0)} мОм`,
    `Реле: ${s.relay ? "замкнуто" : "разомкнуто"}${s.interlock && isStarterButtonPressed() ? " — блокировка: выжмите сцепление или включите нейтраль" : ""}`,
    `Мотор: ${Math.round(s.uiRpm)} об/мин, ток ${Math.round(s.uiCurrent)} А, якорь ${Math.round(s.tempK - 273.15)} °C${s.tempK > starterSpec.hotK ? " — перегрет, дайте остыть" : ""}`,
    `Муфта свободного хода: ${s.engaged ? "ведёт коленвал" : s.omegaM > 1 ? "обгон (мотор свободен)" : "—"}`
  ];
  el.textContent = lines.join("\n");
}

loadElectricStarterState();
window.addEventListener("beforeunload", saveElectricStarterState);
{
  const btn = document.getElementById("starterChargeBtn");
  if (btn) btn.addEventListener("click", chargeStarterBattery);
  const cb = document.getElementById("electricStarter");
  if (cb) cb.addEventListener("change", () => {
    electricStarter.buttonKey = false;
    electricStarter.buttonPointer = false;
    updateElectricStarterReadout(true);
  });
}

window.TwostrokeModules = window.TwostrokeModules || {};
window.TwostrokeModules.electricStarter = electricStarter;
