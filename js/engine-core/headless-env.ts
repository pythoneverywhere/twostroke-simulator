/**
 * Окружение ядра без браузера: хранилище в памяти и настройки по умолчанию (как поля панели).
 * Импортировать ДО модулей ядра (js/engine-core/two-stroke.js): часть из них при загрузке
 * читает сохранённое состояние (износ, карта зажигания, заряд батареи).
 */
import { coreStorage, useInputValues } from "./env.ts";
import { TWO_STROKE_DEFAULT_INPUTS } from "./two-stroke-defaults.ts";

coreStorage.useMemory();
useInputValues(TWO_STROKE_DEFAULT_INPUTS);
