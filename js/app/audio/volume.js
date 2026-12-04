import { AUDIO_RPM_SHIFT, MASTER_VOLUME_BASE_GAIN, engineAudio, masterVolumeInput, newRoarModeInput } from "../core.js";
import { REG } from "../../engine-core/registry.ts";

REG.getMasterVolumeGain = getMasterVolumeGain;

function getMasterVolumeGain() {
  const volumePercent = Math.max(0, Math.min(120, Number(masterVolumeInput.value)));
  return MASTER_VOLUME_BASE_GAIN * (volumePercent / 100);
}

function applyMasterVolume() {
  if (!engineAudio.masterGain || !engineAudio.ctx) return;
  const now = engineAudio.ctx.currentTime;
  engineAudio.masterGain.gain.setTargetAtTime(getMasterVolumeGain(), now, 0.03);
}

function isNewRoarModeEnabled() {
  return Boolean(newRoarModeInput && newRoarModeInput.checked);
}

function getShiftedAudioRpm(rpm) {
  return Math.max(0, Math.min(11000, rpm + AUDIO_RPM_SHIFT));
}

export { applyMasterVolume, getMasterVolumeGain, getShiftedAudioRpm, isNewRoarModeEnabled };
