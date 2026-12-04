import { REG } from "../engine-core/registry.ts";
import { canvas, ctx, desktopView, engineAudio, isMobileDevice, mobileView } from "../app/core.js";
import { isSettingsPaneVisible, setSettingsMenuOpen } from "../app/dom/settings-menu.js";
import { engineSound } from "../app/audio/engine-sound.js";
import { applyDeviceLayout } from "../ui/viewport/scene-fit.ts";
import { describeMixture } from "../ui/hud/stats.ts";
import { drawBackground, drawThrottleHandle } from "../app/render/section-render.js";
import { drivetrain, updateClutchLever } from "../engine-core/two-stroke/drivetrain.js";
import { isStarterButtonPressed } from "../engine-core/two-stroke/electric-starter.js";
import { showWearBanner } from "../app/render/wear-effects.js";
import { isKillSwitchActive, kickStarter, throttleHandle } from "../engine-core/two-stroke/engine-state.ts";
import { geoEditor } from "../app/editor/editor-state.js";
import { createFaultCounter, reportPhysicsFault } from "../ui/hud/fault-banner.ts";
import { kickStarterTorque, updateKickStarter, updateThrottleHandle } from "../engine-core/two-stroke/controls.ts";
import { PHYSICS_TICK_SEC } from "../engine-core/two-stroke/physics-step.ts";
import { AFR_STOICH, getTimeScale } from "../engine-core/two-stroke/gas-model.js";
import { getExhaustPxPerMm } from "../app/render/exhaust-pipe-render.js";
import { getMobileControlsHeight } from "../app/input/mobile-controls.js";

/**
 * 4Т YZ250F в сцене 2Т (index.html?engine=4t).
 *
 * Страница, поле, руль, клавиши, кнопки телефона, панорама/зум, HUD, скорость времени и
 * условия (воздух, высота, громкость, гонщик, ускорения, яркость давления, упрощённая физика)
 * — те же, что у 2Т: работает весь код 2Т, а здесь подменяются только функции, отвечающие
 * за сам двигатель (шаг физики, звук, отрисовка мотора, сводки). Ввод берётся из тех же
 * объектов 2Т: throttleHandle (газ), drivetrain.lever / brakeHold (сцепление, тормоз),
 * killSwitch (глушение), electricStarter (кнопка стартера).
 *
 * Подменяемые функции 2Т объявлены через function — их глобальные имена переназначаемы.
 */
(function () {
  "use strict";
  const FS = window.FourStroke;
  const FR = window.FourStrokeRender;
  const $ = (id) => document.getElementById(id);
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const DEG = FS.DEG;

  const UI_KEY = "fourstroke.ui.v1";
  const ENGINE_KEY = "fourstroke.engine.v1";

  const st = FS.createEngine();
  window.FourStrokeState = st; // для отладки из консоли

  /* ───────────── Где стоит мотор в мире 2Т ───────────── */
  // Мир 2Т — пиксели холста; 1 мм = столько же пикселей, сколько у 2Т (ход 54.5 мм ↔ DEFAULT_STROKE_PX).
  const K = getExhaustPxPerMm();
  // Сцена отступает от краёв холста: вид 2Т не уводит холст за край, а сверху нужен запас под
  // счётчик и кнопки (телефон) или руль (ПК).
  const OX = 520 - FR.SCENE.x0 * K;
  const OY = 300 + FR.SCENE.y1 * K;

  /* ───────────── Сохранение настроек 4Т ───────────── */
  const persistEls = Array.from(document.querySelectorAll("[data-fs-persist]"));
  const RENAMED = { idleScrew: "fsIdleScrew", revLimiterOn: "fsRevLimiterOn", starterType: "fsStarterType" };
  function loadUi() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(UI_KEY) || "null"); } catch { saved = null; }
    if (!saved) return;
    const inputs = Object.assign({}, saved.inputs || {});
    for (const [o, n] of Object.entries(RENAMED)) if (o in inputs && !(n in inputs)) inputs[n] = inputs[o];
    for (const el of persistEls) {
      if (!(el.id in inputs)) continue;
      const v = inputs[el.id];
      if (el.type === "checkbox") el.checked = Boolean(v);
      else el.value = v;
    }
    if (Array.isArray(saved.ignTrim)) st.settings.ignTrim = saved.ignTrim;
    if (saved.exhaust) FS.setExhaust(st, saved.exhaust);
  }
  let resetting = false;
  function saveUi() {
    if (resetting) return;
    const inputs = {};
    for (const el of persistEls) inputs[el.id] = el.type === "checkbox" ? el.checked : el.value;
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({ inputs, ignTrim: st.settings.ignTrim, exhaust: st.settings.exhaust }));
    } catch { /* без хранилища */ }
  }
  function saveEngine() {
    try { localStorage.setItem(ENGINE_KEY, JSON.stringify(FS.engineSnapshot(st))); } catch { /* нет хранилища */ }
  }
  function loadEngine() {
    try { FS.restoreSnapshot(st, JSON.parse(localStorage.getItem(ENGINE_KEY) || "null")); } catch { /* новый мотор */ }
  }

  /* ───────────── Настройки → модель ───────────── */
  const num = (id) => Number($(id).value);
  function electricStart() { return $("fsStarterType").value === "electric"; }
  function applyInputs() {
    const s = st.settings;
    s.idleScrew = num("fsIdleScrew");
    s.fuelScrew = num("fsFuelScrew");
    s.pilotJet = num("fsPilotJet");
    s.mainJet = num("fsMainJet");
    s.needleClip = num("fsNeedleClip");
    s.leakJet = num("fsLeakJet");
    s.pilotAirJet = num("fsPilotAirJet");
    s.mainAirJet = num("fsMainAirJet");
    s.needleD = num("fsNeedleD");
    s.needleTaper = num("fsNeedleTaper");
    s.cutaway = num("fsCutaway");
    s.floatHeight = num("fsFloatHeight");
    s.starterJet = num("fsStarterJet");
    s.pumpStart = num("fsPumpStart") / 100;
    s.octane = num("octane");
    s.revLimiterOn = $("fsRevLimiterOn").checked;
    s.revLimit = num("revLimit");
    s.lashIn = num("lashIn");
    s.lashEx = num("lashEx");
    s.camShiftIn = num("camShiftIn");
    s.camShiftEx = num("camShiftEx");
    s.camFineIn = num("camFineIn");
    s.camFineEx = num("camFineEx");
    s.decompressor = $("decompressor").checked;
    s.oilType = $("oilType").value;
    s.tensioner = $("fsTensioner").value === "manual" ? "manual" : "auto";
    s.tensionerSpring = $("fsTensionerSpring").value;
    s.tensionerTurns = num("fsTensionerTurns");
    $("fsTensionerAutoRow").hidden = s.tensioner === "manual";
    $("fsTensionerManualRow").hidden = s.tensioner !== "manual";
    // Условия — общие поля 2Т.
    const amb = num("ambientTemp"), alt = num("altitude");
    if (amb !== s.ambientC || alt !== s.altitude) {
      const wasCold = Math.abs(st.thermal.head - st.T0) < 3;
      s.ambientC = amb;
      s.altitude = alt;
      FS.applyAmbient(st);
      if (wasCold && Math.abs(st.omega) < 1) FS.setAllTemps(st, st.T0);
    }
    s.thermalAccel = num("thermalAccel");
    s.wearAccel = Math.pow(10, clamp(num("wearAccel"), 0, 30) / 10); // как у 2Т: 0…30 → ×1…×1000
    s.starterType = electricStart() ? "electric" : "kick";
    s.riderMass = num("riderMass");
    s.simplified = $("simplifiedPhysics").checked;
    const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    set("fsIdleScrewValue", s.idleScrew.toFixed(2) + " об (золотник " + (FS.slideStop(st) * 100).toFixed(1) + "%)");
    const D0 = FS.defaultSettings();
    const vs = (k, lean) => (s[k] === D0[k] ? "штатно" : (s[k] > D0[k]) === lean ? "беднее" : "богаче");
    set("fsFuelScrewValue", s.fuelScrew.toFixed(2) + " об (" + vs("fuelScrew", false) + ")");
    set("fsPilotJetValue", "#" + s.pilotJet + " (Ø" + (s.pilotJet / 100).toFixed(2) + " мм)");
    set("fsPilotAirJetValue", "#" + s.pilotAirJet + " (" + vs("pilotAirJet", true) + ")");
    set("fsMainJetValue", "#" + s.mainJet + " (Ø" + (s.mainJet / 100).toFixed(2) + " мм)");
    set("fsMainAirJetValue", "#" + s.mainAirJet + " (" + vs("mainAirJet", true) + " вверху)");
    set("fsNeedleClipValue", s.needleClip + " (" + vs("needleClip", false) + ")");
    set("fsNeedleDValue", s.needleD.toFixed(3) + " мм (" + vs("needleD", true) + " до 1/4)");
    set("fsNeedleTaperValue", s.needleTaper.toFixed(2) + "° на сторону");
    set("fsCutawayValue", s.cutaway.toFixed(2) + " мм (" + vs("cutaway", true) + " на 1/8–1/4)");
    set("fsFloatHeightValue", s.floatHeight.toFixed(2) + " мм (" + vs("floatHeight", true) + ")");
    set("fsStarterJetValue", "#" + s.starterJet);
    set("fsPumpStartValue", Math.round(s.pumpStart * 100) + "% подъёма");
    set("fsLeakJetValue", "#" + s.leakJet);
    set("octaneValue", String(s.octane));
    set("revLimitValue", s.revLimit + " об/мин");
    set("lashInValue", s.lashIn.toFixed(2) + " мм");
    set("lashExValue", s.lashEx.toFixed(2) + " мм");
    const tooth = (n) => (n === 0 ? "0 (по меткам)" : (n > 0 ? "+" : "") + n + " (" + (n * 18.9).toFixed(0) + "°)");
    set("fsTensionerTurnsValue", s.tensionerTurns.toFixed(2).replace(/\.?0+$/, "") + " об" + (s.tensionerTurns === 2 ? " (штатно)" : s.tensionerTurns < 2 ? " (слабее)" : " (туже)"));
    const D = FS.defaultSettings();
    const mark = (v, d, txt) => (Math.abs(v - d) < 1e-6 ? " (" + txt + ")" : "");
    const bv = num("fsBore"), sv = num("fsStroke"), rv = num("fsRod"), gv = num("fsGasket"), mv = num("fsMill");
    set("fsBoreValue", bv.toFixed(2) + " мм" + (Math.abs(bv - D.bore) < 1e-6 ? " (штатный)" : bv > D.bore + 1.5 ? " (big bore)" : bv > D.bore ? " (ремонтный)" : " (уменьшенный)"));
    set("fsStrokeValue", sv.toFixed(1) + " мм" + mark(sv, D.stroke, "штатный"));
    set("fsRodValue", rv.toFixed(1) + " мм" + mark(rv, D.rod, "штатный"));
    set("fsGasketValue", gv.toFixed(2) + " мм" + mark(gv, D.gasket, "штатная"));
    set("fsMillValue", mv > 0 ? mv.toFixed(2) + " мм" : "нет");
    for (const k of ["in", "ex"]) {
      const K2 = k === "in" ? "In" : "Ex";
      const lift = num("fsCam" + K2 + "Lift"), dur = num("fsCam" + K2 + "Dur");
      const max = FS.camMaxLift(k, dur, $("fsSprings").value, k === "in" ? s.lashIn : s.lashEx);
      set("fsCam" + K2 + "LiftValue", lift.toFixed(2) + " мм (предел " + max.toFixed(2) + ")");
      set("fsCam" + K2 + "DurValue", dur.toFixed(0) + "°");
      const vd = num("fsValve" + K2), v0 = FS.VALVE_STD[k];
      set("fsValve" + K2 + "Value", vd.toFixed(1) + " мм" + (Math.abs(vd - v0) < 1e-6 ? " (штатный)" : vd > v0 ? " (увеличенный)" : " (уменьшенный)"));
    }
    const pv = num("fsPortIn"), sv2 = num("fsStackL");
    set("fsPortInValue", pv.toFixed(1) + " мм" + (Math.abs(pv - 34) < 1e-6 ? " (штатный)" : pv > 34 ? " (расточен)" : " (сужен)"));
    set("fsStackLValue", sv2 > 0 ? "+" + sv2.toFixed(0) + " мм" : "нет (штатный раструб)");
    set("camShiftInValue", tooth(s.camShiftIn));
    set("camShiftExValue", tooth(s.camShiftEx));
    set("camFineInValue", (s.camFineIn > 0 ? "+" : "") + s.camFineIn + "°");
    set("camFineExValue", (s.camFineEx > 0 ? "+" : "") + s.camFineEx + "°");
    document.body.classList.toggle("estart-on", electricStart());
  }
  /* Сборка двигателя (геометрия, поршень, распредвалы, пружины) — только на заглушенном моторе. */
  const BUILD = {
    fsBore: ["bore", Number], fsStroke: ["stroke", Number], fsRod: ["rod", Number], fsPiston: ["piston", String],
    fsGasket: ["gasket", Number], fsMill: ["mill", Number], fsCams: ["cams", String], fsSprings: ["springs", String],
    fsCamInLift: ["camInLift", Number], fsCamInDur: ["camInDur", Number], fsCamExLift: ["camExLift", Number], fsCamExDur: ["camExDur", Number],
    fsValveIn: ["valveIn", Number], fsValveEx: ["valveEx", Number], fsPortIn: ["portIn", Number], fsStackL: ["stackL", Number],
  };
  /* Распредвалы: набор заполняет ползунки; тронули ползунок — «свои» (если не совпало с набором). */
  const CAM_IDS = { in: ["fsCamInLift", "fsCamInDur"], ex: ["fsCamExLift", "fsCamExDur"] };
  function presetToSliders() {
    const p = FS.CAM_PROFILES[$("fsCams").value];
    if (!p) return;
    for (const k of ["in", "ex"]) { $(CAM_IDS[k][0]).value = p[k].lift; $(CAM_IDS[k][1]).value = p[k].dur; }
  }
  function slidersToPreset() {
    const v = (id) => Number($(id).value);
    for (const [name, p] of Object.entries(FS.CAM_PROFILES)) {
      if (["in", "ex"].every((k) => Math.abs(v(CAM_IDS[k][0]) - p[k].lift) < 1e-6 && Math.abs(v(CAM_IDS[k][1]) - p[k].dur) < 1e-6)) return name;
    }
    return "custom";
  }
  /** Подъём больше допустимого при этой длительности (стакан, вершина, витки пружины) — срезать до предела. */
  function clampCams(g, quiet) {
    if (FS.CAM_PROFILES[g.cams]) return;
    for (const k of ["in", "ex"]) {
      const L = k === "in" ? "camInLift" : "camExLift", D = k === "in" ? "camInDur" : "camExDur";
      const lash = k === "in" ? st.settings.lashIn : st.settings.lashEx;
      const chk = FS.camCheck(k, g[L], g[D], g.springs, lash);
      if (chk.ok) continue;
      const max = Math.floor(FS.camMaxLift(k, g[D], g.springs, lash) * 20) / 20;
      if (!quiet) notify(chk.why + `. Подъём срезан до ${max.toFixed(2)} мм.`, "warn", "cam" + k);
      g[L] = max;
      $(CAM_IDS[k][0]).value = max;
    }
  }
  function readBuild() {
    const g = {};
    for (const [id, [k, f]] of Object.entries(BUILD)) g[k] = f($(id).value);
    return g;
  }
  function writeBuildInputs() {
    for (const [id, [k]] of Object.entries(BUILD)) $(id).value = st.settings[k];
  }
  /** Применить сборку из полей. force — при загрузке (мотор стоит, без сообщений). */
  function applyBuildInputs(force) {
    const s = st.settings;
    const g = readBuild();
    if (!force && Object.keys(g).every((k) => g[k] === s[k])) return;
    if (!force && !engineStopped()) {
      writeBuildInputs();
      notify("Сборку двигателя меняют только на заглушенном моторе.", "warn");
      return;
    }
    clampCams(g, force);
    const b = FS.engineBuild(Object.assign({}, s, g));
    if (!b.ok) {
      if (force) Object.assign(g, FS.defaultSettings());
      else {
        writeBuildInputs();
        notify("Так не собрать: " + b.why + ".", "warn");
        return;
      }
    }
    for (const k of Object.keys(g)) s[k] = g[k];
    FS.applyBuild(st);
    writeBuildInputs();
    if (!force) checkValveClearance();
  }
  /** Проворачивают коленвал рукой после сборки: дойдёт ли клапан до поршня. */
  function checkValveClearance() {
    if (edit.drag) return;   // проверят, когда отпустят точку
    for (const [vt, name] of [[st.vin, "Впускной"], [st.vex, "Выпускной"]]) {
      const g = FS.staticValveGap(st, vt);
      if (g < 0) notify(`${name} клапан упрётся в поршень (не хватает ${(-g * 1000).toFixed(2)} мм) Сдвиньте фазу, уменьшите подъём или длительность, или поставьте поршень с глубокими выборками.`, "danger", "gap" + name);
    }
  }
  const CAM_SLIDERS = [...CAM_IDS.in, ...CAM_IDS.ex];
  for (const el of persistEls) {
    const build = el.hasAttribute("data-fs-build");
    const on = () => {
      if (el.id === "fsCams") presetToSliders();
      else if (CAM_SLIDERS.includes(el.id)) $("fsCams").value = slidersToPreset();
      if (build) applyBuildInputs(false);
      applyInputs(); saveUi();
    };
    el.addEventListener("input", on);
    el.addEventListener("change", on);
  }
  for (const id of ["camShiftIn", "camShiftEx", "camFineIn", "camFineEx", "lashIn", "lashEx"]) $(id).addEventListener("change", checkValveClearance);
  for (const id of ["ambientTemp", "altitude", "thermalAccel", "wearAccel", "riderMass", "simplifiedPhysics"]) {
    const el = $(id);
    if (el) { el.addEventListener("input", applyInputs); el.addEventListener("change", applyInputs); }
  }
  // Масса гонщика — общее поле 2Т (во вкладке «Двигатель» 2Т); здесь его копия.
  $("oilLevel").addEventListener("input", () => {
    st.oil.level = num("oilLevel");
    $("oilLevelValue").textContent = st.oil.level.toFixed(2) + " л";
  });

  /* ───────────── Сетки Power Tuner ───────────── */
  function buildGrid(tableId, key, unit, min, max, step) {
    const t = $(tableId);
    const cols = ["2000", "8500", "15000"];
    const rows = [[2, "полный"], [1, "½ газа"], [0, "закрыт"]];
    let html = "<tr><th>газ \\ об/мин</th>" + cols.map((c) => `<th>${c}</th>`).join("") + "</tr>";
    for (const [ri, name] of rows) {
      html += `<tr><th>${name}</th>`;
      for (let ci = 0; ci < 3; ci += 1) html += `<td><input type="number" data-r="${ri}" data-c="${ci}" min="${min}" max="${max}" step="${step}"></td>`;
      html += "</tr>";
    }
    t.innerHTML = html;
    const sync = () => {
      for (const inp of t.querySelectorAll("input")) {
        const v = st.settings[key][inp.dataset.r][inp.dataset.c];
        inp.value = v;
        inp.classList.toggle("pos", v > 0);
        inp.classList.toggle("neg", v < 0);
        inp.title = unit;
      }
    };
    t.addEventListener("input", (e) => {
      const inp = e.target;
      if (!inp.dataset || inp.dataset.r == null) return;
      const v = clamp(Number(inp.value) || 0, min, max);
      st.settings[key][inp.dataset.r][inp.dataset.c] = v;
      inp.classList.toggle("pos", v > 0);
      inp.classList.toggle("neg", v < 0);
      saveUi();
    });
    t.addEventListener("keydown", (e) => e.stopPropagation());
    t.addEventListener("keyup", (e) => e.stopPropagation());
    return sync;
  }
  const syncTrimGrid = buildGrid("ignGrid", "ignTrim", "°", -10, 10, 0.5);
  /** Итоговое опережение в узлах сетки: заводская карта + поправка. */
  function renderIgnResult() {
    const rpms = [2000, 8500, 15000];
    const rows = [[1, "полный"], [0.5, "½ газа"], [0, "закрыт"]];
    const tps0 = st.tps;
    let html = "<tr><th>газ \\ об/мин</th>" + rpms.map((r) => `<th>${r}</th>`).join("") + "</tr>";
    for (const [t, name] of rows) {
      st.tps = t;
      html += `<tr><th>${name}</th>` + rpms.map((r) => `<td>${FS.getAdvanceDeg(st, r).toFixed(1)}</td>`).join("") + "</tr>";
    }
    st.tps = tps0;
    $("ignResult").innerHTML = html;
  }
  const syncIgnGrid = () => { syncTrimGrid(); renderIgnResult(); };
  $("ignGrid").addEventListener("input", renderIgnResult);
  $("gridResetBtn").addEventListener("click", () => {
    st.settings.ignTrim = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    syncIgnGrid(); saveUi();
  });
  $("fsCarbResetBtn").addEventListener("click", () => {
    const D = FS.defaultSettings();
    const map = {
      fsIdleScrew: D.idleScrew, fsFuelScrew: D.fuelScrew, fsPilotJet: D.pilotJet, fsPilotAirJet: D.pilotAirJet, fsMainJet: D.mainJet, fsMainAirJet: D.mainAirJet,
      fsNeedleClip: D.needleClip, fsNeedleD: D.needleD, fsNeedleTaper: D.needleTaper, fsCutaway: D.cutaway, fsFloatHeight: D.floatHeight,
      fsLeakJet: D.leakJet, fsPumpStart: Math.round(D.pumpStart * 100), fsStarterJet: D.starterJet,
    };
    for (const [id, v] of Object.entries(map)) $(id).value = v;
    applyInputs(); saveUi();
  });

  /* ───────────── Выпуск: таблица профиля, как у резонатора 2Т ───────────── */
  const pipeTable = $("fsPipeTable");
  function exhaustInfo() {
    const ex = st.settings.exhaust;
    const L = ex.pts[ex.pts.length - 1].s;
    let vol = 0;
    for (let i = 1; i < ex.pts.length; i += 1) {
      const a = ex.pts[i - 1], b = ex.pts[i];
      vol += (Math.PI / 12) * (b.s - a.s) * (a.d * a.d + a.d * b.d + b.d * b.d);
    }
    // Классическая оценка для коллектора 4Т: L(дюймы) = 850·ED/об/мин − 3, ED — длительность выпуска
    // после НМТ (180° + опережение открытия). Волна разрежения от среза приходит к клапану в перекрытие.
    let ed = 230;
    try { const ee = camEvents(st.vex); ed = 180 + (-relTo(ee.open, 180)); } catch { /* фазы ещё не посчитаны */ }
    const tuned = Math.round((850 * ed) / (L / 25.4 + 3) / 100) * 100;
    $("fsExhaustInfo").textContent = `Длина коллектора ${L} мм, объём ${(vol / 1e6 * 1000).toFixed(0)} см³, ячеек ${st.vols.hdr.length}; глушитель ${ex.mufL.toFixed(1)} л, выход Ø${ex.outD.toFixed(0)} мм. Волна разрежения настроена примерно на ${tuned} об/мин.`;
  }
  function renderPipeTable(rebuild) {
    const pts = st.settings.exhaust.pts;
    const last = pts.length - 1;
    const Lm = FS.EXH_LIMITS;
    if (rebuild || pipeTable.querySelectorAll("tbody tr").length !== pts.length) {
      const body = pts.map((p, i) => {
        const name = i === 0 ? "фланец" : i === last ? "глушитель" : String(i + 1);
        const sCell = i === 0 ? `<td class="pipe-fixed">0</td>` : `<td><input type="number" data-i="${i}" data-k="s" min="0" max="${Lm.lenMax}" step="5" value="${p.s}"></td>`;
        const dCell = `<td><input type="number" data-i="${i}" data-k="d" min="${Lm.dMin}" max="${Lm.dMax}" step="1" value="${p.d}"></td>`;
        const del = i > 0 && i < last && pts.length > 2 ? `<button type="button" class="pipe-del" data-del="${i}" title="Удалить точку">×</button>` : "";
        return `<tr><td class="pipe-name">${name}</td>${sCell}${dCell}<td>${del}</td></tr>`;
      }).join("");
      pipeTable.innerHTML = `<thead><tr><th></th><th>от фланца, мм</th><th>Ø, мм</th><th></th></tr></thead><tbody>${body}</tbody>`;
    }
    exhaustInfo();
  }
  function applyExhaust(ex) {
    FS.setExhaust(st, ex);
    $("fsMufL").value = st.settings.exhaust.mufL;
    $("fsOutD").value = st.settings.exhaust.outD;
    $("fsMufLValue").textContent = st.settings.exhaust.mufL.toFixed(1) + " л";
    $("fsOutDValue").textContent = st.settings.exhaust.outD.toFixed(0) + " мм";
    renderPipeTable(true);
    saveUi();
  }
  const cloneEx = () => JSON.parse(JSON.stringify(st.settings.exhaust));
  pipeTable.addEventListener("change", (e) => {
    const inp = e.target;
    if (!inp.dataset || inp.dataset.i === undefined) return;
    const ex = cloneEx();
    const v = Number(inp.value);
    if (Number.isFinite(v)) ex.pts[Number(inp.dataset.i)][inp.dataset.k] = v;
    applyExhaust(ex);
  });
  pipeTable.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-del]");
    if (!b) return;
    const ex = cloneEx();
    ex.pts.splice(Number(b.dataset.del), 1);
    applyExhaust(ex);
  });
  pipeTable.addEventListener("keydown", (e) => e.stopPropagation());
  $("fsPipeAddBtn").addEventListener("click", () => {
    const ex = cloneEx();
    const pts = ex.pts;
    // Новая точка — посередине самого длинного участка.
    let k = 1;
    for (let i = 1; i < pts.length; i += 1) if (pts[i].s - pts[i - 1].s > pts[k].s - pts[k - 1].s) k = i;
    pts.splice(k, 0, { s: Math.round((pts[k].s + pts[k - 1].s) / 2), d: Math.round((pts[k].d + pts[k - 1].d) / 2) });
    applyExhaust(ex);
  });
  $("fsPipeDefaultBtn").addEventListener("click", () => applyExhaust(FS.defaultExhaust()));
  for (const id of ["fsMufL", "fsOutD"]) {
    $(id).addEventListener("input", () => {
      const ex = cloneEx();
      ex.mufL = num("fsMufL");
      ex.outD = num("fsOutD");
      applyExhaust(ex);
    });
  }

  /* ───────────── Кнопки вкладок ───────────── */
  function engineStopped() { return Math.abs(st.omega) < 1; }
  const setVal = (id, v) => { const el = $(id); el.value = v; el.dispatchEvent(new Event("input")); };
  $("timingResetBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Сначала заглушите двигатель — фазы выставляются на стоящем моторе.", "warn");
    for (const id of ["camShiftIn", "camShiftEx", "camFineIn", "camFineEx"]) setVal(id, 0);
    const jumped = st.chain.skip;
    st.chain.skip = 0;
    notify(jumped ? `Цепь переставлена на ${jumped} зуб. назад — фазы по меткам.` : "Фазы выставлены по меткам.", "info");
    saveEngine();
  });
  $("lashResetBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Зазоры регулируются на заглушенном холодном моторе.", "warn");
    setVal("lashIn", 0.12); setVal("lashEx", 0.2);
    notify("Подобраны шайбы: впуск 0.12 мм, выпуск 0.20 мм.", "info");
  });
  $("oilChangeBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Масло меняют на заглушенном двигателе.", "warn");
    FS.changeOil(st, 0.95);
    $("oilLevel").value = 0.95;
    $("oilLevelValue").textContent = "0.95 л";
    notify("Масло и фильтр заменены (0.95 л).", "info");
    saveEngine();
  });
  $("fsWarmBtn").addEventListener("click", () => FS.warmUp(st));
  $("fsCoolBtn").addEventListener("click", () => FS.setAllTemps(st, st.T0));
  $("fsBuildResetBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Сборку двигателя меняют только на заглушенном моторе.", "warn");
    const D = FS.defaultSettings();
    for (const [id, [k]] of Object.entries(BUILD)) $(id).value = D[k];
    applyBuildInputs(false); applyInputs(); saveUi();
    notify(`Двигатель собран по заводу: ${(FS.SPEC.Vd * 1e6).toFixed(0)} см³, сжатие ${FS.SPEC.cr.toFixed(1)}.`, "info");
  });
  $("fsChokeToggle").addEventListener("change", () => { st.inputs.fastIdle = $("fsChokeToggle").checked; });
  $("fsHotStartToggle").addEventListener("change", () => { st.inputs.hotStart = $("fsHotStartToggle").checked; });
  $("fsTapToggle").addEventListener("change", () => { st.carb.tapOpen = $("fsTapToggle").checked; });
  $("fsSettingsResetBtn").addEventListener("click", () => {
    resetting = true; // иначе beforeunload сохранит текущие значения обратно
    try { localStorage.removeItem(UI_KEY); } catch { /* нет хранилища */ }
    location.reload();
  });
  $("fsRepairAllBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Ремонт только на заглушенном двигателе.", "warn");
    for (const k of Object.keys(FS.PART_NAMES)) replacePart(k);
    FS.changeOil(st, 0.95);
    st.wear.hours = 0;
    notify("Двигатель перебран: все детали новые, масло свежее.", "info");
    saveEngine();
    renderParts(true);
  });

  /* ───────────── Сообщения (под рулём, как подсказки 2Т) ───────────── */
  const wrap = document.querySelector(".canvas-wrap");
  const evBox = document.createElement("div");
  evBox.className = "fs-events";
  wrap.appendChild(evBox);
  const shown = [];
  function notify(text, level = "warn", key) {
    const now = performance.now();
    const dup = shown.find((s) => (key ? s.key === key : s.text === text) && now - s.t < 7000);
    if (dup) { dup.t = now; dup.text = text; dup.level = level; renderEvents(); return; }
    shown.push({ text, level, t: now, key });
    while (shown.length > 4) shown.shift();
    renderEvents();
  }
  function renderEvents() {
    const now = performance.now();
    for (let i = shown.length - 1; i >= 0; i -= 1) if (now - shown[i].t > 7000) shown.splice(i, 1);
    evBox.innerHTML = shown.map((s) => `<div class="${s.level}">${s.text}</div>`).join("");
  }
  function pollPhysicsEvents() {
    for (const ev of st.events) {
      if (ev._seen) continue;
      ev._seen = true;
      notify(ev.text, ev.level);
    }
  }

  /* ───────────── Ввод: органы управления 2Т → входы 4Т ───────────── */
  let gear = 0;
  let thrCur = 0;
  /** Подсос (пусковой плунжер FCR): C, кнопка ❄ на телефоне, клик по ручке на карбюраторе. */
  function toggleFastIdle() {
    st.inputs.fastIdle = !st.inputs.fastIdle;
  }
  let pendingChoke = false;
  let pendingHot = false;
  window.addEventListener("keydown", (e) => {
    if (e.repeat || e.code !== "KeyC") return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
    toggleFastIdle();
  });
  // Горячий пуск FCR: H.
  window.addEventListener("keydown", (e) => {
    if (e.repeat || e.code !== "KeyH") return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
    st.inputs.hotStart = !st.inputs.hotStart;
  });
  {
    const ch = $("mcChoke");
    if (ch) {
      ch.addEventListener("pointerdown", (e) => { e.preventDefault(); toggleFastIdle(); });
      ch.addEventListener("contextmenu", (e) => e.preventDefault());
    }
  }

  /* ───────────── Подмена двигателя в коде 2Т ───────────── */
  const W = REG; // реестр подменяемых функций 2Т (js/engine-core/registry.ts)
  W.isElectricStarterEnabled = electricStart;
  W.isFullDrivetrainActive = () => false;          // у 4Т пока только упрощённая модель: без КПП, сцепления и тормоза
  // (по нему же общий обработчик настроек 2Т — updateThermalSettingLabels — держит класс simplified-engine:
  //  иначе при любом изменении ползунка в HUD на кадр выскакивают передача и скорость)
  W.getIdleThrottleBase = () => 0;                 // холостые держит винт байпаса, не упор заслонки
  W.engineLocalFromWorld = (x, y) => ({ x, y });   // 4Т рисуется без наклона 2Т
  // Кикстартер — механика 2Т (перетаскивание рычага, удар по K, храповик kickDrive), геометрия — рычаг 4Т.
  W.getKickGeom = () => {
    const k = FR.KICK;
    return { pivot: { x: OX + k.pivot.x * K, y: OY - k.pivot.y * K }, length: k.L * K, rest: -k.rest, down: -k.down, hitR: 26 };
  };
  // Момент ноги на коленвале — тот же, что у 2Т (педаль → сектор → храповик), с поправкой на рычаг подлиннее.
  st.kickTorqueFn = (dt, omega) => (typeof kickStarterTorque === "function" ? 1.35 * kickStarterTorque(dt, omega) : 0);
  // Клик по сцене: краник на баке (как у 2Т) или ручка подсоса на карбюраторе.
  W.isFuelTapHit = (x, y) => {
    pendingChoke = FR.hitColdStartPx(x, y);
    pendingHot = !pendingChoke && typeof FR.hitHotStartPx === "function" && FR.hitHotStartPx(x, y);
    return pendingChoke || pendingHot || FR.hitTapPx(x, y);
  };
  W.toggleFuelTap = () => {                        // F / кнопка ⛽ — краник, как у 2Т
    if (pendingChoke) { pendingChoke = false; toggleFastIdle(); return; }
    if (pendingHot) { pendingHot = false; st.inputs.hotStart = !st.inputs.hotStart; return; }
    st.carb.tapOpen = !st.carb.tapOpen;
  };
  W.requestGearShift = () => {};                   // передач нет (упрощённая модель)
  W.updateMobileButtons = () => {
    const g = $("mcGear");
    const label = gear === 0 ? "N" : String(gear);
    if (g && g.textContent !== label) g.textContent = label;
    const fs = $("mcFuelState");
    const tap = st.carb.tapOpen ? "откр." : "закр.";
    if (fs && fs.textContent !== tap) fs.textContent = tap;
    const fuel = $("mcFuel");
    if (fuel) fuel.classList.toggle("off", !st.carb.tapOpen);
    const ch = $("mcChoke");
    if (ch) ch.classList.toggle("fs-on", Boolean(st.inputs.fastIdle));
    const ct = $("fsChokeToggle");
    if (ct.checked !== Boolean(st.inputs.fastIdle)) ct.checked = Boolean(st.inputs.fastIdle);
    const ht = $("fsHotStartToggle");
    if (ht && ht.checked !== Boolean(st.inputs.hotStart)) ht.checked = Boolean(st.inputs.hotStart);
    const tt = $("fsTapToggle");
    if (tt.checked !== st.carb.tapOpen) tt.checked = st.carb.tapOpen;
  };
  W.updateRepairTab = () => {
    // подпись ползунка «Ускорение износа» обновляла функция 2Т, которую мы подменили
    const acc = Math.pow(10, clamp(num("wearAccel"), 0, 30) / 10);
    const lbl = $("wearAccelValue");
    const txt = `×${acc < 10 ? Math.round(acc * 10) / 10 : Math.round(acc)}`;
    if (lbl && lbl.textContent !== txt) lbl.textContent = txt;
    renderParts(false);
  };
  W.updateIgnitionMapView = () => {};
  W.runAudioStep = () => {};
  // Сбой шага 4Т (Э1.12): после исключения состояние могло остаться недосчитанным — мотор
  // сбрасывается всегда, не только при NaN; баннер и консоль со стеком — как у 2Т.
  const fsFaults = createFaultCounter();
  W.recoverSimulation = (reason, err) => {
    const state = err ? "" : `ω ${st.omega}, угол ${st.th}`;
    reportPhysicsFault(fsFaults, "4Т", reason, err, state, "мотор сброшен");
    const fresh = FS.createEngine();
    // Поля, которые физика и картинка создают лениво (сеть маслоканалов oilNet, fxT, …), тоже могли
    // набрать NaN: убираем всё, чего нет у нового мотора, кроме привязки кикстартера (ставится один раз).
    const kickTorqueFn = st.kickTorqueFn;
    for (const k of Object.keys(st)) if (!(k in fresh)) delete st[k];
    Object.assign(st, fresh, { kickTorqueFn });
    applyInputs();
    FR.resetVisuals();
    notify("Физика сбилась — мотор сброшен.", "danger");
  };

  /* ───────────── Сборка на рисунке: точки тянут мышью/пальцем (как редактор геометрии 2Т) ───────────── */
  const edit = { active: false, drag: null, hover: null, pointerId: null, start: null, startVals: null };
  const toMm = (pos) => ({ x: (pos.x - OX) / K, y: (OY - pos.y) / K });
  function editHandleAt(mm) {
    let best = null, bd = (FR.edit.hitR || 6) * (isMobileDevice ? 1.6 : 1);
    for (const h of FR.edit.handles) {
      const d = Math.hypot(h.x - mm.x, h.y - mm.y);
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }
  function setEditor(on) {
    if (on && !engineStopped()) { notify("Заглушите двигатель — сборку меняют на стоящем моторе.", "warn"); return; }
    edit.active = on;
    edit.drag = null;
    for (const b of document.querySelectorAll(".fs-edit-btn")) {
      b.textContent = on ? "✓ Готово" : "✋ Тянуть точки на рисунке";
      b.classList.toggle("primary", on);
    }
    if (on) {
      // кривошип вбок — видно и шейку, и поршень посередине хода
      st.th = Math.floor(st.th / (4 * Math.PI)) * 4 * Math.PI + Math.PI / 2;
      notify("Тяните точки: жёлтые — цилиндр, ход, шатун, прокладка, край тарелки клапана (диаметр), стенка канала, раструб; оранжевые — профиль выпуска. Подъём и длительность кулачков — ползунками во вкладке «ГРМ».", "info");
      if (isMobileDevice) setSettingsMenuOpen(false);
    }
  }
  for (const b of document.querySelectorAll(".fs-edit-btn")) b.addEventListener("click", () => setEditor(!edit.active));
  W.isGeometryEditorActive = () => edit.active;
  W.handleGeometryEditorPointerDown = (event, pos) => {
    const h = editHandleAt(toMm(pos));
    if (!h) return false;
    edit.drag = h.id;
    edit.pointerId = event.pointerId;
    edit.start = toMm(pos);
    edit.h0 = Object.assign({}, h);
    edit.startVals = {
      bore: num("fsBore"), stroke: num("fsStroke"), rod: num("fsRod"), gasket: num("fsGasket"), ex: cloneEx(),
      valvein: num("fsValveIn"), valveex: num("fsValveEx"),
      port: num("fsPortIn"), stack: num("fsStackL"),
    };
    if (typeof geoEditor !== "undefined") geoEditor.dragId = h.id;   // 2Т ведёт перетаскивание и за пределами холста
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    return true;
  };
  W.handleGeometryEditorPointerMove = (event, pos) => {
    const mm = toMm(pos);
    if (edit.drag && event.pointerId === edit.pointerId) {
      const d = { x: mm.x - edit.start.x, y: mm.y - edit.start.y };
      const h = edit.h0, v = edit.startVals;
      const along = (a) => d.x * a.x + d.y * a.y;
      const setIn = (id, val) => { const e = $(id); e.value = val; };
      if (h.pipe != null) {
        const ex = JSON.parse(JSON.stringify(v.ex));
        const pt = ex.pts[h.pipe];
        pt.d = Math.round(v.ex.pts[h.pipe].d + 2 * along(h.axis));
        if (h.pipe > 0) pt.s = Math.round((v.ex.pts[h.pipe].s + along(h.tan)) / 5) * 5;
        applyExhaust(ex);
        return true;
      }
      const rng = (id, x) => { const e = $(id); return clamp(x, Number(e.min), Number(e.max)); };
      if (h.id === "valvein") setIn("fsValveIn", (Math.round(rng("fsValveIn", v.valvein + 2 * along(h.axis)) * 2) / 2).toFixed(1));
      if (h.id === "valveex") setIn("fsValveEx", (Math.round(rng("fsValveEx", v.valveex + 2 * along(h.axis)) * 2) / 2).toFixed(1));
      if (h.id === "port") setIn("fsPortIn", (Math.round(rng("fsPortIn", v.port + 2 * along(h.axis)) * 2) / 2).toFixed(1));
      if (h.id === "stack") setIn("fsStackL", Math.round(rng("fsStackL", v.stack + along(h.axis)) / 5) * 5);
      if (h.id === "bore") setIn("fsBore", (Math.round((v.bore + 2 * along(h.axis)) * 4) / 4).toFixed(2));
      if (h.id === "stroke") {
        const r = Math.hypot(h.x + d.x, h.y + d.y);
        setIn("fsStroke", (Math.round(r * 2 * 5) / 5).toFixed(1));
      }
      if (h.id === "rod") setIn("fsRod", (Math.round((v.rod + along(h.axis)) * 2) / 2).toFixed(1));
      if (h.id === "gasket") setIn("fsGasket", (Math.round((v.gasket + along(h.axis) * 0.05) * 20) / 20).toFixed(2));
      applyBuildInputs(false);
      applyInputs();
      saveUi();
      return true;
    }
    const hov = editHandleAt(mm);
    edit.hover = hov ? hov.id : null;
    canvas.style.cursor = hov ? "grab" : "";
    return false;
  };
  W.handleGeometryEditorPointerUp = (event) => {
    if (!edit.drag || event.pointerId !== edit.pointerId) return false;
    edit.drag = null;
    edit.pointerId = null;
    if (typeof geoEditor !== "undefined") geoEditor.dragId = null;
    checkValveClearance();
    return true;
  };

  /** Габариты 4Т в мире 2Т — по ним 2Т кадрирует вид (ПК и телефон). */
  W.getSceneWorldBounds = () => {
    const b = {
      x0: OX + FR.SCENE.x0 * K, x1: OX + FR.SCENE.x1 * K,
      y0: OY - FR.SCENE.y1 * K, y1: OY - FR.SCENE.y0 * K
    };
    // Холст 2Т — с запасом вокруг мотора, чтобы сцену можно было долистать до края.
    canvas.width = Math.max(canvas.width, Math.ceil(b.x1 + 520));
    canvas.height = Math.max(canvas.height, Math.ceil(b.y1 + 300));
    return b;
  };
  W.fitMobileViewToScene = () => {
    const b = REG.getSceneWorldBounds();
    const Wd = window.innerWidth, H = window.innerHeight;
    const landscape = Wd > H;
    const topReserve = landscape ? 6 : 64;
    const bottomReserve = getMobileControlsHeight() + (landscape ? 2 : 8);
    const margin = landscape ? 120 : 8;
    const availW = Math.max(120, Wd - 2 * margin);
    const availH = Math.max(120, H - topReserve - bottomReserve);
    // Главное — сам мотор (картер, цилиндр, головка); впуск и глушитель — сколько влезет (как у 2Т).
    const core = { x0: OX - 215 * K, x1: OX + 175 * K, y0: OY - 330 * K, y1: OY + 115 * K };
    const fit = Math.min(availW / (core.x1 - core.x0), availH / (core.y1 - core.y0));
    const fitScale = Math.max(0.15, fit);
    canvas.width = Math.max(canvas.width, Math.ceil(b.x1 + 300));
    canvas.height = Math.max(canvas.height, Math.ceil(b.y1 + 300 + bottomReserve / fitScale));
    const cover = Math.max(Wd / canvas.width, H / canvas.height);
    mobileView.minScale = Math.max(cover, Math.min(0.45, fit * 0.6));
    mobileView.maxScale = Math.max(1.8, fit * 3);
    mobileView.scale = Math.max(mobileView.minScale, Math.min(mobileView.maxScale, fit));
    mobileView.tx = Wd * 0.5 - 0.5 * (core.x0 + core.x1) * mobileView.scale;
    mobileView.ty = topReserve + availH * 0.5 - 0.5 * (core.y0 + core.y1) * mobileView.scale;
  };

  /**
   * Шаг физики: органы управления 2Т в реальном времени, мотор 4Т — в масштабированном.
   * Фиксированный шаг, как у 2Т (engine-core/two-stroke/physics-step.ts): тики по PHYSICS_TICK_SEC реального времени,
   * остаток кадра — в следующий кадр; результат не зависит от частоты кадров экрана.
   */
  const fsClock = { carry: 0 };
  W.runSimulationStep = (dt) => {
    if (!(dt > 0)) return 0;
    const ts = getTimeScale();
    configureSound();
    if (st.sound) engineSound.beginFrame(ts);
    fsClock.carry += dt;
    while (fsClock.carry >= PHYSICS_TICK_SEC - 1e-9) {
      fsClock.carry -= PHYSICS_TICK_SEC;
      fsPhysicsTick(PHYSICS_TICK_SEC, ts);
    }
    if (fsClock.carry < 0) fsClock.carry = 0;
    if (st.sound) engineSound.flush();
    // NaN без исключения (общая проверка кадра смотрит на состояние 2Т) — не молча (Э1.12).
    if (!Number.isFinite(st.omega) || !Number.isFinite(st.th)) {
      W.recoverSimulation("NaN в физике");
      return 0;
    }
    return ((st.th / DEG) % 360 + 360) % 360;
  };

  function fsPhysicsTick(dt, ts) {
    updateThrottleHandle(dt);
    updateKickStarter(dt);
    updateClutchLever(dt);
    // Ручку газа невозможно провернуть мгновенно: полный поворот ≈0.1 с, сброс пружиной ≈0.08 с.
    thrCur += clamp(throttleHandle.position - thrCur, -dt * 12, dt * 10);
    const inp = st.inputs;
    inp.throttle = thrCur;
    inp.start = !edit.active && electricStart() && isStarterButtonPressed();
    if (edit.active) inp.throttle = 0;
    inp.kill = isKillSwitchActive();
    // Упрощённая модель, как у 2Т: коленвал крутится свободно — нейтраль, без сцепления и тормоза.
    inp.clutch = 0;
    inp.gear = 0;
    inp.brake = 0;
    FS.update(st, dt, ts);
  }

  /** Кадр: поле 2Т, мотор 4Т в мире 2Т, руль 2Т. */
  W.drawScene = () => {
    drawBackground();
    const vs = isMobileDevice ? mobileView.scale : desktopView.scale;
    const shk = window.FourStrokeFX ? window.FourStrokeFX.shakeOffset() : { x: 0, y: 0 };
    FR.draw(ctx, st, {
      world: { k: K, ox: OX + shk.x * K, oy: OY - shk.y * K, labelScale: 1 / Math.max(0.2, vs || 1) },
      onBreak: (ev) => {
        if (typeof showWearBanner === "function") showWearBanner(ev.title, ev.cause);
        saveEngine();
      },
      timeScale: getTimeScale(),
      kick: { show: !electricStart(), press: kickStarter.press, flash: kickStarter.flash },
      estart: electricStart(),
      pressureGain: Number($("pressureVisualGain").value) || 0.2,
      edit: edit.active ? { active: edit.drag, hover: edit.hover } : null,
      particleR: 0.9 * ((Number($("mixtureRadius").value) || 2.5) / 2.5),
    });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawThrottleHandle();
  };

  /* ───────────── Звук: общий движок 2Т с параметрами 4Т ───────────── */
  function configureSound() {
    if (st.sound || typeof engineAudio === "undefined" || !engineAudio.initialized) return;
    const P = {
      rEx: 2.2, rIn: 1.5, aEx: 0.0175, aIn: 0.022, dEx: 0.035, dHiss: 0.006,
      exRadK: 2.0, inRadK: 1.2, reedK: 0.22, slapK: 45, knockK: 5, knockHz: 6800, structK: 2.6e-5,
      popK: 0.55,
      // Шипение щели дросселя гасят фильтр и воздушная коробка (−20 дБ), шум струи выхлопа —
      // набивка глушителя (−6 дБ); голые они давали сплошное «шшш» на каждом впуске.
      hissK: 0.0005, jetK: 0.007,
    };
    for (const k of Object.keys(P)) engineSound.setParam(k, P[k]);
    st.sound = engineSound;
  }
  st.sound = null;

  /* ───────────── HUD 2Т: те же строки ───────────── */
  const avg = { p: 0, lam: 1 };
  function setText(id, t) { const e = $(id); if (e && e.textContent !== t) e.textContent = t; }
  function thermalText() {
    const t = st.thermal;
    const h = t.head - 273.15;
    const notes = [];
    if (h < 45) notes.push("холодный");
    else if (h < 100) notes.push("прогревается");
    else if (t.head > 520 || t.crown > 620) notes.push("перегрев");
    else notes.push("рабочая температура");
    notes.push(`головка ${h.toFixed(0)} °C`);
    if (t.head > 470 && t.airV < 5 && Math.abs(st.omega) > 30) notes.push("мало обдува");
    return notes.join(", ");
  }
  function engineText(rpm) {
    const r = st.last;
    const notes = [];
    if (st.seized) notes.push("ЗАКЛИНИЛ — нужен ремонт");
    if (st.vin.bent > 0.05 || st.vex.bent > 0.05) notes.push("погнуты клапаны");
    if (rpm > 600) {
      if (st.vin.floatCycle > 0.25e-3 || st.vex.floatCycle > 0.25e-3) notes.push("зависание клапанов!");
      if (r.knock > 0) notes.push("детонация");
      if (st.oil.starve > 0.5) notes.push("нет смазки!");
      if (st.oil.p / 1e5 < 0.4) notes.push("низкое давление масла");
      if (st.inputs.fastIdle && st.thermal.head - 273.15 > 60) notes.push("уберите подсос");
      if (st.inputs.hotStart) notes.push("включён горячий пуск");
    }
    if (st.starter.on && rpm < 900) notes.push("прокрутка стартером");
    if (FS.bowlLevel(st) < FS.CARB.floatLevel * 0.6) notes.push(st.carb.tapOpen ? "мало бензина в камере" : "краник закрыт — кончается бензин");
    else if (!st.carb.tapOpen) notes.push("краник закрыт");
    const broken = Object.keys(st.wear.parts).filter((k) => st.wear.parts[k].broken);
    if (broken.length) notes.push("сломано: " + broken.map((k) => FS.PART_NAMES[k]).join(", "));
    return notes.length ? notes.join(", ") : "исправен";
  }
  let roT = 0, saveT = 0, lastStats = performance.now();
  W.updateStats = () => {
    const now = performance.now();
    const dt = (now - lastStats) / 1000;
    lastStats = now;
    const rpm = Math.abs(FS.rpmOf(st));
    const r = st.last;
    setText("rpmValue", String(Math.round(rpm)));
    const bar = $("hudRpmBar");
    if (bar) {
      bar.style.width = (clamp(rpm / 15000, 0, 1) * 100).toFixed(1) + "%";
      bar.classList.toggle("hot", rpm > 13000);
    }
    const running = rpm > 600;
    avg.p += ((running ? r.powerW : 0) - avg.p) * 0.25;
    const kw = Math.max(0, avg.p) / 1000;
    setText("enginePower", `${kw.toFixed(1)} кВт (${(kw * 1.36).toFixed(1)} л.с.)`);
    if (running && r.lambda > 0) {
      avg.lam += (r.lambda - avg.lam) * 0.3;
      const afr = avg.lam * FS.AFR_ST;
      setText("mixtureQuality", `${afr.toFixed(1)}:1 — ${describeMixture(avg.lam * AFR_STOICH)}${r.misfire ? ", пропуски" : ""}`);
    } else setText("mixtureQuality", "-");
    setText("hudGear", gear === 0 ? "N" : String(gear));
    setText("hudSpeed", `${Math.round(Math.abs(st.dt.v) * 3.6)} км/ч`);
    setText("hudBattery", st.starter.on ? `${st.starter.V.toFixed(1)} В · ${Math.round(st.starter.I || 0)} А` : `${st.starter.V.toFixed(1)} В · ${Math.round(st.starter.soc * 100)}%`);
    setText("thermalCondition", thermalText());
    const cond = engineText(rpm);
    setText("engineCondition", cond);
    const ec = $("engineCondition");
    if (ec) ec.style.color = /!|ЗАКЛИНИЛ|сломано|погнуты/.test(cond) ? "#ff6565" : "";
    document.body.classList.add("simplified-engine"); // скрыть передачу/скорость в HUD и ▼▲ на телефоне
    document.body.classList.toggle("estart-on", electricStart());
    drivetrain.gear = gear;
    pollPhysicsEvents();
    renderEvents();
    roT += dt; saveT += dt;
    if (roT > 0.25) { roT = 0; readouts(); renderParts(false); }
    if (saveT > 3) { saveT = 0; saveEngine(); }
  };

  /* ───────────── Сводки во вкладках ───────────── */
  function fmtDeg(d) { return (Math.round(d)).toString() + "°"; }
  /** Фазы при подъёме 1 мм (стандарт для сравнения распредвалов). */
  function camEvents(vt) {
    const shift = FS.camShift(st, vt.kind);
    const lash = vt.lashEff;
    const wear = st.wear.parts.cams.wear;
    let open = null, close = null, maxL = 0, maxAt = 0;
    let prev = false;
    for (let d = 0; d < 1440; d += 0.5) {
      const l = FS.camLift(vt, d * DEG, shift, wear) - lash;
      if (l > maxL) { maxL = l; maxAt = d; }
      const on = l >= 1e-3;
      if (on && !prev && open == null && d > 0) open = d;
      if (!on && prev && open != null && close == null) close = d;
      prev = on;
    }
    return { open: open % 720, close: close % 720, maxL, maxAt: maxAt % 720 };
  }
  function relTo(d, ref) { let x = d - ref; while (x > 360) x -= 720; while (x < -360) x += 720; return x; }

  function readouts() {
    const s = st.settings;
    const r = st.last;
    const rpm = Math.abs(FS.rpmOf(st));
    const vis = (id) => isSettingsPaneVisible($(id).closest(".tab-pane"));
    const kpa = (p) => (p / 1000).toFixed(0) + " кПа";
    if (vis("fiReadout")) {
      const kI = r.kI || 0;
      $("fiReadout").innerHTML = [
        `<span class="k">Опережение:</span> ${(st.ecu.adv || 0).toFixed(1)}° до ВМТ · <span class="k">сгорание:</span> ${r.burnDeg ? r.burnDeg.toFixed(0) + "°" : "-"}`,
        `<span class="k">Пик давления:</span> ${(r.pmax / 1e5).toFixed(0)} бар при ${((r.thPmax > 360 ? r.thPmax - 720 : r.thPmax)).toFixed(0)}° · <span class="k">ср. инд. давление:</span> ${(r.imep / 1e5).toFixed(1)} бар`,
        `<span class="k">Запас по детонации:</span> <span class="${kI > 0.95 ? "bad" : kI > 0.8 ? "warn" : "ok"}">${Math.max(0, (1 - kI) * 100).toFixed(0)}%</span>${r.knock > 0 ? ' <span class="bad">ДЕТОНАЦИЯ</span>' : ""}`,
        `<span class="k">Остаточные газы:</span> ${(r.residual * 100).toFixed(0)}% · ${r.misfire && rpm > 300 ? '<span class="warn">пропуск</span>' : "воспламенение"}`,
        st.ecu.cut && rpm > 300 ? `<span class="warn">Искра отсечена (ограничитель или кнопка глушения)</span>` : "",
      ].filter(Boolean).join("<br>");
    }
    if (vis("carbReadout")) {
      const cb = st.carb;
      const g = (x) => (x * 1000).toFixed(x < 0.01 ? 3 : 2);
      const a = cb.avg;
      const total = a.pilot + a.main + a.starter + a.pump;
      const pct = (x) => (total > 1e-7 ? Math.round((x / total) * 100) : 0);
      const lift = FS.slideLift(st);
      const G0 = FS.CARB.geo;
      const lvl = FS.bowlLevel(st) * 1000;
      const tune = FS.carbTune(st);
      const close = (G0.bowl.closeLevelM - (tune.floatHeight - G0.floatHeightRefMm) * 1e-3) * 1000;
      $("carbReadout").innerHTML = [
        `<span class="k">Золотник:</span> поднят на ${(lift * FS.SPEC.carbBore * 1000).toFixed(1)} мм (${(lift * 100).toFixed(0)}%) · <span class="k">игла в распылителе:</span> Ø${(cb.needleDiam * 1000).toFixed(3)} мм, зазор ≈ #${FS.jetNumber(cb.needleAnnulus)}`,
        `<span class="k">Разрежение:</span> у распылителя ${(cb.signalAvg / 1000).toFixed(2)} кПа · за золотником ${(cb.manifoldDep / 1000).toFixed(1)} кПа · в эмульсии ХХ ${(cb.pilotDep / 1000).toFixed(2)} кПа`,
        `<span class="k">Бензин:</span> ${(cb.avgFlow * 3600).toFixed(2)} кг/ч · ХХ ${pct(a.pilot)}% · игла/главный ${pct(a.main)}% · подсос ${pct(a.starter)}% · насос ${pct(a.pump)}% · <span class="k">в цилиндре λ:</span> ${r.lambda ? r.lambda.toFixed(2) : "-"} (${r.afr ? r.afr.toFixed(1) : "-"}:1)`,
        `<span class="k">Эмульсия:</span> воздух ХХ ${g(cb.pilotAir)} г/с · воздух главного ${g(cb.mainBleedAir)} г/с`,
        `<span class="k">Ускорительный насос:</span> ${cb.pumpFlow > 1e-5 ? `впрыск ${g(cb.pumpFlow)} г/с, давление ${(cb.pumpP / 1000).toFixed(0)} кПа` : cb.pumpLeak > 1e-6 ? `уходит в утечку, ${(cb.pumpP / 1000).toFixed(0)} кПа` : "покой"} · ход ${Math.round((cb.pumpV / G0.pump.strokeM3) * 100)}%`,
        `<span class="k">Подсос:</span> ${st.inputs.fastIdle ? '<span class="warn">включён</span>' : "выключен"} (колодец ${Math.round((cb.starterWell / (G0.starter.wellM3 * 740)) * 100)}%) · <span class="k">горячий пуск:</span> ${st.inputs.hotStart ? '<span class="warn">открыт</span>' : "закрыт"}`,
        `<span class="k">Поплавковая камера:</span> <span class="${lvl < close * 0.6 ? "bad" : lvl < close * 0.9 ? "warn" : "ok"}">${lvl.toFixed(1)} мм</span> (поплавок закрывает на ${close.toFixed(1)}) · краник ${cb.tapOpen ? "открыт" : '<span class="warn">закрыт</span>'}`,
        `<span class="k">Плёнка на стенках:</span> ${(st.film * 1e6).toFixed(1)} мг · <span class="k">наполнение:</span> ${(r.ve * 100).toFixed(0)}%`,
      ].join("<br>");
    }
    if (vis("vtReadout")) {
      const ei = camEvents(st.vin), ee = camEvents(st.vex);
      const ivo = -relTo(ei.open, 360), ivc = relTo(ei.close, 540);
      const evo = -relTo(ee.open, 180), evc = relTo(ee.close, 360);
      const gapI = st.vin.gapMinCycle ?? 1, gapE = st.vex.gapMinCycle ?? 1;
      const gapCls = (g) => (g < 0.3e-3 ? "bad" : g < 0.8e-3 ? "warn" : "ok");
      const lashCls = (l, lo) => (l < 0.01e-3 ? "bad" : l < lo ? "warn" : "ok");
      $("vtReadout").innerHTML = [
        `<span class="k">Зазор сейчас (с учётом нагрева):</span> впуск <span class="${lashCls(st.vin.lashEff, 0.06e-3)}">${(st.vin.lashEff * 1000).toFixed(2)}</span> · выпуск <span class="${lashCls(st.vex.lashEff, 0.1e-3)}">${(st.vex.lashEff * 1000).toFixed(2)}</span> мм`,
        `<span class="k">Впуск (по 1 мм):</span> откр. ${fmtDeg(ivo)} до ВМТ, закр. ${fmtDeg(ivc)} после НМТ, подъём ${(ei.maxL * 1000).toFixed(2)} мм`,
        `<span class="k">Выпуск (по 1 мм):</span> откр. ${fmtDeg(evo)} до НМТ, закр. ${fmtDeg(evc)} после ВМТ, подъём ${(ee.maxL * 1000).toFixed(2)} мм`,
        ...["in", "ex"].map((k) => {
          const vt = k === "in" ? st.vin : st.vex;
          const c = FS.camCheck(k, vt.lift, vt.dur, s.springs, k === "in" ? s.lashIn : s.lashEx);
          const cl = (x, lim, w) => (x > lim ? "bad" : x > lim * w ? "warn" : "ok");
          return `<span class="k">${k === "in" ? "Впускной" : "Выпускной"} кулачок:</span> контакт на стакане <span class="${cl(c.offset, FS.BUCKET_R, 0.985)}">${(c.offset * 1000).toFixed(1)}</span> из ${(FS.BUCKET_R * 1000).toFixed(2)} мм · радиус вершины <span class="${c.rho < 1e-3 ? "bad" : c.rho < 1.5e-3 ? "warn" : "ok"}">${(c.rho * 1000).toFixed(1)} мм</span> · ход пружины <span class="${cl(c.valveLift, c.travel, 0.97)}">${(c.valveLift * 1000).toFixed(2)}</span> из ${(c.travel * 1000).toFixed(1)} мм`;
        }),
        (() => {
          const f = FS.valveFit(FS.SPEC.bore * 1000, st.vin.Dv * 1000, st.vex.Dv * 1000);
          return `<span class="k">Клапаны:</span> Ø${(st.vin.Dv * 1000).toFixed(1)}/Ø${(st.vex.Dv * 1000).toFixed(1)} мм, перемычки между сёдлами — запас <span class="${f.margin < 0.3 ? "warn" : "ok"}">${f.margin.toFixed(1)} мм</span> · масса подвижной группы впуска ${(st.vin.mass * 1000).toFixed(0)} г`;
        })(),
        `<span class="k">Перекрытие:</span> ${fmtDeg(ivo + evc)} · <span class="k">оси кулачков:</span> впуск ${fmtDeg(relTo(ei.maxAt, 360))} после ВМТ, выпуск ${fmtDeg(-relTo(ee.maxAt, 360))} до ВМТ`,
        rpm > 300 ? `<span class="k">Мин. зазор клапан–поршень на ходу:</span> впуск <span class="${gapCls(gapI)}">${(gapI * 1000).toFixed(2)}</span> · выпуск <span class="${gapCls(gapE)}">${(gapE * 1000).toFixed(2)}</span> мм` : "",
        `<span class="k">Отрыв от кулачка:</span> впуск ${((st.vin.floatCycle || 0) * 1000).toFixed(2)} · выпуск ${((st.vex.floatCycle || 0) * 1000).toFixed(2)} мм`,
        `<span class="k">Усилие на кулачке:</span> впуск ${st.vin.Fc.toFixed(0)} Н · выпуск ${st.vex.Fc.toFixed(0)} Н`,
        (() => {
          const gI = FS.staticValveGap(st, st.vin), gE = FS.staticValveGap(st, st.vex);
          const c = (g) => (g < 0 ? "bad" : g < 0.8e-3 ? "warn" : "ok");
          return `<span class="k">Зазор клапан–поршень при сборке (на холодном):</span> впуск <span class="${c(gI)}">${(gI * 1000).toFixed(2)}</span> · выпуск <span class="${c(gE)}">${(gE * 1000).toFixed(2)}</span> мм${Math.min(gI, gE) < 0 ? ' <span class="bad">— клапан упрётся в поршень!</span>' : ""}`;
        })(),
        `<span class="k">Вытяжка цепи:</span> ${(st.wear.parts.chain.wear * 6).toFixed(1)} мм (запаздывание фаз ${(st.wear.parts.chain.wear * 7).toFixed(1)}°)`,
        (() => {
          const ch = st.chain;
          const ext = `${ch.ext.toFixed(1)} мм${s.tensioner === "auto" ? " из 8" : ""}`;
          let state = '<span class="ok">в норме</span>';
          if (ch.slack > 2) state = `<span class="bad">провис ${ch.slack.toFixed(1)} мм — цепь хлещет</span>`;
          else if (ch.slack > 0.3) state = `<span class="warn">провис ${ch.slack.toFixed(1)} мм</span>`;
          else if (ch.preload > 1.2) state = `<span class="bad">перетянута на ${ch.preload.toFixed(1)} мм</span>`;
          else if (ch.preload > 0.4) state = `<span class="warn">натяг ${ch.preload.toFixed(1)} мм</span>`;
          const atEnd = s.tensioner === "auto" && ch.ext > 7.8 ? ' <span class="bad">плунжер на упоре — менять цепь</span>' : "";
          return `<span class="k">Натяжитель:</span> вылет плунжера ${ext} · цепь ${state}${atEnd}`;
        })(),
        st.chain.jitAmp > 0.2 * DEG ? `<span class="k">Фазы гуляют:</span> <span class="warn">±${(st.chain.jitAmp / DEG).toFixed(1)}°</span>` : "",
        st.chain.skip ? `<span class="bad">Цепь перескочила на ${st.chain.skip} зуб. (${(st.chain.skip * 18.9).toFixed(0)}° запаздывания) — «Выставить по меткам»</span>` : "",
        st.chain.fric > 0.08 ? `<span class="k">Трение цепи:</span> <span class="warn">${(st.chain.fric * Math.abs(st.omega) / 1000).toFixed(2)} кВт</span>` : "",
        st.vin.bent > 0.05 || st.vex.bent > 0.05 ? `<span class="bad">Погнуты клапаны: ${st.vin.bent > 0.05 ? "впускные " : ""}${st.vex.bent > 0.05 ? "выпускные" : ""} — замена во вкладке «Ремонт»</span>` : "",
      ].filter(Boolean).join("<br>");
    }
    if (vis("fsBuildReadout")) renderBuild();
    if (vis("oilReadout")) {
      const o = st.oil;
      const nu = o.mu / (870e-6 * (1 - 0.00065 * (st.thermal.oil - 288)));
      const sup = (x) => `<span class="${x < 0.6 ? "bad" : x < 0.9 ? "warn" : "ok"}">${Math.round(Math.min(2, x) * 100)}%</span>`;
      $("oilReadout").innerHTML = [
        `<span class="k">Давление:</span> ${(o.p / 1e5).toFixed(2)} бар${o.qRelief > 1e-7 ? ' <span class="warn">(редукционный клапан открыт)</span>' : ""}`,
        `<span class="k">Подача насоса:</span> ${(o.q * 6e4).toFixed(2)} л/мин · <span class="k">через подшипники:</span> ${(o.qCons * 6e4).toFixed(2)} л/мин`,
        `<span class="k">Температура масла:</span> ${(st.thermal.oil - 273.15).toFixed(0)} °C · <span class="k">вязкость:</span> ${nu.toFixed(0)} сСт`,
        `<span class="k">Обеспеченность:</span> шатун ${sup(o.supply.bigEnd)} · распредвалы ${sup(o.supply.cams)} · поршень ${sup(o.supply.piston)}`,
        (() => {
          const be = st.bigEnd;
          const kc = be.kappa < 0.6 ? "bad" : be.kappa < 1 ? "warn" : "ok";
          const tc = be.T > 470 ? "bad" : be.T > 420 ? "warn" : "ok";
          const life = be.lifeH > 0 ? (be.lifeH > 999 ? "&gt;999" : be.lifeH.toFixed(0)) + " ч" : "—";
          return `<span class="k">Ролики шатуна:</span> <span class="${tc}">${(be.T - 273.15).toFixed(0)} °C</span> · κ <span class="${kc}">${be.kappa.toFixed(2)}</span> · нагрузка ${(be.Peq / 1000).toFixed(1)} кН · ресурс L10 ${life}`;
        })(),
        `<span class="k">Уровень:</span> ${o.level.toFixed(2)} л${o.aer > 0.05 ? ` · <span class="warn">пена в масле ${(o.aer * 100).toFixed(0)}%</span>` : ""} · <span class="k">магистрали:</span> ${(o.fill * 100).toFixed(0)}%`,
        `<span class="k">Наработка масла:</span> ${o.hours.toFixed(1)} ч${o.hours > 10 ? ' <span class="warn">— пора менять</span>' : ""} · <span class="k">потеря вязкости:</span> ${((1 - o.shear) * 100).toFixed(0)}%`,
      ].join("<br>");
      if (document.activeElement !== $("oilLevel")) {
        $("oilLevel").value = o.level.toFixed(2);
        $("oilLevelValue").textContent = o.level.toFixed(2) + " л";
      }
    }
    if (vis("fsThermalReadout")) {
      const t = st.thermal;
      const C = (k) => (t[k] - 273.15).toFixed(0) + " °C";
      const kW = (w) => (Math.max(0, w) / 1000).toFixed(1) + " кВт";
      $("fsThermalReadout").innerHTML = [
        `<span class="k">Охлаждение:</span> воздушное, обдув ${t.airV.toFixed(0)} м/с`,
        `<span class="k">Головка:</span> ${C("head")}${t.head > 520 ? ' <span class="bad">перегрев</span>' : ""} · <span class="k">цилиндр:</span> ${C("liner")}`,
        `<span class="k">Рёбра отводят:</span> головка ${kW(t.finW.head)} · цилиндр ${kW(t.finW.liner)} · картер ${kW(t.finW.oil)}`,
        `<span class="k">Днище поршня:</span> ${C("crown")}`,
        `<span class="k">Выпускные клапаны:</span> ${C("exv")} · <span class="k">впускные:</span> ${C("inv")}`,
        `<span class="k">Масло:</span> ${C("oil")} · <span class="k">коллектор:</span> ${C("hdr")}`,
        `<span class="k">Воздух:</span> ${s.ambientC} °C, ${(st.P0 / 1000).toFixed(1)} кПа`,
      ].join("<br>");
    }
  }

  /** Сводка сборки двигателя: объём, сжатие, вытеснитель, поршень, скорость поршня, бензин. */
  function renderBuild() {
    const S = FS.SPEC, s = st.settings, G = FS.GEO0;
    const cc = S.Vd * 1e6, cr = S.cr, deck = S.deckClr * 1000;
    const b = FS.engineBuild(s);
    const lim = s.revLimiterOn ? s.revLimit : 15000;
    const sp = (2 * S.stroke * lim) / 60;
    const dyn = 0.15 + 0.3 * Math.pow(lim / 12000, 2) + 0.2 * st.wear.parts.bigEnd.wear;
    const needOn = Math.round(98 + (cr - 13.8) * 3);
    const cls = (bad, warn) => (bad ? "bad" : warn ? "warn" : "ok");
    const chg = (a, b2) => (Math.abs(a - b2) > 1e-3 ? "changed" : "");
    $("fsBuildSummary").innerHTML =
      `<div class="${chg(cc, G.Vd * 1e6)}"><b>${cc.toFixed(0)} см³</b><span>рабочий объём</span></div>` +
      `<div class="${chg(cr, 13.8)}"><b>${cr.toFixed(1)}</b><span>степень сжатия</span></div>` +
      `<div class="${chg(deck, G.deckClr * 1000)}"><b>${deck.toFixed(2)} мм</b><span>поршень–головка</span></div>`;
    $("fsBuildReadout").innerHTML = [
      `<span class="k">Цилиндр:</span> Ø${(S.bore * 1000).toFixed(2)} × ${(S.stroke * 1000).toFixed(1)} мм · ход/диаметр ${(S.stroke / S.bore).toFixed(2)} · камера сгорания ${(S.Vc * 1e6).toFixed(1)} см³`,
      `<span class="k">Поршень:</span> от пальца до днища ${b.compH.toFixed(1)} мм · поршневая группа ${(S.recipMass * 1000).toFixed(0)} г · шатун/кривошип ${(S.rod / S.r).toFixed(2)}`,
      `<span class="k">Средняя скорость поршня на ${lim} об/мин:</span> <span class="${cls(sp > 27, sp > 25.5)}">${sp.toFixed(1)} м/с</span>`,
      `<span class="k">Поршень–головка на ${lim} об/мин:</span> <span class="${cls(deck < dyn, deck < dyn + 0.2)}">${(deck - dyn).toFixed(2)} мм</span> (шатун тянется, зазоры выбираются на ${dyn.toFixed(2)} мм)`,
      `<span class="k">Бензин:</span> нужен ≈${needOn}, залит <span class="${cls(s.octane < needOn - 2, s.octane < needOn)}">${s.octane}</span>${s.octane < needOn ? " — возможна детонация на полном газу" : ""}`,
    ].join("<br>");
  }

  /* ───────────── Вкладка «Ремонт»: карточки деталей, как у 2Т ───────────── */
  const PART_GROUPS = [
    ["Поршень и шатун", ["rings", "rod", "bigEnd"]],
    ["Головка и ГРМ", ["valvesIn", "valvesEx", "springsIn", "springsEx", "cams", "chain", "tensioner", "gasket", "plug"]],
    ["Смазка", ["pump"]],
  ];
  const PART_INFO = {
    rings: "Изнашиваются от наработки (быстрее на оборотах, на грязном масле и перегреве). Детонация бьёт по днищу — сначала трещины, потом прогар. Перегрев гильзы — задир, вплоть до заклинивания.",
    rod: "Выше ~14 800 об/мин (со штатным поршнем; тяжёлый поршень и длинный ход — раньше) копится усталость. Когда она дойдёт до конца, шатун обрывается и обломки пробивают картер.",
    bigEnd: "Роликовый подшипник. Ресурс по нагрузке и вязкости масла; без масла перегревается, разрывается сепаратор — ролики заклинивает.",
    valvesIn: "Титановые клапаны проседают в сёдла — зазор уменьшается. Встреча с поршнем (сбитые фазы, зависание, оборванная цепь) гнёт тарелки.",
    valvesEx: "Выпускной клапан самый горячий: без теплового зазора он не садится, не отдаёт тепло через седло и прогорает.",
    springsIn: "Усталость от наработки; зависание клапанов на перекруте бьёт витки. Лопнувшая пружина не закрывает клапан — он встречается с поршнем.",
    springsEx: "Как впускные, плюс нагрев от головки.",
    cams: "Шейки распредвалов — подшипники скольжения в алюминиевой головке. Без масла задираются за секунды, распредвал заклинивает.",
    chain: "Вытягивается от наработки (фазы запаздывают). Провисшая цепь хлещет и перескакивает на зуб; вытянутая до конца или сильно провисшая — рвётся, распредвалы встают.",
    tensioner: "Изнашивается вместе с цепью; изношенный хуже держит башмак.",
    gasket: "Детонация и высокое сжатие (тонкая прокладка, фрезерованная головка) выбивают стык; перегрев головки тоже. Пробитая — газы прорываются наружу, компрессия падает.",
    plug: "Нагар копится на богатой холодной смеси (подсос, богатый ХХ) и выгорает на горячем моторе под нагрузкой. В нагаре искра уходит мимо зазора — пропуски, залитая не искрит.",
    pump: "Трохоидный насос изнашивается медленно, быстрее на грязном масле. Изношенный даёт меньше давления.",
  };
  function partHealth(k) { const p = st.wear.parts[k]; return p.broken ? 0 : 1 - Math.max(p.wear, p.damage || 0); }
  const pct = (v) => Math.round(v * 100) + "%";
  function describePart(k) {
    const p = st.wear.parts[k];
    if (p.broken) {
      const eff = {
        rings: p.cause.includes("днище") ? "Дыра в днище: газы уходят в картер, компрессии почти нет, из выпуска — сизый дым" : "Поршень прихвачен в цилиндре",
        rod: "Двигатель разрушен, картер пробит", bigEnd: "Двигатель заклинен", cams: "Двигатель заклинен",
        valvesIn: "Погнутые клапаны не садятся: компрессии нет", valvesEx: "Клапан не держит компрессию",
        springsIn: "Клапан болтается — встретится с поршнем", springsEx: "Клапан болтается — встретится с поршнем",
        chain: "Распредвалы стоят, клапаны висят открытыми", gasket: "Пламя из стыка головки, компрессия падает",
        plug: "Искры нет — мотор не заведётся", tensioner: "", pump: "",
      }[k] || "";
      return { text: "СЛОМАНО" + (p.cause ? ": " + p.cause : ""), effect: eff };
    }
    switch (k) {
      case "rings": return { text: `износ ${pct(p.wear)}${p.damage > 0.01 ? `, трещины днища ${pct(p.damage)}` : ""}`, effect: p.wear > 0.5 ? "Прорыв газов, масло горит — сизый дым" : p.damage > 0.5 ? "Днище в трещинах — скоро прогорит" : "Компрессия в норме" };
      case "rod": return { text: `усталость ${pct(p.damage)}`, effect: p.damage > 0.3 ? "Был перекрут — шатун надо менять" : "Без нагрузок выше предела" };
      case "bigEnd": return { text: `износ ${pct(p.wear)}, ${(st.bigEnd.T - 273.15).toFixed(0)} °C`, effect: p.wear > 0.55 ? "Стучит, искрит" : "Без люфта" };
      case "valvesIn": case "valvesEx": {
        const vt = k === "valvesIn" ? st.vin : st.vex;
        return { text: `просадка ${pct(p.wear)}${vt.burnt > 0.01 ? `, прогар ${pct(vt.burnt)}` : ""}`, effect: `Зазор сейчас ${(vt.lashEff * 1000).toFixed(2)} мм` };
      }
      case "springsIn": case "springsEx": return { text: `усталость ${pct(p.wear)}`, effect: p.wear > 0.6 ? "Клапаны зависают раньше" : "Держат клапаны" };
      case "cams": return { text: `износ ${pct(p.wear)}`, effect: p.wear > 0.5 ? "Кулачки стёрты — подъём меньше" : "Профиль целый" };
      case "chain": return { text: `вытяжка ${(p.wear * 6).toFixed(1)} мм${st.chain.skip ? `, перескок на ${st.chain.skip} зуб.` : ""}`, effect: st.chain.slack > 0.3 ? `Провис ${st.chain.slack.toFixed(1)} мм — хлещет` : `Фазы запаздывают на ${(p.wear * 7).toFixed(1)}°` };
      case "tensioner": return { text: `износ ${pct(p.wear)}`, effect: `Вылет плунжера ${st.chain.ext.toFixed(1)} мм` };
      case "gasket": return { text: `повреждение ${pct(p.damage)}`, effect: p.damage > 0.6 ? "Стык прорывает — видны языки пламени" : "Герметична" };
      case "plug": return { text: `электроды ${pct(p.wear)}, нагар ${pct(p.damage)}`, effect: p.damage > 0.4 ? "Пропуски искры" : "Искра уверенная" };
      case "pump": return { text: `износ ${pct(p.wear)}`, effect: `Давление ${(st.oil.p / 1e5).toFixed(2)} бар` };
      default: return { text: "", effect: "" };
    }
  }
  const wearColor = (h) => (h > 0.7 ? "#4fc27a" : h > 0.4 ? "#e6c04a" : h > 0.15 ? "#ff9a3c" : "#ff5a4f");
  const cards = {};
  function buildParts() {
    const list = $("fsPartsList");
    list.innerHTML = "";
    for (const [group, keys] of PART_GROUPS) {
      const h = document.createElement("div");
      h.className = "repair-group";
      h.textContent = group;
      list.appendChild(h);
      for (const k of keys) {
        const card = document.createElement("div");
        card.className = "repair-card";
        card.innerHTML = `<div class="repair-head"><span class="repair-name"></span><span class="repair-pct"></span></div>
          <div class="repair-bar"><i></i></div><div class="repair-state"></div><div class="repair-effect"></div>
          <div class="repair-actions"><button type="button" class="repair-info-btn" title="Подробнее">?</button><button type="button" class="repair-btn" data-part="${k}">Заменить</button></div>
          <div class="repair-info" hidden></div>`;
        card.querySelector(".repair-name").textContent = FS.PART_NAMES[k];
        card.querySelector(".repair-info").textContent = PART_INFO[k] || "";
        card.querySelector(".repair-info-btn").addEventListener("click", () => { const i = card.querySelector(".repair-info"); i.hidden = !i.hidden; });
        list.appendChild(card);
        cards[k] = { card, pct: card.querySelector(".repair-pct"), bar: card.querySelector(".repair-bar > i"), state: card.querySelector(".repair-state"), effect: card.querySelector(".repair-effect"), btn: card.querySelector(".repair-btn") };
      }
    }
  }
  function replacePart(k) {
    FS.repairPart(st, k);
    if (window.FourStrokeFX) window.FourStrokeFX.clearPart(k);
  }
  function renderParts(force) {
    const P = st.wear.parts;
    let worst = 1, brokenN = 0;
    for (const [, keys] of PART_GROUPS) for (const k of keys) { worst = Math.min(worst, partHealth(k)); if (P[k].broken) brokenN += 1; }
    const alert = $("repairTabAlert");
    if (alert) alert.hidden = !(brokenN || st.seized || worst < 0.25);
    const pane = $("fsPartsList");
    if (!force && !isSettingsPaneVisible(pane.closest(".tab-pane"))) return;
    if (!cards.rings) buildParts();
    const stopped = engineStopped();
    for (const [, keys] of PART_GROUPS) {
      for (const k of keys) {
        const c = cards[k], h = partHealth(k), d = describePart(k);
        c.pct.textContent = P[k].broken ? "сломано" : pct(h);
        c.pct.style.color = wearColor(h);
        c.bar.style.width = Math.max(2, h * 100).toFixed(1) + "%";
        c.bar.style.background = wearColor(h);
        if (c.state.textContent !== d.text) c.state.textContent = d.text;
        if (c.effect.textContent !== d.effect) c.effect.textContent = d.effect;
        c.card.classList.toggle("broken", P[k].broken);
        c.card.classList.toggle("worn", !P[k].broken && h < 0.4);
        const pristine = h >= 0.999 && !P[k].broken;
        c.btn.disabled = !stopped || pristine;
        c.btn.textContent = P[k].broken ? "Заменить сломанное" : "Заменить";
        c.btn.title = !stopped ? "Заглушите двигатель" : pristine ? "Деталь новая" : "";
      }
    }
    const lock = st.seized ? Object.keys(P).filter((k) => P[k].broken && ["rod", "bigEnd", "cams", "rings"].includes(k)).map((k) => FS.PART_NAMES[k].toLowerCase()).join(", ") || "поршень прихватило" : "";
    $("fsRepairSummary").innerHTML = [
      `<span class="t-name">Наработка</span><span>${st.wear.hours < 1 ? Math.round(st.wear.hours * 60) + " мин" : st.wear.hours.toFixed(1) + " ч"}</span>`,
      `<span class="t-name">Общее состояние</span><span style="color:${wearColor(worst)}">${brokenN ? `сломано деталей: ${brokenN}` : worst > 0.7 ? "хорошее" : worst > 0.4 ? "требует внимания" : "пора в ремонт"}</span>`,
      `<span class="t-name">Масло</span><span>${st.oil.hours.toFixed(1)} ч${st.oil.hours > 10 ? " — пора менять" : ""}</span>`,
      `<span class="t-name">Двигатель</span><span class="${lock ? "thermal-danger" : stopped ? "" : "thermal-warn"}">${lock ? `заклинен: ${lock}` : stopped ? "заглушен — можно ремонтировать" : "работает — для ремонта заглушите"}</span>`,
    ].join("");
    $("fsRepairAllBtn").disabled = !stopped;
    $("fsRepairWornBtn").disabled = !stopped;
  }
  $("fsPartsList").addEventListener("click", (e) => {
    const k = e.target && e.target.dataset && e.target.dataset.part;
    if (!k) return;
    if (!engineStopped()) return notify("Заглушите двигатель.", "warn");
    replacePart(k);
    notify(FS.PART_NAMES[k] + " — заменено.", "info");
    saveEngine();
    renderParts(true);
  });
  $("fsRepairWornBtn").addEventListener("click", () => {
    if (!engineStopped()) return notify("Ремонт только на заглушенном двигателе.", "warn");
    const names = [];
    for (const [, keys] of PART_GROUPS) for (const k of keys) if (partHealth(k) < 0.5) { replacePart(k); names.push(FS.PART_NAMES[k]); }
    notify(names.length ? "Заменено: " + names.join(", ") : "Деталей с износом больше 50% нет.", "info");
    saveEngine();
    renderParts(true);
  });
  document.addEventListener("toggle", () => { readouts(); renderParts(true); }, true);
  window.addEventListener("beforeunload", () => { saveEngine(); saveUi(); });

  /* ───────────── Запуск ───────────── */
  loadUi();
  if ($("fsCams").value !== "custom") presetToSliders();
  loadEngine();
  applyBuildInputs(true);
  applyInputs();
  renderPipeTable(true);
  $("fsMufL").value = st.settings.exhaust.mufL;
  $("fsOutD").value = st.settings.exhaust.outD;
  $("fsMufLValue").textContent = st.settings.exhaust.mufL.toFixed(1) + " л";
  $("fsOutDValue").textContent = st.settings.exhaust.outD.toFixed(0) + " мм";
  syncIgnGrid();
  $("oilLevel").value = st.oil.level.toFixed(2);
  $("oilLevelValue").textContent = st.oil.level.toFixed(2) + " л";
  drivetrain.gear = 0;
  drivetrain.targetGear = 0;
  drivetrain.shiftTimer = 0;
  document.title = "4t YZ250F by Tolik";
  applyDeviceLayout(); // перекадрировать вид под габариты 4Т
  if (st.seized) notify("Двигатель заклинен — нужен ремонт (вкладка «Ремонт»).", "danger");
  notify(isMobileDevice
    ? "Держите жёлтую кнопку на руле, пока мотор не схватит. На холодную включите «❄ подсос», прогреется — выключите."
    : "Держите жёлтую кнопку на руле (или K), пока мотор не схватит. На холодную включите подсос (C или ручка на карбюраторе), прогреется — выключите. F — краник.", "info");
})();
