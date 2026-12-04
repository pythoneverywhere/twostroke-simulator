/**
 * Меню настроек: выезжающая панель с вкладками.
 * Открыта/закрыта — класс body.menu-open; активная вкладка запоминается в localStorage.
 * При показе вкладки на её секции генерируется событие "toggle" (как у <details>),
 * чтобы содержимое (карта зажигания) перерисовалось.
 */
const SETTINGS_TAB_STORAGE_KEY = "twostroke.settings-tab.v1";

/** Вкладки текущего мотора (у 2Т и 4Т часть вкладок своя, см. data-engine). */
function getSettingsPanes() {
  const kind = window.ENGINE_KIND || "2t";
  return Array.from(document.querySelectorAll(".tab-pane[data-tab]"))
    .filter((p) => !p.dataset.engine || p.dataset.engine === kind);
}

function isSettingsMenuOpen() {
  return document.body.classList.contains("menu-open");
}

function isSettingsPaneVisible(el) {
  return Boolean(el) && !el.hidden && isSettingsMenuOpen();
}

function notifyActivePane() {
  const pane = getSettingsPanes().find((p) => !p.hidden);
  if (pane) pane.dispatchEvent(new Event("toggle"));
}

function selectSettingsTab(tab) {
  const panes = getSettingsPanes();
  if (!panes.some((p) => p.dataset.tab === tab)) tab = panes[0]?.dataset.tab;
  for (const p of document.querySelectorAll(".tab-pane[data-tab]")) p.hidden = !panes.includes(p) || p.dataset.tab !== tab;
  for (const b of document.querySelectorAll(".tab-btn[data-tab]")) {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  }
  try {
    localStorage.setItem(SETTINGS_TAB_STORAGE_KEY, tab);
  } catch {
    // без хранилища вкладка просто не запоминается
  }
  notifyActivePane();
}

function setSettingsMenuOpen(open) {
  document.body.classList.toggle("menu-open", Boolean(open));
  if (open) notifyActivePane();
}

function initSettingsMenu() {
  for (const b of document.querySelectorAll(".tab-btn[data-tab]")) {
    b.addEventListener("click", () => selectSettingsTab(b.dataset.tab));
  }
  const closeBtn = document.getElementById("menuCloseBtn");
  if (closeBtn) closeBtn.addEventListener("click", () => setSettingsMenuOpen(false));
  window.addEventListener("keydown", (event) => {
    if (event.code === "Escape" && isSettingsMenuOpen()) setSettingsMenuOpen(false);
  });
  let saved = null;
  try {
    saved = localStorage.getItem(SETTINGS_TAB_STORAGE_KEY);
  } catch {
    saved = null;
  }
  selectSettingsTab(saved || "carb");
}

initSettingsMenu();

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.settingsMenu = {
  selectSettingsTab,
  setSettingsMenuOpen,
  isSettingsMenuOpen,
  isSettingsPaneVisible
};

export { SETTINGS_TAB_STORAGE_KEY, getSettingsPanes, initSettingsMenu, isSettingsMenuOpen, isSettingsPaneVisible, notifyActivePane, selectSettingsTab, setSettingsMenuOpen };
