import { REG } from "../../engine-core/registry.ts";
import { getCurrentScreenId } from "../../ui/screens/screen-state.ts";
import { WEAR_PARTS, canRepairEngine, engineWear, getWearClearanceExtraM, getWearClutchFactor, getWearLockCause, getWearPartHealth, getWearPlugFactor, getWearReedLeakM2, getWearRingGapExtraM, getWearSealLeakM2, readWearAccel, repairAllEngineWear, repairWearPart, resetWearHours } from "../../engine-core/two-stroke/wear.js";
import { formatCompressionRow } from "../render/thermal-render.js";
import { engineThermal } from "../../engine-core/two-stroke/thermal.js";

// Подмена 4Т (реестр REG, до Э8): js/fourstroke/fs-mode.js заменяет эти функции своими.
REG.updateRepairTab = updateRepairTab;

/**
 * Ремонт (экран «Мастерская», js/ui/screens/workshop.ts; до Э1.9 — вкладка стенда): состояние
 * каждой детали (wear.js) и её замена. Карточки строятся один раз, дальше обновляются только числа
 * (раз в ~0.25 с, пока открыт экран). Значок «!» на кнопке «Мастерская» в полоске экранов — есть
 * сломанная или сильно изношенная деталь. Подпись ползунка «Ускорение износа» (стенд, «Физика») —
 * тоже здесь.
 */

const repairTab = { built: false, cards: {}, timer: 0, noticeTimer: null };

function formatWearHours(h) {
  if (h < 1) return `${Math.round(h * 60)} мин`;
  return `${h.toFixed(h < 10 ? 1 : 0)} ч`;
}

function getWearAccelLabel() {
  const v = readWearAccel();
  return `×${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}`;
}

function showRepairNotice(text) {
  const el = document.getElementById("repairNotice");
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
  clearTimeout(repairTab.noticeTimer);
  repairTab.noticeTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

/** Текст состояния детали: что с ней и как это проявляется. */
function describeWearPart(id) {
  const W = engineWear;
  const s = W.parts[id];
  const th = engineThermal;
  const pct = (v) => `${Math.round(v * 100)}%`;
  if (s.broken) return { text: `СЛОМАНО${s.cause ? `: ${s.cause}` : ""}`, effect: getBrokenEffectText(id, s) };
  switch (id) {
    case "piston": {
      const bits = [`юбка ${pct(s.wear)}`];
      if (s.scuff > 0.01) bits.push(`задиры ${pct(s.scuff)}`);
      if (s.damage > 0.01) bits.push(`трещины ${pct(s.damage)}`);
      if (th.holed > 0.01) bits.push(`прогар ${pct(th.holed)}`);
      const clr = (th.coldClearanceM + getWearClearanceExtraM()) * 1e3;
      return { text: bits.join(", "), effect: `Холодный зазор ${clr.toFixed(3)} мм${s.wear > 0.5 ? " — стучит при перекладке" : ""}` };
    }
    case "ring": {
      const gap = (th.ringGapColdM + getWearRingGapExtraM()) * 1e3;
      return { text: `износ ${pct(s.wear)}${s.damage > 0.01 ? `, перегрузки ${pct(s.damage)}` : ""}`, effect: `Зазор в замке ${gap.toFixed(2)} мм (норма 0.2–0.4, предел ~0.8)` };
    }
    case "cylinder":
      return { text: `никасил ${pct(s.wear)}${s.scuff > 0.01 ? `, задиры ${pct(s.scuff)}` : ""}${s.damage > 0.01 ? `, сколы ${pct(s.damage)}` : ""}`, effect: s.scuff > 0.3 ? "Зеркало задрано — компрессия падает даже с новым поршнем" : "Износ зеркала увеличивает зазоры поршня и кольца" };
    case "gasket": {
      const w = Math.max(s.wear, s.damage);
      return { text: `состояние ${pct(1 - w)}`, effect: w > 0.5 ? "Стык головки пропускает газы" : "Герметична" };
    }
    case "plug": {
      return { text: `электроды ${pct(s.wear)}, нагар ${pct(s.damage)}`, effect: `Тепловой конус ${Math.round(W.plugT - 273.15)} °C (самоочистка выше ~420 °C), искра ${pct(getWearPlugFactor())}` };
    }
    case "smallEnd":
      return { text: `износ ${pct(s.wear)}`, effect: s.wear > 0.4 ? "Звонкий стук в ВМТ" : "Палец без люфта" };
    case "bigEnd":
      return { text: `износ ${pct(s.wear)}`, effect: s.wear > 0.4 ? "Глухой стук, растёт трение, вибрация" : "Без люфта" };
    case "rod":
      return { text: `усталость ${pct(th.rodWear)}`, effect: `Нагрузка ${Math.round(th.rodLoad * 100)}% предела выносливости${th.rodLoad > 1 ? " — ПЕРЕКРУТ" : ""}` };
    case "main":
      return { text: `износ ${pct(s.wear)}`, effect: s.wear > 0.4 ? "Люфт коленвала, гул, вибрация, сальники изнашиваются быстрее" : "Вал вращается ровно" };
    case "seals": {
      const w = Math.max(s.wear, s.damage);
      return { text: `состояние ${pct(1 - w)}`, effect: `Подсос воздуха ${(getWearSealLeakM2() * 1e6).toFixed(1)} мм²${w > 0.5 ? " — смесь беднеет, холостой «висит»" : ""}` };
    }
    case "reed": {
      const w = Math.max(s.wear, s.damage);
      return { text: `усталость ${pct(s.wear)}${s.damage > 0.01 ? `, удары вспышек ${pct(s.damage)}` : ""}`, effect: `Обратный пропуск ${(getWearReedLeakM2() * 1e6).toFixed(1)} мм²${w > 0.6 ? " — сколы на кончиках" : ""}` };
    }
    case "clutch":
      return { text: `фрикционы ${pct(Math.max(s.wear, s.damage))}`, effect: REG.isFullDrivetrainActive() ? `Запас момента ${pct(getWearClutchFactor())}` : "Работает только в полной модели" };
    default:
      return { text: "", effect: "" };
  }
}

function getBrokenEffectText(id, s) {
  switch (id) {
    case "piston": return s.lock ? "Коленвал заклинен обломками" : "Нет компрессии — газы уходят в картер";
    case "ring": return "Компрессия упала, обломки рвут зеркало цилиндра";
    case "cylinder": return "Покрытие отслоилось — сильный прорыв газов и износ кольца";
    case "gasket": return "Газы и пламя бьют из стыка, компрессия упала";
    case "plug": return "Нет искры — двигатель не заведётся";
    case "smallEnd": return "Двигатель заклинен";
    case "bigEnd": return "Двигатель заклинен, шатун оборван";
    case "rod": return "Двигатель заклинен";
    case "main": return "Коленвал заклинен";
    case "seals": return "Сильный подсос воздуха — очень бедная смесь, перегрев";
    case "reed": return "Смесь выбрасывает обратно в карбюратор";
    case "clutch": return "Сцепление буксует под любой нагрузкой";
    default: return "";
  }
}

function buildRepairList() {
  const list = document.getElementById("repairList");
  if (!list) return;
  list.innerHTML = "";
  let group = "";
  for (const p of WEAR_PARTS) {
    if (p.group !== group) {
      group = p.group;
      const h = document.createElement("div");
      h.className = "repair-group";
      h.textContent = group;
      list.appendChild(h);
    }
    const card = document.createElement("div");
    card.className = "repair-card";
    card.innerHTML = `
      <div class="repair-head">
        <span class="repair-name"></span>
        <span class="repair-pct"></span>
      </div>
      <div class="repair-bar"><i></i></div>
      <div class="repair-state"></div>
      <div class="repair-effect"></div>
      <div class="repair-actions">
        <button type="button" class="repair-info-btn" title="Подробнее">?</button>
        <button type="button" class="repair-btn">Заменить</button>
      </div>
      <div class="repair-info" hidden></div>`;
    card.querySelector(".repair-name").textContent = p.name;
    card.querySelector(".repair-info").textContent = p.info;
    card.querySelector(".repair-info-btn").addEventListener("click", () => {
      const info = card.querySelector(".repair-info");
      info.hidden = !info.hidden;
    });
    card.querySelector(".repair-btn").addEventListener("click", () => {
      if (!repairWearPart(p.id)) showRepairNotice("Сначала заглушите двигатель — на ходу деталь не заменить.");
      else showRepairNotice(`Заменено: ${p.name}`);
      REG.updateRepairTab(true);
    });
    list.appendChild(card);
    repairTab.cards[p.id] = {
      card,
      pct: card.querySelector(".repair-pct"),
      bar: card.querySelector(".repair-bar > i"),
      state: card.querySelector(".repair-state"),
      effect: card.querySelector(".repair-effect"),
      btn: card.querySelector(".repair-btn")
    };
  }
  repairTab.built = true;
}

function getWearColor(health) {
  if (health > 0.7) return "#4fc27a";
  if (health > 0.4) return "#e6c04a";
  if (health > 0.15) return "#ff9a3c";
  return "#ff5a4f";
}

function updateRepairAlert() {
  const el = document.getElementById("repairTabAlert");
  if (!el) return;
  let bad = false;
  for (const p of WEAR_PARTS) {
    if (getWearPartHealth(p.id) < 0.25) bad = true;
  }
  el.hidden = !bad;
}

function updateRepairTab(force = false) {
  updateRepairAlert();
  const pane = document.getElementById("repairGroup");
  // Карточки освежаются, пока открыт экран «Мастерская» (js/ui/screens/workshop.ts).
  if (!force && !(pane && getCurrentScreenId() === "workshop")) return;
  if (!repairTab.built) buildRepairList();
  const stopped = canRepairEngine();
  const W = engineWear;
  let worst = 1;
  let brokenN = 0;
  for (const p of WEAR_PARTS) {
    const c = repairTab.cards[p.id];
    if (!c) continue;
    const s = W.parts[p.id];
    const health = getWearPartHealth(p.id);
    worst = Math.min(worst, health);
    if (s.broken) brokenN += 1;
    const d = describeWearPart(p.id);
    c.pct.textContent = s.broken ? "сломано" : `${Math.round(health * 100)}%`;
    c.pct.style.color = getWearColor(health);
    c.bar.style.width = `${Math.max(2, health * 100).toFixed(1)}%`;
    c.bar.style.background = getWearColor(health);
    c.state.textContent = d.text;
    c.effect.textContent = d.effect;
    c.card.classList.toggle("broken", s.broken);
    c.card.classList.toggle("worn", !s.broken && health < 0.4);
    const pristine = health >= 0.999 && !s.broken;
    c.btn.disabled = !stopped || pristine;
    c.btn.textContent = s.broken ? "Заменить сломанное" : "Заменить";
    c.btn.title = !stopped ? "Заглушите двигатель" : pristine ? "Деталь новая" : "";
  }
  const sum = document.getElementById("repairSummary");
  if (sum) {
    const lock = getWearLockCause();
    const lines = [
      `<span class="t-name">Наработка</span><span>${formatWearHours(W.hours)}</span>`,
      `<span class="t-name">Общее состояние</span><span style="color:${getWearColor(worst)}">${brokenN ? `сломано деталей: ${brokenN}` : worst > 0.7 ? "хорошее" : worst > 0.4 ? "требует внимания" : "пора в ремонт"}</span>`,
      typeof formatCompressionRow === "function" ? formatCompressionRow() : "",
      `<span class="t-name">Двигатель</span><span class="${lock ? "thermal-danger" : stopped ? "" : "thermal-warn"}">${lock ? `заклинен: ${lock}` : stopped ? "заглушен — можно ремонтировать" : "работает — для ремонта заглушите"}</span>`
    ];
    sum.innerHTML = lines.join("");
  }
  const allBtn = document.getElementById("repairAllBtn");
  if (allBtn) allBtn.disabled = !stopped;
  const wornBtn = document.getElementById("repairWornBtn");
  if (wornBtn) wornBtn.disabled = !stopped;
  const accelLbl = document.getElementById("wearAccelValue");
  if (accelLbl) accelLbl.textContent = getWearAccelLabel();
}

function initRepairTab() {
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", fn);
  };
  bind("repairAllBtn", () => {
    if (!repairAllEngineWear()) showRepairNotice("Сначала заглушите двигатель.");
    else showRepairNotice("Капремонт выполнен: все детали новые.");
    REG.updateRepairTab(true);
  });
  bind("repairWornBtn", () => {
    if (!canRepairEngine()) {
      showRepairNotice("Сначала заглушите двигатель.");
      return;
    }
    const names = [];
    for (const p of WEAR_PARTS) {
      if (getWearPartHealth(p.id) < 0.5 && repairWearPart(p.id)) names.push(p.name);
    }
    showRepairNotice(names.length ? `Заменено: ${names.join(", ")}` : "Деталей с износом больше 50% нет.");
    REG.updateRepairTab(true);
  });
  bind("repairHoursResetBtn", () => {
    resetWearHours();
    REG.updateRepairTab(true);
  });
  const accel = document.getElementById("wearAccel");
  if (accel) accel.addEventListener("input", () => REG.updateRepairTab(true));
  const pane = document.getElementById("repairGroup");
  if (pane) pane.addEventListener("toggle", () => REG.updateRepairTab(true));
  setInterval(() => {
    try {
      REG.updateRepairTab();
    } catch (err) {
      console.error(err);
    }
  }, 250);
  REG.updateRepairTab(true);
}

initRepairTab();

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.repairTab = { updateRepairTab: REG.updateRepairTab, showRepairNotice };

export { buildRepairList, describeWearPart, formatWearHours, getBrokenEffectText, getWearAccelLabel, getWearColor, initRepairTab, repairTab, showRepairNotice, updateRepairAlert, updateRepairTab };
