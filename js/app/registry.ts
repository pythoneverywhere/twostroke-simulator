/**
 * Общий реестр приложения. Через него идут: ссылки на то, что объявлено в модулях, подключённых
 * позже (раньше это были глобальные имена, доступные после загрузки скрипта), функции 2Т, которые
 * подменяет режим 4Т (js/fourstroke/fs-mode.js), и переменные, которые меняют из других файлов.
 * Обычные зависимости «назад» — статические import.
 *
 * Тип намеренно открытый: реестр — переходный механизм от общей глобальной области; по мере
 * перевода модулей на TypeScript обращения через него заменяются прямыми импортами.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const REG: Record<string, any> = Object.create(null);
if (typeof window !== "undefined") (window as unknown as { TwostrokeRegistry: typeof REG }).TwostrokeRegistry = REG; // для отладки из консоли
