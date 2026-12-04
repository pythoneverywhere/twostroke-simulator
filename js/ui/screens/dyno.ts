/**
 * Экран «Стенд» (ТЗ Э1.1): живой разрез мотора (газ, частицы, давление), панель настроек со
 * всеми вкладками, окошко оборотов, скорость времени. Здесь мотор заводят, прогревают и
 * настраивают. Ракурсы и разборка — на верстаке; на стенде всегда разрез. Мотор тот же, что на
 * верстаке: недособранный стенд не прячет и не запрещает — последствия показывает физика (Э1.9).
 * Конфиги — в гараже, ремонт — в мастерской (Э1.9).
 */
import { REG } from "../../engine-core/registry.ts";
import { closeMobileMenu, masterVolumeInput, mobileMenuBackdrop, mobileMenuBtn } from "../../app/core.js";
import { isSettingsMenuOpen, setSettingsMenuOpen } from "../../app/dom/settings-menu.js";
import { applyMasterVolume } from "../../app/audio/volume.js";
import { exitGeometryEditor } from "../../app/editor/geometry-editor.js";
import { registerScreen } from "../main.ts";
import type { Screen } from "./screen.ts";

/** Редактор геометрии работает только на стенде: уходя, отменяем несохранённую правку. */
function closeGeometryEditor(): void {
  if (typeof REG.isGeometryEditorActive !== "function" || !REG.isGeometryEditorActive()) return;
  if (window.ENGINE_KIND === "4t") {
    // У 4Т свой редактор (fs-mode.js) — выключается своей кнопкой.
    (document.querySelector(".fs-edit-btn") as HTMLButtonElement | null)?.click();
  } else {
    exitGeometryEditor(false);
  }
}

const dynoScreen: Screen = {
  id: "dyno",
  title: "Стенд",
  features: new Set(["physics", "engineInput", "settings", "timeScale", "hud", "nav"]),
  leave() {
    setSettingsMenuOpen(false);
    closeGeometryEditor();
  },
  draw(angleDeg) {
    // Через реестр: 4Т подменяет рисование сцены своим (fs-mode.js).
    REG.drawScene(angleDeg);
  }
};

function initDynoControls(): void {
  (mobileMenuBtn as HTMLElement).addEventListener("click", () => setSettingsMenuOpen(!isSettingsMenuOpen()));
  (mobileMenuBackdrop as HTMLElement).addEventListener("click", () => setSettingsMenuOpen(false));
  (masterVolumeInput as HTMLElement).addEventListener("input", applyMasterVolume);
  window.addEventListener("blur", () => closeMobileMenu());
}

initDynoControls();
registerScreen(dynoScreen);

export { dynoScreen };
