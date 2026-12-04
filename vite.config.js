import { defineConfig } from "vite";

export default defineConfig({
  // Относительные пути: собранная игра работает и из подпапки (GitHub Pages: /имя-репозитория/).
  base: "./",
  build: { target: "es2022" },
  // Ядро в Web Worker (ТЗ Э1.4) — модульный воркер, как в разработке.
  worker: { format: "es" }
});
