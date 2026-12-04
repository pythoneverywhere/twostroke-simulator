import { applyMixtureSettingsFromInputs, applyPressureSettingsFromInputs, initMixtureSettingsControls, initPressureSettingsControls } from "../core.js";

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};

globalThis.TwostrokeModules.settings = {
  applyPressureSettingsFromInputs,
  applyMixtureSettingsFromInputs,
  initPressureSettingsControls,
  initMixtureSettingsControls
};
