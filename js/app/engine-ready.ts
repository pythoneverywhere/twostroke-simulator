/**
 * Готовность мотора в сцене. Модули 4Т (js/index-4t.js) грузятся динамически только в режиме 4Т,
 * после всех модулей 2Т; первый кадр приложения (orchestrator.js) ждёт этого обещания — как
 * раньше, когда скрипты 4Т дописывались в страницу синхронно до первого кадра.
 */
let resolveReady: () => void = () => {};
export const engineReady: Promise<void> = new Promise<void>((resolve) => {
  resolveReady = resolve;
});
export function markEngineReady(): void {
  resolveReady();
}
