import { REG } from "../../engine-core/registry.ts";
import { engineSound } from "./engine-sound.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.runAudioStep = runAudioStep;

function runAudioStep() {
  // Источники звука копит физика на каждом подшаге; раз в кадр отправляем их в звуковой процессор.
  engineSound.flush();
}

export { runAudioStep };
