import { REG } from "../registry.ts";
import { airScrewInput, idleScrewInput, isMobileDevice, mainJetInput, needleClipInput, pilotJetInput } from "../core.js";
import { setStatText } from "../../ui/hud/stats.ts";
import { getIdleScrewTurns, getThrottle } from "../physics/controls.ts";
import { isSettingsPaneVisible } from "../dom/settings-menu.js";
import { carbSpec, carbState, getBowlFuelLevelM } from "../physics/carburetor.ts";
import { areaToJetNumber, floatCloseLevel, needleDiameterAt } from "../../engine-core/carb-model.ts";

/**
 * Сохранение настроек панели между запусками (localStorage) и подписи значений ползунков.
 * Сохраняются все поля с атрибутом data-persist.
 */
// v2: новые значения по умолчанию (подобраны на стенде) — старые сохранения v1 не читаются.
const USER_SETTINGS_STORAGE_KEY = "twostroke.user-settings.v2";

function readUserSettings() {
  try {
    const raw = localStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeUserSettings(settings) {
  try {
    localStorage.setItem(USER_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Хранилище недоступно (приватный режим и т.п.) — настройки живут до перезагрузки.
  }
}

function getPersistedInputs() {
  return Array.from(document.querySelectorAll("input[data-persist]"));
}

function saveUserSettingsFromInputs() {
  const settings = readUserSettings();
  for (const input of getPersistedInputs()) {
    settings[input.id] = input.type === "checkbox" ? input.checked : Number(input.value);
  }
  writeUserSettings(settings);
}

// Миграции сохранённых настроек без сброса остальных значений.
const USER_SETTINGS_REVISION = 5;

// Поля карбюратора 2Т; при переходе на физическую модель (rev 5) их прежние значения не переносятся:
// номера жиклёров прежней модели к реальным деталям PWK38S отношения не имели.
const CARB_INPUT_IDS = ["idleScrew", "airScrew", "pilotJet", "mainJet", "mainAirJet", "needleClip", "needleD", "needleTaper", "cutaway", "floatHeight", "powerJet"];

/** На телефоне по умолчанию — упрощённые физика и модель двигателя (слабее процессор, меньше экран). */
const MOBILE_DEFAULT_CHECKED = ["simplifiedPhysics"];

function applyMobileDefaults() {
  if (!isMobileDevice) return;
  for (const id of MOBILE_DEFAULT_CHECKED) {
    const el = document.getElementById(id);
    if (!el) continue;
    // defaultChecked — чтобы и «По умолчанию» в разделах возвращал упрощённый вариант.
    el.defaultChecked = true;
    el.checked = true;
  }
}

function migrateUserSettings(settings) {
  const rev = Number(settings._rev) || 2;
  if (rev < 3) {
    // Ускорение тепловых процессов: по умолчанию теперь ×1 (реальное время), максимум ×10.
    delete settings.thermalAccel;
    // «Скорость отпускания сцепления» заменена скоростью рычага в обе стороны (смысл другой — не переносим).
    delete settings.clutchReleaseSpeed;
  }
  if (rev < 4 && isMobileDevice) {
    // Новые значения по умолчанию для телефона — прежний сохранённый выбор (с ПК-умолчаний) не переносим.
    for (const id of MOBILE_DEFAULT_CHECKED) delete settings[id];
  }
  if (rev < 5) {
    for (const id of CARB_INPUT_IDS) if (id !== "idleScrew") delete settings[id];
  }
  settings._rev = USER_SETTINGS_REVISION;
  return settings;
}

function restoreUserSettingsToInputs() {
  applyMobileDefaults();
  const settings = migrateUserSettings(readUserSettings());
  writeUserSettings(settings);
  for (const input of getPersistedInputs()) {
    if (!(input.id in settings)) continue;
    const v = settings[input.id];
    if (input.type === "checkbox") {
      if (typeof v === "boolean") input.checked = v;
    } else if (Number.isFinite(Number(v))) {
      input.value = String(v);
    }
  }
}

function formatTurns(v) {
  return `${Number(v).toFixed(Number.isInteger(v * 2) ? 1 : 2)} об`;
}

function updateCarbSettingLabels() {
  const s = REG.getCarbSettings();
  const idleTurns = getIdleScrewTurns();
  setStatText("idleScrewValue", `${formatTurns(idleTurns)} (золотник ${(REG.getIdleThrottleBase() * 100).toFixed(1)}%)`);
  const D = REG.CARB_DEFAULTS;
  const vs = (v, d, lean) => (v === d ? "штатно" : (v > d) === lean ? "беднее" : "богаче");
  setStatText("airScrewValue", `${formatTurns(s.airScrewTurns)} (${vs(s.airScrewTurns, D.airScrewTurns, true)})`);
  setStatText("pilotJetValue", `#${s.pilotJet} (Ø${(s.pilotJet / 100).toFixed(2)} мм)`);
  setStatText("mainJetValue", `#${s.mainJet} (Ø${(s.mainJet / 100).toFixed(2)} мм)`);
  setStatText("mainAirJetValue", `#${s.mainAirJet} (${vs(s.mainAirJet, D.mainAirJet, true)} вверху)`);
  setStatText("powerJetValue", s.powerJet > 0 ? `#${s.powerJet}` : "заглушен");
  setStatText("needleClipValue", `${s.needleClip} (${vs(s.needleClip, D.needleClip, false)})`);
  setStatText("needleDValue", `${s.needleD.toFixed(3)} мм (${vs(s.needleD, D.needleD, true)} до 1/4)`);
  setStatText("needleTaperValue", `${s.needleTaper.toFixed(2)}° на сторону`);
  setStatText("cutawayValue", `#${s.cutaway} (${vs(s.cutaway, D.cutaway, true)} на 1/8–1/4)`);
  setStatText("floatHeightValue", `${s.floatHeight.toFixed(2)} мм (${vs(s.floatHeight, D.floatHeight, true)})`);
  updateThermalSettingLabels();
}

function updateThermalSettingLabels() {
  const num = (id) => Number(document.getElementById(id)?.value);
  setStatText("ambientTempValue", `${num("ambientTemp")} °C`);
  {
    const h = num("altitude") || 0;
    const kPa = (101.325 * Math.pow(1 - 2.25577e-5 * h, 5.25588)).toFixed(1);
    setStatText("altitudeValue", `${h} м (${kPa} кПа)`);
  }
  setStatText("pistonClearanceValue", `${num("pistonClearance").toFixed(3)} мм`);
  setStatText("ringEndGapValue", `${num("ringEndGap").toFixed(2)} мм`);
  setStatText("thermalAccelValue", `×${num("thermalAccel")}`);
  setStatText("clutchSpeedValue", `${num("clutchSpeed")}`);
  setStatText("riderMassValue", `${num("riderMass")} кг`);
  document.body.classList.toggle("simplified-engine", REG.isSimplifiedEngineModel());
  const limOn = Boolean(document.getElementById("revLimiterOn")?.checked);
  setStatText("revLimiterRpmValue", `${num("revLimiterRpm")} об/мин${limOn ? "" : " (выключен)"}`);
}

function resetCarbSettings() {
  void idleScrewInput; void airScrewInput; void pilotJetInput; void mainJetInput; void needleClipInput;
  const D = REG.CARB_DEFAULTS;
  const val = { idleScrew: D.idleScrewTurns, airScrew: D.airScrewTurns, pilotJet: D.pilotJet, mainJet: D.mainJet, mainAirJet: D.mainAirJet, needleClip: D.needleClip, needleD: D.needleD, needleTaper: D.needleTaper, cutaway: D.cutaway, floatHeight: D.floatHeight, powerJet: D.powerJet };
  for (const id of CARB_INPUT_IDS) {
    const el = document.getElementById(id);
    if (el) el.value = String(val[id]);
  }
  updateCarbSettingLabels();
  saveUserSettingsFromInputs();
}

/** Сброс полей раздела к значениям из разметки (атрибуты value / checked). */
function resetInputsToMarkupDefaults(container) {
  if (!container) return;
  for (const input of container.querySelectorAll("input")) {
    if (input.type === "checkbox") input.checked = input.defaultChecked;
    else input.value = input.defaultValue;
  }
  updateCarbSettingLabels();
  saveUserSettingsFromInputs();
}

function initUserSettings() {
  restoreUserSettingsToInputs();
  for (const input of getPersistedInputs()) {
    input.addEventListener(input.type === "checkbox" ? "change" : "input", () => {
      updateCarbSettingLabels();
      saveUserSettingsFromInputs();
    });
  }
  const resetBtn = document.getElementById("carbResetBtn");
  if (resetBtn) resetBtn.addEventListener("click", resetCarbSettings);
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", fn);
  };
  bind("thermalResetBtn", () => resetInputsToMarkupDefaults(document.getElementById("thermalGroup")));
  bind("engineResetBtn", () => resetInputsToMarkupDefaults(document.getElementById("engineParts")));
  bind("transmissionResetBtn", () => resetInputsToMarkupDefaults(document.getElementById("transmissionParts")));
  bind("bikeStopBtn", () => REG.resetDrivetrainMotion());
  bind("thermalWarmBtn", () => REG.warmUpEngineThermal());
  bind("thermalCoolBtn", () => REG.coolDownEngineThermal());
  updateCarbSettingLabels();
}

let readoutAir = 0;
/** Что сейчас делает карбюратор (вкладка «Карбюратор» 2Т): какие системы подают бензин и почему. */
function updateCarbReadout() {
  const el = document.getElementById("carbReadout2t");
  if (!el || !isSettingsPaneVisible(el.closest(".tab-pane"))) return;
  const cs = carbState;
  const a = cs.avg;
  const s = REG.getCarbSettings();
  const g = (x) => (x * 1000).toFixed(x < 0.01 ? 3 : 2);
  const total = a.pilot + a.main + a.power;
  const pct = (x) => (total > 1e-7 ? Math.round((x / total) * 100) : 0);
  const lift = Math.max(getThrottle(), REG.getIdleThrottleBase());
  const liftMm = lift * carbSpec.boreM * 1000;
  // Расход воздуха пульсирует по циклу — сглаживаем так же, как средний расход бензина.
  const airNow = REG.gasModel.frame && REG.gasModel.frame.dt > 0 ? REG.gasModel.frame.throttle.a / REG.gasModel.frame.dt : 0;
  readoutAir += (airNow - readoutAir) * 0.08;
  const afr = cs.avgFuelFlow > 1e-7 && readoutAir > 0 ? readoutAir / cs.avgFuelFlow : NaN;
  const lvl = getBowlFuelLevelM() * 1000;
  const close = floatCloseLevel(carbSpec, s) * 1000;
  const nd = needleDiameterAt(carbSpec, s, lift * carbSpec.boreM) * 1000;
  const k = (t) => `<span class="k">${t}</span>`;
  el.innerHTML = [
    `${k("Золотник:")} поднят на ${liftMm.toFixed(1)} мм (${(lift * 100).toFixed(0)}%) · ${k("игла в распылителе:")} Ø${nd.toFixed(3)} мм, зазор ≈ жиклёр #${areaToJetNumber(cs.needleAnnulus)}`,
    `${k("Разрежение:")} у распылителя ${(cs.signalAvg / 1000).toFixed(2)} кПа · за золотником ${(cs.manifoldDep / 1000).toFixed(1)} кПа · подъём бензина ${(cs.liftHead * 1000).toFixed(1)} мм`,
    `${k("Бензин:")} ${g(cs.avgFuelFlow)} г/с, в диффузоре ${Number.isFinite(afr) ? afr.toFixed(1) + ":1" : "-"} · ХХ ${pct(a.pilot)}% · игла/главный ${pct(a.main)}% · power jet ${pct(a.power)}%`,
    `${k("Эмульсия:")} воздух ХХ ${g(cs.pilotAir)} г/с · воздух главного ${g(cs.mainBleedAir)} г/с · облако у раструба ${(cs.bellFuel * 1e6).toFixed(0)} мг`,
    `${k("Поплавковая камера:")} <span class="${lvl < close * 0.6 ? "bad" : lvl < close * 0.9 ? "warn" : "ok"}">${lvl.toFixed(1)} мм</span> (поплавок закрывает на ${close.toFixed(1)}) · краник ${cs.tapOpen ? "открыт" : '<span class="warn">закрыт</span>'}`
  ].join("<br>");
}
REG.updateCarbReadout = updateCarbReadout;

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.userSettings = {
  initUserSettings,
  saveUserSettingsFromInputs,
  resetCarbSettings
};

export { MOBILE_DEFAULT_CHECKED, USER_SETTINGS_REVISION, USER_SETTINGS_STORAGE_KEY, applyMobileDefaults, formatTurns, getPersistedInputs, initUserSettings, migrateUserSettings, readUserSettings, resetCarbSettings, resetInputsToMarkupDefaults, restoreUserSettingsToInputs, saveUserSettingsFromInputs, updateCarbSettingLabels, updateThermalSettingLabels, writeUserSettings };
