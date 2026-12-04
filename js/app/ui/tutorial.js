import { REG } from "../../engine-core/registry.ts";
import { canvas, canvasWrap, isMobileDevice, timeScaleInput } from "../core.js";
import { isSettingsMenuOpen, selectSettingsTab, setSettingsMenuOpen } from "../dom/settings-menu.js";
import { getKickHandlePosition } from "../../ui/input/kick-throttle.ts";
import { carbState, getCarbLayout } from "../../engine-core/two-stroke/carburetor.ts";
import { getElectricStarterPosition } from "../render/starter-render.js";
import { HB, getCylinderTiltRad } from "../render/transmission-render.js";
import { engine, engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { getTutorialState, setTutorialState } from "../../ui/profile/profile-store.ts";
import { drivetrain } from "../../engine-core/two-stroke/drivetrain.js";
import { onScreenChange } from "../../ui/screens/screen-state.ts";
import { describeEngineCondition } from "../render/thermal-render.js";

/**
 * Интерактивное обучение для новичков.
 *
 * Оверлей поверх сцены: подсветка (вырез в затемнении) вокруг элемента — DOM-узла или детали,
 * нарисованной на холсте (краник, кик, руль), — и карточка с текстом. Шаги-задания ждут
 * настоящего действия в симуляторе (открыть краник, завести мотор, тронуться…) и сами
 * переходят дальше; любой шаг можно пропустить. Затемнение не перехватывает мышь и клавиши —
 * всё управление работает как обычно.
 *
 * Первое посещение: предлагается пройти обучение. Позже — вкладка «Справка» в настройках
 * (там же список глав, с которых можно начать).
 */
const TUTORIAL_STORAGE_KEY = "twostroke.tutorial.v1";

const tutorial = {
  active: false,
  steps: [],        // шаги, отфильтрованные под текущий режим (телефон, модель, стартер)
  index: 0,
  stepStartMs: 0,
  doneAtMs: 0,      // когда задание выполнено (для паузы перед автопереходом)
  hold: 0,          // накопленное время выполнения условия (условия «устойчиво N с»)
  lastTickMs: 0,
  timer: null,
  el: null
};

// ───────────────────────────── хранение прогресса ─────────────────────────────

// Прогресс — в профиле игрока (questState.tutorial, Э1.7); старый ключ TUTORIAL_STORAGE_KEY
// переносится в профиль при первом запуске и больше не пишется.
function loadTutorialState() {
  const raw = getTutorialState();
  if (raw) return { seen: Boolean(raw.seen), finished: Boolean(raw.finished), chapters: raw.chapters || {} };
  return { seen: false, finished: false, chapters: {} };
}

function saveTutorialState(patch) {
  setTutorialState({ ...loadTutorialState(), ...patch });
  renderTutorialHelpPane();
}

// ───────────────────────────── состояние симулятора ─────────────────────────────

const tut = {
  mobile: () => isMobileDevice,
  full: () => REG.isFullDrivetrainActive(),
  estart: () => REG.isElectricStarterEnabled(),
  rpm: () => (Number.isFinite(engine.rpm) ? engine.rpm : 0),
  running: () => tut.rpm() > 1100,
  key: (k) => `<b class="tut-key">${k}</b>`
};

/** Точка мира (координаты холста) → экран. */
function tutorialWorldToClient(x, y) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + (x / Math.max(1, canvas.width)) * rect.width,
    y: rect.top + (y / Math.max(1, canvas.height)) * rect.height,
    s: rect.width / Math.max(1, canvas.width)
  };
}

/** Точка в координатах разреза двигателя (до наклона цилиндра) → мир. */
function tutorialEngineLocalToWorld(x, y) {
  const tilt = getCylinderTiltRad();
  if (!tilt) return { x, y };
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
}

function circleRect(p, rWorld, minPx = 18) {
  const r = Math.max(minPx, rWorld * p.s);
  return { left: p.x - r, top: p.y - r, width: r * 2, height: r * 2, round: true };
}

const tutorialTargets = {
  fuelTap() {
    if (tut.mobile()) return document.getElementById("mcFuel");
    const tap = getCarbLayout().tap;
    const w = tutorialEngineLocalToWorld(tap.x, tap.y);
    return circleRect(tutorialWorldToClient(w.x, w.y), tap.r + 10, 20);
  },
  kick() {
    if (tut.mobile() && !tut.estart()) return document.getElementById("mcKick");
    if (tut.estart()) {
      const p = getElectricStarterPosition();
      return circleRect(tutorialWorldToClient(p.x, p.y), 34, 26);
    }
    const h = getKickHandlePosition();
    return circleRect(tutorialWorldToClient(h.x, h.y), 22, 22);
  },
  handlebar() {
    if (tut.mobile()) return document.getElementById("mobileControls");
    const wrap = canvasWrap.getBoundingClientRect();
    return { left: wrap.left + 8, top: wrap.top + 6, width: HB.W + 14, height: HB.gripY + HB.gripH + 28 };
  },
  scene() {
    // Разрез двигателя: вокруг картера и цилиндра.
    const c = tutorialWorldToClient(engineGeom.crankcaseCx, engineGeom.crankcaseCy - 120);
    const r = 260 * c.s;
    return { left: c.x - r, top: c.y - r, width: r * 2, height: r * 2, round: true };
  }
};

function resolveTutorialTarget(step) {
  if (!step.target) return null;
  let t = step.target;
  if (typeof t === "function") {
    try {
      t = t();
    } catch {
      return null;
    }
  }
  if (!t) return null;
  if (typeof t === "string") t = document.querySelector(t);
  if (t instanceof Element) {
    if (t.hidden || t.offsetParent === null && getComputedStyle(t).position !== "fixed") return null;
    const r = t.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  return t;
}

// ───────────────────────────── шаги ─────────────────────────────

const TUTORIAL_CHAPTERS = [
  { id: "intro", icon: "👋", title: "Знакомство", desc: "Что на экране, как смотреть сцену" },
  { id: "start", icon: "🔑", title: "Запуск", desc: "Краник, кик или стартер, газ" },
  { id: "ride", icon: "🏍", title: "Поездка", desc: "Сцепление, передачи, тормоз", when: () => tut.full() },
  { id: "watch", icon: "🔍", title: "Что происходит внутри", desc: "Замедление времени, цвета газа" },
  { id: "stop", icon: "⏹", title: "Глушение", desc: "Как остановить мотор" },
  { id: "settings", icon: "⚙", title: "Настройки", desc: "Карбюратор, двигатель, ремонт, конфиги" }
];

function closeMenuForTutorial() {
  if (isSettingsMenuOpen()) setSettingsMenuOpen(false);
}

function openTabForTutorial(tab) {
  selectSettingsTab(tab);
  if (!isSettingsMenuOpen()) setSettingsMenuOpen(true);
  const pane = document.querySelector(`.tab-pane[data-tab="${tab}"]`);
  const scroller = document.querySelector(".tab-panes");
  if (pane && scroller) scroller.scrollTop = 0;
}

const TUTORIAL_STEPS = [
  // ── Знакомство ──
  {
    chapter: "intro",
    title: "Добро пожаловать!",
    body: () => `
      <p>Это симулятор двухтактного мотоцикла по мотивам Yamaha YZ125. Здесь ничего не нарисовано «для красоты»:
      газ в цилиндре, волны в выхлопной трубе, нагрев деталей и даже <b>звук</b> считаются физикой в реальном времени.</p>
      <p>Обучение займёт 3–5 минут: вы заведёте мотор, ${tut.full() ? "проедетесь, " : ""}посмотрите, что происходит внутри, и узнаете, где что настраивать.
      Выйти можно в любой момент — вернуться к обучению можно через <b>Настройки → Справка</b>.</p>`,
    enter: closeMenuForTutorial
  },
  {
    chapter: "intro",
    title: "Сцена — разрез двигателя",
    target: () => tutorialTargets.scene(),
    body: () => `
      <p>В центре — двигатель в разрезе: цилиндр с поршнем, картер с коленвалом, слева от картера — карбюратор и лепестковый клапан.
      Выхлопная труба-резонатор уходит под двигатель.${tut.full() ? " Рядом — сцепление, коробка передач и цепь на колесо." : ""}</p>
      <p>${tut.mobile()
        ? "Сцену листают <b>одним пальцем</b>, приближают <b>двумя</b>."
        : `Колесо мыши — листать сцену, ${tut.key("Ctrl")} + колесо — приблизить/отдалить, ${tut.key("Ctrl")} + перетаскивание — сдвинуть.`}</p>`,
    enter: closeMenuForTutorial
  },
  {
    chapter: "intro",
    title: "Приборы",
    target: "#hud",
    body: () => `
      <p>Обороты коленвала и шкала до красной зоны.${tut.mobile() ? " Коснитесь окошка — раскроются мощность, состав смеси, передача и скорость, температура и состояние двигателя; повторное касание сворачивает." : " Ниже — мощность, состав смеси (воздух : топливо), передача и скорость, температура и состояние двигателя: если что-то перегрелось или сломалось, вы увидите это здесь."}</p>`
  },
  {
    chapter: "intro",
    title: "Руль — ваши органы управления",
    target: () => tutorialTargets.handlebar(),
    body: () => tut.mobile()
      ? `<p><b>Правая грипса</b> — газ: чем ниже палец, тем сильнее открыт (верх грипсы — холостой, у нижнего края — полный), ведите палец — газ меняется плавно. ${tut.full() ? "<b>Левая</b> — сцепление: палец у грипсы — выжато, ведите вверх к концу рычага — плавно отпускается. Рычаг над газом — тормоз. " : ""}
         <b>Красная кнопка</b> — глушение. Над рулём — «Кик», ${tut.full() ? "▼/▲ — передачи, " : ""}⛽ — краник.</p>`
      : `<p>Руль в левом верхнем углу работает мышью: правая грипса — газ, ${tut.full() ? "левый рычаг — сцепление (можно тянуть плавно), правый рычаг — тормоз, " : ""}красная кнопка — глушение${tut.estart() ? ", жёлтая — электростартер" : ""}.</p>
         <p>Но удобнее клавиатура: ${tut.key("W")} — газ, ${tut.key("K")} — ${tut.estart() ? "стартер" : "кик"}${tut.full() ? `, ${tut.key("Shift")} — сцепление, ${tut.key("Q")}/${tut.key("E")} — передачи, ${tut.key("S")} — тормоз` : ""}, ${tut.key("I")} — глушение, ${tut.key("F")} — краник.</p>`
  },

  // ── Запуск ──
  {
    chapter: "start",
    title: "Откройте топливный краник",
    target: () => tutorialTargets.fuelTap(),
    body: () => `<p>Бензин идёт из бака в поплавковую камеру карбюратора через краник. Без него мотор поработает на остатке в камере и заглохнет.</p>`,
    task: () => tut.mobile() ? "Краник должен быть открыт: кнопка ⛽ над рулём или касание крана на сцене." : `Краник должен быть открыт: клавиша ${tut.key("F")} или клик по кранику.`,
    check: () => Boolean(carbState.tapOpen),
    enter: closeMenuForTutorial
  },
  {
    chapter: "start",
    title: "Заведите двигатель",
    target: () => tutorialTargets.kick(),
    body: () => tut.estart()
      ? `<p>Включён электростартер: он крутит коленвал через обгонную муфту. ${tut.mobile() ? "Держите <b>жёлтую кнопку</b> на руле" : `Держите ${tut.key("K")} (или жёлтую кнопку на руле)`}, пока мотор не схватит, и сразу отпустите.</p>
         <p>Если реле трещит, а мотор не крутится — разряжен аккумулятор.</p>`
      : `<p>Кикстартер — педаль, которой проворачивают коленвал. ${tut.mobile() ? "Жмите кнопку <b>«Кик»</b>" : `Жмите ${tut.key("K")}`} — каждый удар это пинок по педали.
         <b>Чем чаще удары, тем сильнее пинок</b>: сделайте несколько быстрых подряд.${tut.mobile() ? "" : " Педаль можно и перетащить мышью."}</p>`,
    task: () => "Двигатель работает самостоятельно (обороты держатся выше ~1100).",
    check: () => tut.running(),
    holdSec: 1.2,
    hint: () => {
      const cond = describeEngineCondition();
      const broken = cond && cond !== "исправен" ? ` Сейчас HUD пишет: «${cond}» — возможно, нужна вкладка «Ремонт».` : "";
      return `Не заводится? ${tut.estart() ? "Держите кнопку дольше" : "Бейте чаще и серией"}, проверьте краник. Холодный мотор иногда любит чуть газа (${tut.mobile() ? "палец на верх правой грипсы" : tut.key("W")}) на четверть.${broken}`;
    },
    hintAfterSec: 15
  },
  {
    chapter: "start",
    title: "Газаните",
    target: () => tutorialTargets.handlebar(),
    body: () => `<p>Ручка газа поднимает золотник карбюратора: воздуха и топлива идёт больше, обороты растут. Отпустите — мотор вернётся на холостые.</p>
      <p>Прислушайтесь: звук меняется, потому что меняются волны давления в трубе. Долго держать на отсечке не стоит — от перекрута устаёт шатун.</p>`,
    task: () => `Поднимите обороты выше 5000: ${tut.mobile() ? "держите правую грипсу" : `держите ${tut.key("W")}`}.`,
    check: () => tut.rpm() > 5000,
    hint: () => "Мотор заглох? Вернитесь на шаг назад и заведите снова.",
    hintAfterSec: 12
  },

  // ── Поездка ──
  {
    chapter: "ride",
    title: "Выжмите сцепление и включите первую",
    target: () => tutorialTargets.handlebar(),
    body: () => `<p>Сцепление разъединяет мотор и коробку. Передачу включают только с выжатым сцеплением, иначе кулачки скрежещут и не входят.</p>`,
    task: () => tut.mobile()
      ? "Прижмите левую грипсу (сцепление) и нажмите ▲ — включится 1-я."
      : `Держите ${tut.key("Shift")} и нажмите ${tut.key("E")} — включится 1-я. (${tut.key("Q")} — передача вниз, к нейтрали.)`,
    check: () => drivetrain.gear >= 1,
    enter: closeMenuForTutorial
  },
  {
    chapter: "ride",
    title: "Тронуться",
    target: () => tutorialTargets.handlebar(),
    body: () => `<p>Добавьте немного газа и <b>плавно</b> отпускайте сцепление: диски начнут пробуксовывать и передадут момент на колесо.
      Бросите резко — мотор заглохнет или колесо сорвётся в пробуксовку.</p>
      <p>${tut.mobile() ? "Ведите палец по левому рычагу вверх, к его концу." : `Скорость хода рычага по ${tut.key("Shift")} настраивается во вкладке «Управление»; для плавности рычаг можно тянуть мышью.`}</p>`,
    task: () => "Разгонитесь до 15 км/ч.",
    check: () => drivetrain.v * 3.6 > 15,
    hint: () => `Заглох? Выжмите сцепление, заведите (${tut.estart() ? "стартер крутит только с выжатым сцеплением" : "кик"}), добавьте газ и отпускайте сцепление медленнее.`,
    hintAfterSec: 20
  },
  {
    chapter: "ride",
    title: "Передачи и тормоз",
    target: () => tutorialTargets.handlebar(),
    body: () => `<p>Наберите обороты, сбросьте газ, ${tut.mobile() ? "выжмите сцепление и нажмите ▲" : `выжмите ${tut.key("Shift")} и нажмите ${tut.key("E")}`} — следующая передача. Шесть ступеней, как у настоящего YZ125.</p>
      <p>Тормоз — ${tut.mobile() ? "рычаг над правой грипсой" : `${tut.key("S")} или правый рычаг`}. При остановке выжмите сцепление или включите нейтраль, иначе мотор заглохнет.</p>`,
    task: () => "Включите 2-ю передачу (по желанию — можно пропустить).",
    check: () => drivetrain.gear >= 2
  },

  // ── Что внутри ──
  {
    chapter: "watch",
    title: "Замедлите время",
    target: "#timeWidget",
    body: () => `<p>На реальных оборотах один цикл длится несколько миллисекунд. Замедлите время до сотых долей, чтобы увидеть, как смесь проходит через лепестки, перепускные каналы и выпуск.</p>`,
    task: () => tut.mobile()
      ? "Коснитесь ⏱ и сдвиньте ползунок влево, до ×0.05 или медленнее."
      : `Сдвиньте ползунок влево или нажимайте ${tut.key("←")} — до ×0.05 или медленнее.`,
    check: () => Number(timeScaleInput.value) <= 35,
    enter: closeMenuForTutorial
  },
  {
    chapter: "watch",
    title: "Как читать цвета",
    target: () => tutorialTargets.scene(),
    dim: false,
    body: () => `
      <ul class="tut-list">
        <li><span class="tut-dot" style="background:#3fd46b"></span><b>Зелёные</b> частицы — свежая смесь. Жёлтая — богатая, голубоватая — бедная, бледно-голубая — почти чистый воздух.</li>
        <li><span class="tut-dot" style="background:#ffb347"></span><b>Оранжево-белые</b> — горящие газы, тёмно-красные и серые — остывающий выхлоп.</li>
        <li><span class="tut-dot" style="background:linear-gradient(90deg,#ff4a4a,#3c7bff)"></span>В трубе: <b>красный</b> — давление выше атмосферы, <b>синий</b> — разрежение. Волна разрежения вытягивает выхлоп, волна давления заталкивает смесь обратно в цилиндр.</li>
        <li><span class="tut-dot" style="background:#c0502f"></span>Стенки, поршень и кольцо краснеют от нагрева, а выше ~500 °C начинают светиться.</li>
      </ul>
      <p>Частица — не капля, а метка массы газа: где частиц гуще, там газ плотнее.</p>`,
    actions: [{ label: "Вернуть реальное время", run: () => setTutorialTimeScale(100) }]
  },

  // ── Глушение ──
  {
    chapter: "stop",
    title: "Заглушите двигатель",
    target: () => tutorialTargets.handlebar(),
    body: () => `<p>Кнопка глушения замыкает зажигание: пока она нажата, искры нет. ${tut.full() ? "Сначала остановитесь и включите нейтраль. " : ""}Держите до полной остановки коленвала.</p>
      <p>Закрыть краник (${tut.mobile() ? "⛽" : tut.key("F")}) тоже заглушит мотор, но не сразу — пока не выработается бензин в камере.</p>`,
    task: () => tut.mobile() ? "Держите красную кнопку на руле, пока мотор не встанет." : `Держите ${tut.key("I")} (или красную кнопку на руле), пока мотор не встанет.`,
    check: () => tut.rpm() < 80,
    holdSec: 0.6,
    enter: () => {
      closeMenuForTutorial();
      if (Number(timeScaleInput.value) < 100) setTutorialTimeScale(100);
    }
  },

  // ── Настройки ──
  {
    chapter: "settings",
    title: "Откройте настройки",
    target: "#mobileMenuBtn",
    body: () => `<p>Всё, что можно настроить и починить, — в меню настроек.</p>`,
    task: () => "Нажмите кнопку ⚙ Настройки.",
    check: () => isSettingsMenuOpen(),
    enter: closeMenuForTutorial
  },
  {
    chapter: "settings",
    title: "Вкладки",
    target: ".tabs",
    body: () => `<p>Настройки разбиты на вкладки. У большинства параметров есть значок <b class="tut-key">?</b> — наведите${tut.mobile() ? " (на телефоне — коснитесь)" : ""}, чтобы узнать, что он делает и как влияет на физику.</p>`,
    enter: () => { if (!isSettingsMenuOpen()) setSettingsMenuOpen(true); }
  },
  {
    chapter: "settings",
    title: "⛽ Карбюратор",
    target: '.tab-pane[data-tab="carb"]',
    body: () => `<p>Жиклёры, игла, винты холостого хода и качества — как на настоящем карбюраторе. Плюс погода и высота над морем: холодный плотный воздух обедняет смесь, высота — обогащает.</p>
      <p>Следите за строкой «Смесь» в приборах: около 13–14:1 — хорошо, сильно беднее — перегрев и прогары.</p>`,
    enter: () => openTabForTutorial("carb")
  },
  {
    chapter: "settings",
    title: "🌡 Температура и ⚡ Зажигание",
    target: ".tabs",
    body: () => `<p><b>Температура</b> — зазоры поршня и кольца (какой нужен — подскажет строка о цилиндре и поршне; сами детали меняются в «Разборке»), ускорение прогрева. Холодный мотор с малым зазором может заклинить на резком газу.</p>
      <p><b>Зажигание</b> — карта опережения по оборотам (её можно рисовать) и ограничитель оборотов. Слишком раннее зажигание — детонация.</p>`,
    enter: () => openTabForTutorial("thermal")
  },
  {
    chapter: "settings",
    title: "🔧 Двигатель",
    target: '.tab-pane[data-tab="geometry"]',
    body: () => `<p>Редактор геометрии: можно перетаскивать окна цилиндра, менять картер, ход поршня и профиль резонатора — и сразу слышать и видеть результат.</p>
      <p>Здесь же включается <b>электростартер</b>.</p>`,
    enter: () => openTabForTutorial("geometry")
  },
  {
    chapter: "settings",
    title: "🛠 Мастерская",
    target: '#screenNav [data-go="workshop"]',
    body: () => `<p>Детали изнашиваются от наработки и ломаются от перекрута, детонации, перегрева и бедной смеси. В <b>мастерской</b> видно состояние каждой детали и её можно заменить (на заглушённом моторе). Восклицательный знак на кнопке — что-то требует внимания.</p>`,
    // Указатель на кнопку экрана, без перехода (решение пользователя 2026-12-05); панель настроек её закрывает.
    enter: () => setSettingsMenuOpen(false)
  },
  {
    chapter: "settings",
    title: "💾 Гараж",
    target: '#screenNav [data-go="garage"]',
    body: () => `<p>В <b>гараже</b> — конфиги: сохраните удачную настройку, чтобы вернуться к ней, или поделитесь ссылкой/кодом с друзьями. Можно сохранить всё сразу или только геометрию.</p>`,
    // Указатель на кнопку экрана, без перехода (решение пользователя 2026-12-05).
    enter: () => setSettingsMenuOpen(false)
  },
  {
    chapter: "settings",
    title: "❔ Справка",
    target: '.tab-btn[data-tab="help"]',
    body: () => `<p>Сюда можно вернуться в любой момент: пройти обучение заново, начать с нужной главы или посмотреть список клавиш и обозначений.</p>`,
    enter: () => openTabForTutorial("help")
  },
  {
    chapter: "settings",
    title: "Готово! 🎉",
    final: true,
    body: () => `<p>Теперь вы знаете основы. Несколько идей, с чего начать:</p>
      <ul class="tut-list">
        <li>Поменяйте главный жиклёр и послушайте, как меняется мотор на полном газу.</li>
        <li>Замедлите время на холостых и найдите момент, когда поршень открывает выпускное окно.</li>
        <li>Удлините резонатор в редакторе — пик мощности сместится по оборотам.</li>
      </ul>`
  }
];

// ───────────────────────────── вспомогательное ─────────────────────────────

function setTutorialTimeScale(v) {
  timeScaleInput.value = String(v);
  timeScaleInput.dispatchEvent(new Event("input", { bubbles: true }));
}

function isTutorialStepAvailable(step) {
  const ch = TUTORIAL_CHAPTERS.find((c) => c.id === step.chapter);
  if (ch && ch.when && !ch.when()) return false;
  if (step.when && !step.when()) return false;
  return true;
}

function getAvailableTutorialChapters() {
  return TUTORIAL_CHAPTERS.filter((c) => !c.when || c.when());
}

function escapeTutorialText(s) {
  return String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

// ───────────────────────────── оверлей ─────────────────────────────

function buildTutorialOverlay() {
  if (tutorial.el) return tutorial.el;
  const root = document.createElement("div");
  root.className = "tut-root";
  root.hidden = true;
  root.innerHTML = `
    <div class="tut-spot"></div>
    <div class="tut-card" role="dialog" aria-live="polite" aria-labelledby="tutTitle">
      <div class="tut-progress"><i></i></div>
      <div class="tut-head">
        <span class="tut-chapter"></span>
        <button type="button" class="tut-close" aria-label="Выйти из обучения" title="Выйти из обучения">✕</button>
      </div>
      <h3 class="tut-title" id="tutTitle"></h3>
      <div class="tut-body"></div>
      <div class="tut-task" hidden><span class="tut-task-mark"></span><span class="tut-task-text"></span></div>
      <div class="tut-hint" hidden></div>
      <div class="tut-actions"></div>
      <div class="tut-nav">
        <button type="button" class="tut-btn tut-back">← Назад</button>
        <span class="tut-count"></span>
        <button type="button" class="tut-btn tut-next primary">Далее →</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  const q = (sel) => root.querySelector(sel);
  tutorial.el = {
    root,
    spot: q(".tut-spot"),
    card: q(".tut-card"),
    bar: q(".tut-progress > i"),
    chapter: q(".tut-chapter"),
    title: q(".tut-title"),
    body: q(".tut-body"),
    task: q(".tut-task"),
    taskMark: q(".tut-task-mark"),
    taskText: q(".tut-task-text"),
    hint: q(".tut-hint"),
    actions: q(".tut-actions"),
    back: q(".tut-back"),
    next: q(".tut-next"),
    count: q(".tut-count"),
    close: q(".tut-close")
  };
  const blurAfter = (fn) => (event) => {
    // Фокус на кнопке перехватил бы пробел/Enter; клавиши управления должны идти в симулятор.
    event.currentTarget.blur();
    fn();
  };
  tutorial.el.back.addEventListener("click", blurAfter(() => goTutorialStep(tutorial.index - 1)));
  tutorial.el.next.addEventListener("click", blurAfter(() => {
    const step = tutorial.steps[tutorial.index];
    if (step && step.final) finishTutorial(true);
    else goTutorialStep(tutorial.index + 1);
  }));
  tutorial.el.close.addEventListener("click", blurAfter(() => finishTutorial(false)));
  window.addEventListener("resize", () => tutorial.active && layoutTutorial());
  return tutorial.el;
}

function goTutorialStep(i) {
  const steps = tutorial.steps;
  if (!steps.length) return;
  i = Math.max(0, Math.min(steps.length - 1, i));
  // Глава пройдена, если из неё ушли вперёд.
  const prev = steps[tutorial.index];
  if (prev && steps[i] && steps[i].chapter !== prev.chapter && i > tutorial.index) {
    const st = loadTutorialState();
    saveTutorialState({ chapters: { ...st.chapters, [prev.chapter]: true } });
  }
  tutorial.index = i;
  tutorial.stepStartMs = performance.now();
  tutorial.doneAtMs = 0;
  tutorial.hold = 0;
  const step = steps[i];
  if (step.enter) {
    try {
      step.enter();
    } catch (err) {
      console.error("Обучение: шаг", step.title, err);
    }
  }
  renderTutorialStep();
  // Панель настроек выезжает с анимацией — пересчитываем раскладку, когда она встанет.
  setTimeout(() => tutorial.active && layoutTutorial(), 280);
}

function renderTutorialStep() {
  const el = buildTutorialOverlay();
  const steps = tutorial.steps;
  const step = steps[tutorial.index];
  const ch = TUTORIAL_CHAPTERS.find((c) => c.id === step.chapter);
  const chapters = getAvailableTutorialChapters();
  const chNum = Math.max(1, chapters.indexOf(ch) + 1);
  el.chapter.textContent = ch ? `${ch.icon} Глава ${chNum} из ${chapters.length} · ${ch.title}` : "";
  el.title.textContent = step.title;
  el.body.innerHTML = step.body();
  el.count.textContent = `${tutorial.index + 1} / ${steps.length}`;
  el.bar.style.width = `${((tutorial.index + 1) / steps.length) * 100}%`;
  el.back.disabled = tutorial.index === 0;
  el.hint.hidden = true;
  el.task.hidden = !step.check;
  el.task.classList.remove("done");
  if (step.check) el.taskText.innerHTML = step.task ? step.task() : "";
  el.actions.innerHTML = "";
  for (const a of step.actions || []) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tut-btn";
    b.textContent = a.label;
    b.addEventListener("click", (event) => {
      event.currentTarget.blur();
      a.run();
    });
    el.actions.appendChild(b);
  }
  el.actions.hidden = !(step.actions && step.actions.length);
  el.root.classList.toggle("tut-modal", !step.target);
  updateTutorialNextButton(false);
  el.card.classList.remove("tut-card-in");
  void el.card.offsetWidth;
  el.card.classList.add("tut-card-in");
  layoutTutorial();
}

function updateTutorialNextButton(done) {
  const step = tutorial.steps[tutorial.index];
  const el = tutorial.el;
  if (step.final) el.next.textContent = "Завершить ✓";
  else if (step.check && !done) el.next.textContent = "Пропустить →";
  else el.next.textContent = "Далее →";
  el.next.classList.toggle("primary", !step.check || done);
}

/** Подсветка и место карточки: рядом с целью, не заслоняя её, в пределах экрана. */
function layoutTutorial() {
  const el = tutorial.el;
  if (!el || !tutorial.active) return;
  const step = tutorial.steps[tutorial.index];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = resolveTutorialTarget(step);
  const pad = 8;
  const dim = step.dim !== false;
  el.root.classList.toggle("tut-nodim", !dim);
  // Цель целиком за экраном (сцену отлистали) — показываем карточку без подсветки.
  const visible = rect && rect.left + rect.width > 0 && rect.top + rect.height > 0 && rect.left < vw && rect.top < vh;
  if (visible) {
    el.spot.hidden = false;
    el.spot.style.left = `${rect.left - pad}px`;
    el.spot.style.top = `${rect.top - pad}px`;
    el.spot.style.width = `${rect.width + pad * 2}px`;
    el.spot.style.height = `${rect.height + pad * 2}px`;
    el.spot.style.borderRadius = rect.round ? "50%" : "14px";
  } else {
    el.spot.hidden = !dim || Boolean(step.target);
    el.spot.style.left = `${vw / 2}px`;
    el.spot.style.top = `${vh / 2}px`;
    el.spot.style.width = "0px";
    el.spot.style.height = "0px";
  }
  el.root.classList.toggle("tut-dim-full", !visible && dim);

  const card = el.card;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const m = 12;
  let x;
  let y;
  if (!visible) {
    x = (vw - cw) / 2;
    y = tut.mobile() ? Math.min(vh - ch - m, 70) : (vh - ch) / 2;
  } else {
    const r = { l: rect.left - pad, t: rect.top - pad, r: rect.left + rect.width + pad, b: rect.top + rect.height + pad };
    const options = [
      { x: r.r + m, y: r.t, fits: vw - r.r - m >= cw + m },              // справа
      { x: r.l - m - cw, y: r.t, fits: r.l - m >= cw + m },              // слева
      { x: r.l, y: r.b + m, fits: vh - r.b - m >= ch + m },              // снизу
      { x: r.l, y: r.t - m - ch, fits: r.t - m >= ch + m }               // сверху
    ];
    // Узкий экран: лучше сверху/снизу на всю ширину.
    const order = vw < 700 ? [2, 3, 0, 1] : [0, 1, 2, 3];
    const pick = order.map((k) => options[k]).find((o) => o.fits);
    if (pick) {
      x = pick.x;
      y = pick.y;
    } else {
      // Цель большая (вся сцена/панель): карточка в свободном углу поверх неё.
      x = tut.mobile() ? (vw - cw) / 2 : m;
      y = vh - ch - m;
    }
  }
  x = Math.max(m, Math.min(vw - cw - m, x));
  y = Math.max(m, Math.min(vh - ch - m, y));
  card.style.left = `${Math.round(x)}px`;
  card.style.top = `${Math.round(y)}px`;
}

function tickTutorial() {
  if (!tutorial.active) return;
  const now = performance.now();
  const dt = Math.min(0.5, (now - (tutorial.lastTickMs || now)) / 1000);
  tutorial.lastTickMs = now;
  const step = tutorial.steps[tutorial.index];
  if (!step) return;
  layoutTutorial();
  if (!step.check) return;
  const el = tutorial.el;
  let ok = false;
  try {
    ok = Boolean(step.check());
  } catch {
    ok = false;
  }
  if (tutorial.doneAtMs) {
    // Выполнено — короткая пауза, чтобы увидеть галочку, затем дальше.
    if (now - tutorial.doneAtMs > 1300) goTutorialStep(tutorial.index + 1);
    return;
  }
  tutorial.hold = ok ? tutorial.hold + dt : 0;
  if (ok && tutorial.hold >= (step.holdSec || 0)) {
    tutorial.doneAtMs = now;
    el.task.classList.add("done");
    el.hint.hidden = true;
    updateTutorialNextButton(true);
    return;
  }
  if (step.hint && (now - tutorial.stepStartMs) / 1000 > (step.hintAfterSec || 15)) {
    const text = step.hint();
    if (el.hint.hidden || el.hint.dataset.text !== text) {
      el.hint.innerHTML = `💡 ${text}`;
      el.hint.dataset.text = text;
      if (el.hint.hidden) {
        el.hint.hidden = false;
        layoutTutorial();
      }
    }
  }
}

// ───────────────────────────── запуск/выход ─────────────────────────────

function startTutorial(chapterId) {
  tutorial.steps = TUTORIAL_STEPS.filter(isTutorialStepAvailable);
  let i = 0;
  if (chapterId) {
    const k = tutorial.steps.findIndex((s) => s.chapter === chapterId);
    if (k >= 0) i = k;
  }
  buildTutorialOverlay();
  tutorial.active = true;
  tutorial.index = i;
  tutorial.el.root.hidden = false;
  document.body.classList.add("tutorial-active");
  saveTutorialState({ seen: true });
  if (!tutorial.timer) tutorial.timer = setInterval(tickTutorial, 100);
  goTutorialStep(i);
}

function finishTutorial(completed) {
  if (!tutorial.active) return;
  tutorial.active = false;
  if (tutorial.timer) {
    clearInterval(tutorial.timer);
    tutorial.timer = null;
  }
  tutorial.el.root.hidden = true;
  document.body.classList.remove("tutorial-active");
  if (completed) {
    const st = loadTutorialState();
    const chapters = { ...st.chapters };
    for (const c of getAvailableTutorialChapters()) chapters[c.id] = true;
    saveTutorialState({ finished: true, chapters });
  } else {
    saveTutorialState({ seen: true });
  }
}

/** Первое посещение: короткое приглашение, а не сразу весь тур. */
function showTutorialInvite() {
  const box = document.createElement("div");
  box.className = "tut-invite";
  box.setAttribute("role", "dialog");
  box.innerHTML = `
    <div class="tut-invite-card">
      <div class="tut-invite-ico">🏍</div>
      <h3>Впервые здесь?</h3>
      <p>Это физический симулятор двухтактного мотора. Короткое интерактивное обучение покажет, как его завести${REG.isFullDrivetrainActive() ? ", поехать" : ""} и что происходит внутри.</p>
      <div class="tut-invite-btns">
        <button type="button" class="tut-btn primary" data-act="go">Пройти обучение · 3–5 мин</button>
        <button type="button" class="tut-btn" data-act="skip">Разберусь сам</button>
      </div>
      <p class="tut-invite-note">Обучение всегда доступно: Настройки → ❔ Справка.</p>
    </div>`;
  document.body.appendChild(box);
  const close = () => box.remove();
  box.querySelector('[data-act="go"]').addEventListener("click", () => {
    close();
    startTutorial();
  });
  box.querySelector('[data-act="skip"]').addEventListener("click", () => {
    close();
    saveTutorialState({ seen: true });
  });
}

// ───────────────────────────── вкладка «Справка» ─────────────────────────────

function renderTutorialHelpPane() {
  const list = document.getElementById("tutorialChapters");
  if (!list) return;
  const st = loadTutorialState();
  list.innerHTML = "";
  getAvailableTutorialChapters().forEach((c, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tut-chapter-btn";
    const done = Boolean(st.chapters[c.id]);
    b.classList.toggle("done", done);
    b.innerHTML = `<span class="tut-chapter-ico">${c.icon}</span>
      <span class="tut-chapter-text"><b>${i + 1}. ${escapeTutorialText(c.title)}</b><small>${escapeTutorialText(c.desc)}</small></span>
      <span class="tut-chapter-state">${done ? "✓" : "›"}</span>`;
    b.addEventListener("click", () => {
      if (isMobileDevice) setSettingsMenuOpen(false);
      startTutorial(c.id);
    });
    list.appendChild(b);
  });
  const startBtn = document.getElementById("tutorialStartBtn");
  if (startBtn) startBtn.textContent = st.finished ? "▶ Пройти обучение ещё раз" : "▶ Начать обучение";
}

function initTutorial() {
  const startBtn = document.getElementById("tutorialStartBtn");
  if (startBtn) {
    startBtn.addEventListener("click", () => {
      if (isMobileDevice) setSettingsMenuOpen(false);
      startTutorial();
    });
  }
  // Вкладка могла быть показана до загрузки модуля — и перерисовывается при каждом показе
  // (простая модель / полная меняют набор глав).
  const pane = document.querySelector('.tab-pane[data-tab="help"]');
  if (pane) pane.addEventListener("toggle", renderTutorialHelpPane);
  renderTutorialHelpPane();
  // Обучение написано для 2Т — при 4Т в сцене не предлагаем.
  // Приглашение — когда игрок впервые пришёл на стенд (обучение про запуск и настройку).
  if (!loadTutorialState().seen && window.ENGINE_KIND !== "4t") {
    let invited = false;
    const inviteOnDyno = (id) => {
      if (invited || id !== "dyno") return;
      invited = true;
      setTimeout(showTutorialInvite, 700);
    };
    onScreenChange(inviteOnDyno);
  }
}

initTutorial();

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.tutorial = { startTutorial, finishTutorial };

export { TUTORIAL_CHAPTERS, TUTORIAL_STEPS, TUTORIAL_STORAGE_KEY, buildTutorialOverlay, circleRect, closeMenuForTutorial, escapeTutorialText, finishTutorial, getAvailableTutorialChapters, goTutorialStep, initTutorial, isTutorialStepAvailable, layoutTutorial, loadTutorialState, openTabForTutorial, renderTutorialHelpPane, renderTutorialStep, resolveTutorialTarget, saveTutorialState, setTutorialTimeScale, showTutorialInvite, startTutorial, tickTutorial, tut, tutorial, tutorialEngineLocalToWorld, tutorialTargets, tutorialWorldToClient, updateTutorialNextButton };
