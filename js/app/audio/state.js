import { combustionAudioQueue, combustionAudioScheduler, engineAudio } from "../core.js";

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};

globalThis.TwostrokeModules.audioState = {
  engineAudio,
  combustionAudioQueue,
  combustionAudioScheduler
};
