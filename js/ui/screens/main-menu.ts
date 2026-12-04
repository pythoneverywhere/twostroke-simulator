/**
 * Главное меню (ТЗ Э1.1) и заглушки экранов, которых ещё нет (Гонка, Магазин, Онлайн). В меню и на заглушках физика и звук стоят на паузе — мотор ждёт в том состоянии,
 * в каком его оставили. Здесь же — выбор мотора (2Т/4Т) и полоска экранов на рабочих экранах.
 */
import { navigate, onScreenChange, registerScreen } from "../main.ts";
import type { Screen, ScreenId } from "./screen.ts";

type MenuItem = { id: ScreenId; icon: string; title: string; desc: string; stage?: string };

const MENU_ITEMS: readonly MenuItem[] = [
  { id: "workbench", icon: "🔧", title: "Верстак", desc: "Разборка и сборка мотора, ракурсы, рентген" },
  { id: "dyno", icon: "📈", title: "Стенд", desc: "Завести, прогреть, настроить карбюратор и зажигание" },
  { id: "race", icon: "🏁", title: "Гонка", desc: "Драг-рейсинг по прямой против бота", stage: "Э4" },
  { id: "shop", icon: "🛒", title: "Магазин", desc: "Новые и б/у детали, готовые моторы", stage: "Э5" },
  { id: "garage", icon: "🏠", title: "Гараж", desc: "Конфиги — ваши рецепты настройки (мотоциклы и моторы — Э8)" },
  { id: "workshop", icon: "🛠", title: "Мастерская", desc: "Состояние деталей и ремонт (расточка окон, проточка ГБЦ, трубы на заказ — Э7)" },
  { id: "online", icon: "🌐", title: "Онлайн", desc: "Заезды против призраков других игроков", stage: "Э9" }
];

const ENGINE_NAMES: Record<"2t" | "4t", string> = { "2t": "2Т YZ125", "4t": "4Т YZ250F" };

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c] as string);
}

function engineKind(): "2t" | "4t" {
  return window.ENGINE_KIND === "4t" ? "4t" : "2t";
}

// ───────────────────────────── главное меню ─────────────────────────────

function buildMainMenu(): HTMLElement {
  const root = document.createElement("div");
  root.id = "mainMenu";
  root.className = "game-screen main-menu";
  root.hidden = true;
  const items = MENU_ITEMS.map((it) => `
      <button type="button" class="main-menu-item${it.stage ? " is-stub" : ""}" data-go="${it.id}">
        <span class="main-menu-ico">${it.icon}</span>
        <span class="main-menu-text"><b>${escapeHtml(it.title)}</b><small>${escapeHtml(it.desc)}</small></span>
        ${it.stage ? `<span class="main-menu-stage" title="Появится на этапе ${it.stage}">скоро · ${it.stage}</span>` : "<span class=\"main-menu-arrow\">›</span>"}
      </button>`).join("");
  const kind = engineKind();
  const engines = (["2t", "4t"] as const).map((k) => `
      <button type="button" class="main-menu-engine${k === kind ? " active" : ""}" data-engine-kind="${k}" aria-pressed="${k === kind}">${ENGINE_NAMES[k]}</button>`).join("");
  root.innerHTML = `
    <div class="main-menu-card">
      <h1 class="main-menu-title">Собери, настрой, гоняй</h1>
      <p class="main-menu-sub">Физика двухтактного мотора по заводскому мануалу Yamaha YZ125 2006</p>
      <nav class="main-menu-list">${items}</nav>
      <div class="main-menu-engines"><span>Мотор:</span>${engines}</div>
    </div>`;
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const go = target.closest<HTMLElement>("[data-go]");
    if (go) {
      navigate(go.dataset.go as ScreenId);
      return;
    }
    const eng = target.closest<HTMLElement>("[data-engine-kind]");
    if (eng && eng.dataset.engineKind !== engineKind() && window.switchEngineKind) window.switchEngineKind();
  });
  document.body.appendChild(root);
  return root;
}

const mainMenuEl = buildMainMenu();

const menuScreen: Screen = {
  id: "menu",
  title: "Главное меню",
  features: new Set(),
  enter() {
    mainMenuEl.hidden = false;
    (mainMenuEl.querySelector("[data-go]") as HTMLElement | null)?.focus({ preventScroll: true });
  },
  leave() {
    mainMenuEl.hidden = true;
  }
};

// ───────────────────────────── заглушки ─────────────────────────────

function buildStub(): { root: HTMLElement; show(item: MenuItem): void } {
  const root = document.createElement("div");
  root.id = "stubScreen";
  root.className = "game-screen stub-screen";
  root.hidden = true;
  root.innerHTML = `
    <div class="main-menu-card stub-card">
      <div class="stub-ico"></div>
      <h1 class="main-menu-title stub-title"></h1>
      <p class="main-menu-sub stub-desc"></p>
      <p class="stub-stage"></p>
      <button type="button" class="main-menu-item stub-back" data-go="menu"><span class="main-menu-ico">←</span><span class="main-menu-text"><b>В главное меню</b></span></button>
    </div>`;
  root.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("[data-go]")) navigate("menu");
  });
  document.body.appendChild(root);
  const q = (sel: string) => root.querySelector(sel) as HTMLElement;
  return {
    root,
    show(item) {
      q(".stub-ico").textContent = item.icon;
      q(".stub-title").textContent = item.title;
      q(".stub-desc").textContent = item.desc;
      q(".stub-stage").textContent = `Этот экран появится на этапе ${item.stage} (docs/GAME_SPEC.md). Мотор пока ждёт на паузе.`;
      root.hidden = false;
    }
  };
}

const stub = buildStub();

function makeStubScreen(item: MenuItem): Screen {
  return {
    id: item.id,
    title: item.title,
    features: new Set(),
    enter() {
      stub.show(item);
    },
    leave() {
      stub.root.hidden = true;
    }
  };
}

// ───────────────────────────── полоска навигации ─────────────────────────────

/** «≡ Меню · Верстак · Стенд · Гараж · Мастерская» — на рабочих экранах (возможность «nav»). */
function buildScreenNav(): void {
  const nav = document.createElement("nav");
  nav.id = "screenNav";
  nav.className = "screen-nav";
  nav.setAttribute("aria-label", "Экраны");
  nav.innerHTML = `
    <button type="button" data-go="menu" title="Главное меню">≡ <span class="screen-nav-text">Меню</span></button>
    <button type="button" data-go="workbench" title="Верстак: разборка, сборка, ракурсы">🔧 <span class="screen-nav-text">Верстак</span></button>
    <button type="button" data-go="dyno" title="Стенд: запуск и настройка">📈 <span class="screen-nav-text">Стенд</span></button>
    <button type="button" data-go="garage" title="Гараж: конфиги">🏠 <span class="screen-nav-text">Гараж</span></button>
    <button type="button" data-go="workshop" title="Мастерская: состояние деталей и ремонт">🛠 <span class="screen-nav-text">Мастерская</span><span class="tab-alert" id="repairTabAlert" title="Есть сломанная или сильно изношенная деталь" hidden>!</span></button>`;
  nav.addEventListener("click", (event) => {
    const b = (event.target as HTMLElement).closest<HTMLElement>("[data-go]");
    if (b) navigate(b.dataset.go as ScreenId);
  });
  document.body.appendChild(nav);
  onScreenChange((id) => {
    for (const b of nav.querySelectorAll<HTMLElement>("[data-go]")) {
      const on = b.dataset.go === id;
      b.classList.toggle("active", on);
      b.setAttribute("aria-current", on ? "page" : "false");
    }
  });
}

buildScreenNav();
registerScreen(menuScreen);
for (const item of MENU_ITEMS) if (item.stage) registerScreen(makeStubScreen(item));

export { MENU_ITEMS, menuScreen };
