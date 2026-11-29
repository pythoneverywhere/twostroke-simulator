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
const USER_SETTINGS_REVISION = 4;

/** На телефоне по умолчанию — упрощённые физика и модель двигателя (слабее процессор, меньше экран). */
const MOBILE_DEFAULT_CHECKED = ["simplifiedEngine", "simplifiedPhysics"];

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
  const s = getCarbSettings();
  const idleTurns = getIdleScrewTurns();
  setStatText("idleScrewValue", `${formatTurns(idleTurns)} (золотник ${(getIdleThrottleBase() * 100).toFixed(1)}%)`);
  setStatText("airScrewValue", formatTurns(s.airScrewTurns));
  setStatText("pilotJetValue", `#${s.pilotJet}`);
  setStatText("mainJetValue", `#${s.mainJet} (Ø${(s.mainJet / 100).toFixed(2)} мм)`);
  const clipHint = s.needleClip < 3 ? "беднее" : s.needleClip > 3 ? "богаче" : "среднее";
  setStatText("needleClipValue", `${s.needleClip} (${clipHint})`);
  if (engineInertiaValueLabel) engineInertiaValueLabel.textContent = `${Math.round(Number(engineInertiaInput?.value || 0))}`;
  updateThermalSettingLabels();
}

function updateThermalSettingLabels() {
  const num = (id) => Number(document.getElementById(id)?.value);
  setStatText("ambientTempValue", `${num("ambientTemp")} °C`);
  setStatText("pistonClearanceValue", `${num("pistonClearance").toFixed(3)} мм`);
  setStatText("ringEndGapValue", `${num("ringEndGap").toFixed(2)} мм`);
  setStatText("thermalAccelValue", `×${num("thermalAccel")}`);
  setStatText("clutchSpeedValue", `${num("clutchSpeed")}`);
  setStatText("riderMassValue", `${num("riderMass")} кг`);
  document.body.classList.toggle("simplified-engine", isSimplifiedEngineModel());
  const limOn = Boolean(document.getElementById("revLimiterOn")?.checked);
  setStatText("revLimiterRpmValue", `${num("revLimiterRpm")} об/мин${limOn ? "" : " (выключен)"}`);
}

function resetCarbSettings() {
  if (idleScrewInput) idleScrewInput.value = String(CARB_DEFAULTS.idleScrewTurns);
  if (airScrewInput) airScrewInput.value = String(CARB_DEFAULTS.airScrewTurns);
  if (pilotJetInput) pilotJetInput.value = String(CARB_DEFAULTS.pilotJet);
  if (mainJetInput) mainJetInput.value = String(CARB_DEFAULTS.mainJet);
  if (needleClipInput) needleClipInput.value = String(CARB_DEFAULTS.needleClip);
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
  bind("bikeStopBtn", () => resetDrivetrainMotion());
  bind("thermalWarmBtn", () => warmUpEngineThermal());
  bind("thermalCoolBtn", () => coolDownEngineThermal());
  bind("thermalRebuildBtn", () => {
    if (typeof repairAllEngineWear === "function") {
      if (!repairAllEngineWear() && typeof showRepairNotice === "function") showRepairNotice("Сначала заглушите двигатель — на ходу мотор не разобрать.");
    } else rebuildEngineThermal();
  });
  updateCarbSettingLabels();
}

window.TwostrokeModules = window.TwostrokeModules || {};
window.TwostrokeModules.userSettings = {
  initUserSettings,
  saveUserSettingsFromInputs,
  resetCarbSettings
};
