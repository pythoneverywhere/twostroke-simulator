/**
 * Окружение ядра без браузера: хранилище в памяти. Настройки — по умолчанию (env.ts), их
 * меняет EngineCore.init / configure. Импортировать ДО модулей ядра (js/engine-core/two-stroke.js):
 * часть из них при загрузке читает сохранённое состояние (износ, заряд батареи).
 */
import { coreStorage } from "./env.ts";

coreStorage.useMemory();
