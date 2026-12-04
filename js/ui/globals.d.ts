// Глобальные имена страницы (ставятся встроенным скриптом в index.html до загрузки модулей).
interface Window {
  /** Мотор в сцене: 2Т YZ125 или 4Т YZ250F (?engine=4t). */
  ENGINE_KIND?: "2t" | "4t";
  /** Поставить другой мотор (перезагрузка страницы с ?engine=…). */
  switchEngineKind?: () => void;
}

// import.meta.env от Vite (типов vite/client не подключаем). В Node (стенд, эталоны) env нет.
interface ImportMeta {
  readonly env?: { readonly DEV?: boolean };
}
