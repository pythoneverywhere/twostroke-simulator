import { REG } from "../../engine-core/registry.ts";
import { engineSound } from "./engine-sound.js";

// Подмена 4Т (реестр REG, до Э8): js/fourstroke/fs-mode.js заменяет эти функции своими.
REG.runAudioStep = runAudioStep;

function runAudioStep() {
  // Источники звука копит физика на каждом подшаге; раз в кадр отправляем их в звуковой процессор.
  engineSound.flush();
}

export { runAudioStep };
