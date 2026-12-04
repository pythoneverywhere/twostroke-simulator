/**
 * Реестр подмен 4Т (ТЗ Э1.9): только функции 2Т, которые режим 4Т (js/fourstroke/fs-mode.js)
 * заменяет своими, — 22 ключа, список с причиной — REG_ALLOWED в tools/harness/layers-check.mjs
 * (test:layers не пропустит другой ключ). Модуль 2Т записывает свою функцию (REG.f = f), код,
 * которому важна подмена, вызывает REG.f(). Всё остальное — прямые import (до Э1.9 здесь были
 * ссылки «вперёд», общие переменные и отладка — 155 ключей). Уйдёт в Э8 вместе с fs-mode.js,
 * когда 4Т получит свой EngineCore.
 *
 * В слое «Симуляция»: подменяемые функции есть и у физики 2Т. В консоли браузера —
 * TwostrokeRegistry (js/index.js); отладка — TwostrokeDebug.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const REG: Record<string, any> = Object.create(null);
