// Дымовая проверка в настоящем Chromium через сервер Vite (или собранную версию: SMOKE_PREVIEW=1): оба мотора, экраны
// (меню → заглушки → стенд → верстак → меню, пауза физики в меню, «назад» браузера), все вкладки, кнопки
// панели, клавиши, вид снаружи, разборка. Печатает ошибки консоли и страницы.
//   node tools/harness/browser-smoke.mjs [url-базы, по умолчанию поднимет vite сам]
import { chromium } from "playwright-core";
import { createServer, preview } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { engineSettingsFromLegacyStorage } from "../../js/engine-core/tune/legacy.ts";
import { workerProbe, maxOutputDeviation } from "./worker-probe.mjs";
import { workerCore } from "./core-driver.mjs";

const ROOT = process.env.SMOKE_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
function findChromium() {
  const base = path.join(process.env.HOME, ".cache/ms-playwright");
  for (const d of existsSync(base) ? readdirSync(base) : []) {
    const p = path.join(base, d, "chrome-headless-shell-linux64/chrome-headless-shell");
    if (d.startsWith("chromium_headless_shell") && existsSync(p)) return p;
  }
  throw new Error("не найден chromium (npx playwright install chromium-headless-shell)");
}

// SMOKE_PREVIEW=1 — проверять собранную версию (dist/, после npm run build), а не dev-сервер.
const server = process.env.SMOKE_PREVIEW
  ? await preview({ root: ROOT, preview: { port: 5181, strictPort: true }, logLevel: "error" })
  : await createServer({ root: ROOT, server: { port: 5181, strictPort: true }, logLevel: "error" });
if (!process.env.SMOKE_PREVIEW) await server.listen();
const browser = await chromium.launch({ executablePath: findChromium() });
let failed = false;
for (const kind of ["2t", "4t"]) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  // Обучение при первом визите перекрывает экран — помечаем его просмотренным.
  await page.addInitScript(() => localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} })));
  await page.goto(`http://localhost:5181/index.html?engine=${kind}`);
  await page.waitForTimeout(1500);
  const step = async (label, fn) => {
    try { await fn(); } catch (e) { errors.push(`${label}: ${e.message.split("\n")[0]}`); }
    await page.waitForTimeout(150);
  };
  const screenId = () => page.evaluate(() => document.body.dataset.screen);
  const simClock = () => page.evaluate(() => window.TwostrokeModules.store.timing.simClockSec);
  const expect = (label, ok) => { if (!ok) errors.push("экраны: " + label); };
  const go = (id) => step("go " + id, async () => {
    await page.click(`.game-screen:not([hidden]) [data-go="${id}"], #screenNav [data-go="${id}"]`, { timeout: 3000 });
    await page.waitForTimeout(300);
    expect(`ожидался экран ${id}, а открыт ${await screenId()}`, (await screenId()) === id);
  });
  // Экраны (ui/main.ts): старт в главном меню, физика стоит; заглушки открываются и закрываются.
  expect("старт не в главном меню", (await screenId()) === "menu");
  expect("меню не видно", await page.isVisible("#mainMenu"));
  { const t0 = await simClock(); await page.waitForTimeout(400); expect("в меню идёт физика", (await simClock()) === t0); }
  for (const id of ["race", "shop", "online"]) {
    await go(id);
    expect(`заглушка ${id} не видна`, await page.isVisible("#stubScreen"));
    await go("menu");
  }
  // Рабочие экраны из меню (Э1.9): не заглушки, полоска экранов видна, физика на паузе.
  for (const [id, el] of [["garage", "#garageScreen"], ["workshop", "#workshopScreen"]]) {
    await go(id);
    expect(`экран ${id} не виден`, await page.isVisible(el));
    expect(`на экране ${id} заглушка`, !(await page.isVisible("#stubScreen")));
    expect(`на экране ${id} нет полоски экранов`, await page.isVisible("#screenNav"));
    await go("menu");
  }
  await go("workbench");
  if (kind === "2t") expect("на верстаке не включилась разборка", await page.isVisible(".assembly-bar"));
  // Полоска экранов (пять кнопок) не закрывает кнопки «Разборка» и «Целиком» и ракурсы.
  if (kind === "2t") {
    const hits = await page.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); return e && e.offsetParent !== null ? e.getBoundingClientRect() : null; };
      const cross = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const els = ["#screenNav", "#assemblyToggle", "#engineViewToggle", ".view-bar"];
      const out = [];
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) if (cross(r(els[i]), r(els[j]))) out.push(`${els[i]} × ${els[j]}`);
      return out;
    });
    expect(`на верстаке кнопки наезжают: ${hits.join(", ")}`, hits.length === 0);
  }
  expect("на верстаке видна панель настроек", !(await page.isVisible("#mobileMenuBtn")));
  await go("dyno");
  expect("на стенде видна разборка", !(await page.isVisible(".assembly-bar")));
  { const t0 = await simClock(); await page.waitForTimeout(400); expect("на стенде стоит физика", (await simClock()) > t0); }
  await step("back", async () => { await page.goBack(); await page.waitForTimeout(300); expect("«назад» не вернул на верстак", (await screenId()) === "workbench"); });
  await step("forward", async () => { await page.goForward(); await page.waitForTimeout(300); expect("«вперёд» не вернул на стенд", (await screenId()) === "dyno"); });
  const press = (k, ms = 80) => step("key " + k, async () => { await page.keyboard.down(k); await page.waitForTimeout(ms); await page.keyboard.up(k); });
  await step("warm", () => page.evaluate(() => { document.getElementById(window.ENGINE_KIND === "4t" ? "fsWarmBtn" : "thermalWarmBtn")?.click(); }));
  if (kind === "2t") { for (let i = 0; i < 4; i++) { await press("k"); await page.waitForTimeout(500); } }
  else await press("k", 3000);
  await page.waitForTimeout(1000);
  await press("w", 1500);
  await page.waitForTimeout(800);
  const rpm = await page.evaluate(() => window.ENGINE_KIND === "4t" ? window.FourStrokeState.omega * 60 / 2 / Math.PI : window.TwostrokeModules.gasModel.omega * 60 / 2 / Math.PI);
  if (kind === "2t") {
    // Стенд идёт через EngineCore (ТЗ Э1.3): тики ядра растут, его выход — это и есть мотор сцены.
    await step("engine core", async () => {
      const a = await page.evaluate(() => window.TwostrokeDebug.engineCore.readOutputs());
      await page.waitForTimeout(300);
      const b = await page.evaluate(() => ({ o: window.TwostrokeDebug.engineCore.readOutputs(), rpm: window.TwostrokeModules.gasModel.omega * 60 / 2 / Math.PI }));
      expect("EngineCore стенда не шагает", b.o.tick > a.tick);
      expect(`EngineCore: обороты ${b.o.rpm} ≠ мотора сцены ${b.rpm}`, Math.abs(b.o.rpm - b.rpm) < 1e-6 * Math.max(1, b.rpm));
    });
    // Ядро в Web Worker (ТЗ Э1.4): тот же короткий прогон в Chromium и в Node (worker_threads).
    await step("web worker", async () => {
      const inBrowser = await page.evaluate(async (src) => {
        const probe = (0, eval)(`(${src})`);
        const core = await window.TwostrokeDebug.createWorkerEngineCore();
        try { return await probe(core); } finally { await core.close(); }
      }, workerProbe.toString());
      const nodeCore = await workerCore();
      const inNode = await workerProbe(nodeCore);
      await nodeCore.close();
      const { worst, where } = maxOutputDeviation(inNode, inBrowser);
      const last = inBrowser[inBrowser.length - 1];
      expect("Web Worker: мотор не крутится на стенде", last.rpm > 8900 && last.powerW > 0);
      console.log(`2t: Web Worker в Chromium: ${Math.round(last.rpm)} об/мин, ${(last.powerW / 1000).toFixed(2)} кВт; расхождение с Node (worker_threads) — наибольшее ${worst.toExponential(2)} (относительное${where ? `, ${where}` : ""}) — для сведения, Э9.3`);
    });
  }
  // все вкладки
  const tabs = await page.$$eval(".tab-btn", (bs) => bs.filter((b) => b.offsetParent !== null).map((b) => b.dataset.tab));
  await step("open menu", () => page.evaluate(() => document.getElementById("mobileMenuBtn")?.click()));
  for (const t of tabs) await step("tab " + t, () => page.click(`.tab-btn[data-tab="${t}"]:visible`, { timeout: 3000 }));
  // Э1.9: «Ускорение износа» — на стенде, во вкладке «Физика»; ползунок доходит до настроек ядра.
  await step("wearAccel", async () => {
    expect("ползунок «Ускорение износа» не во вкладке «Физика»", await page.evaluate(() => Boolean(document.querySelector('.tab-pane[data-tab="physics"] #wearAccel'))));
    await page.click('.tab-btn[data-tab="physics"]:visible', { timeout: 3000 });
    expect("ползунок «Ускорение износа» не виден", await page.isVisible("#wearAccel"));
    await page.evaluate(() => { const el = document.getElementById("wearAccel"); el.value = "10"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.waitForTimeout(400);
    expect(`подпись ускорения износа: ${await page.textContent("#wearAccelValue")}`, (await page.textContent("#wearAccelValue")) === "×10");
    if (kind === "2t") expect("ускорение износа не дошло до ядра", await page.evaluate(() => window.TwostrokeDebug.engineCore.readSettings().sim.wearAccel === 10));
    await page.evaluate(() => { const el = document.getElementById("wearAccel"); el.value = "0"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  });
  // нажать безопасные кнопки сброса/прогрева в панели
  for (const id of ["carbResetBtn", "thermalCoolBtn", "thermalWarmBtn", "ignitionMapResetBtn", "fsCarbResetBtn", "timingResetBtn", "lashResetBtn", "fsWarmBtn"]) {
    await step("btn " + id, () => page.evaluate((i) => { const b = document.getElementById(i); if (b && b.offsetParent !== null) b.click(); }, id));
  }
  await step("close menu", () => page.evaluate(() => document.getElementById("menuCloseBtn")?.click()));
  // На стенде ракурсов нет: V не уводит из живого разреза.
  await press("v");
  if (kind === "2t") expect("на стенде V включила вид снаружи", !(await page.evaluate(() => window.TwostrokeDebug.isExteriorView())));
  await press("v");
  await go("workbench");
  await press("v"); await page.waitForTimeout(600); await press("v");
  await press("c"); await press("f"); await press("f"); await press("e"); await press("q"); await press("i", 300);
  // разборка (2Т): кнопка «Разборка», затем Esc
  if (kind === "2t") {
    await step("assembly", async () => {
      const b = await page.$("#assemblyToggle");
      if (b) { await b.click(); await page.waitForTimeout(600); await page.mouse.click(700, 400); await page.waitForTimeout(600); await page.keyboard.press("Escape"); }
    });
    await step("engine views", async () => {
      // Ракурсы (views/engine-views.js): все по клавишам 1–8, рентген, назад в разрез.
      for (let i = 2; i <= 8; i += 1) {
        await page.keyboard.press(`Digit${i}`);
        await page.waitForTimeout(500);
      }
      await page.keyboard.press("Digit2");
      await page.keyboard.press("KeyX");
      await page.waitForTimeout(300);
      await page.keyboard.press("KeyX");
      await page.keyboard.press("Digit1");
      await page.waitForTimeout(500);
    });
  }
  await go("dyno");
  if (kind === "2t") {
    await step("geometry editor", () => page.evaluate(() => { document.getElementById("geometryEditBtn")?.click(); }));
    await page.waitForTimeout(400);
    // Э1.10: пока редактор открыт, приложение не шагает ядро (physics-step о редакторе не знает);
    // после закрытия физика идёт дальше.
    const ticks = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readOutputs().tick);
    expect("редактор геометрии не открылся", await page.evaluate(() => window.TwostrokeRegistry.isGeometryEditorActive()));
    { const t0 = await ticks(); await page.waitForTimeout(400); expect("при открытом редакторе ядро шагает", (await ticks()) === t0); }
    await step("geometry editor cancel", () => page.evaluate(() => { document.getElementById("geometryCancelBtn")?.click(); }));
    { const t0 = await ticks(); await page.waitForTimeout(400); expect("после закрытия редактора физика стоит", (await ticks()) > t0); }
    await step("geometry editor again", () => page.evaluate(() => { document.getElementById("geometryEditBtn")?.click(); }));
    await page.waitForTimeout(200);
  }
  // Уход в меню закрывает редактор и ставит физику на паузу; возврат — продолжает.
  await go("menu");
  expect("редактор геометрии остался открыт", !(await page.evaluate(() => window.TwostrokeRegistry.isGeometryEditorActive())));
  { const t0 = await simClock(); await page.waitForTimeout(400); expect("в меню идёт физика (после стенда)", (await simClock()) === t0); }
  await go("dyno");
  await page.waitForTimeout(800);
  console.log(`${kind}: об/мин после газа ${Math.round(rpm)}, вкладок ${tabs.length}, экраны проверены, ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.5: настройки мотора в браузере — старые сохранения (user-settings.v2, ignition-map.v2) →
// EngineSettings в ядре; ползунок пишет в ядро; конфиг v1 кодом TSC1.; сброс карты; перезагрузка.
{
  const fx = JSON.parse(readFileSync(path.join(ROOT, "tools/harness/fixtures/tune-legacy.json"), "utf8"));
  const want = engineSettingsFromLegacyStorage(fx.legacyStorage["twostroke.user-settings.v2"], fx.legacyStorage["twostroke.ignition-map.v2"]);
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript((fx) => {
    if (sessionStorage.getItem("tune-seeded")) return; // перезагрузка — с тем, что сохранила страница
    sessionStorage.setItem("tune-seeded", "1");
    localStorage.clear();
    localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} }));
    for (const [k, v] of Object.entries(fx.legacyStorage)) localStorage.setItem(k, JSON.stringify(v));
  }, fx);
  const expect = (label, ok) => { if (!ok) errors.push("настройки: " + label); };
  const settings = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readSettings());
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
  await page.waitForTimeout(1500);
  expect("старые сохранения → ядро", same(await settings(), want));
  // Э1.7: мотор и водитель — в профиле игрока, условия и симуляция — в настройках устройства;
  // старый ключ engine-settings.v1 больше не пишется (и не удаляется).
  const stored = () => page.evaluate(() => ({
    profile: JSON.parse(localStorage.getItem("twostroke.profile")),
    device: JSON.parse(localStorage.getItem("twostroke.device-settings.v1")),
    old: localStorage.getItem("twostroke.engine-settings.v1")
  }));
  { const st = await stored();
    expect("профиль: мотор и водитель", st.profile && same(st.profile.engines[0].tune, want.tune) && same(st.profile.rider, want.rider));
    expect("устройство: условия и симуляция", st.device && same(st.device.ambient, want.ambient) && same(st.device.sim, want.sim));
    expect("старый ключ engine-settings.v1 не пишется", st.old === null);
    expect("старые ключи на месте", (await page.evaluate(() => localStorage.getItem("twostroke.user-settings.v2"))) !== null); }
  expect("поле главного жиклёра", (await page.inputValue("#mainJet")) === String(fx.panel.mainJet));
  await page.evaluate(() => { const el = document.getElementById("mainJet"); el.value = "200"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  expect("ползунок → ядро", (await settings()).tune.carb.mainJet === 200);
  expect("подпись ползунка", (await page.textContent("#mainJetValue")).includes("#200"));
  const notes = await page.evaluate(async (code) => window.TwostrokeModules.configs.applyConfig(await window.TwostrokeModules.configs.decodeConfigText(code)), fx.configCode);
  expect(`конфиг v1 без замечаний (${notes})`, notes.length === 0);
  expect("конфиг v1 (код TSC1.) → ядро", same(await settings(), want));
  expect("громкость из конфига", (await page.inputValue("#masterVolume")) === "80");
  await page.evaluate(() => document.getElementById("ignitionMapResetBtn").click());
  const afterReset = await settings();
  expect("сброс карты зажигания", same(afterReset.tune.ignition.mapDeg, [8, 18, 14, 10, 12, 14, 12, 12, 15, 15, 15, 16, 18]));
  await page.evaluate(() => { const el = document.getElementById("timeScale"); el.value = "40"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  expect("скорость времени → ядро", (await settings()).sim.timeScale === 40);
  await page.reload();
  await page.waitForTimeout(1500);
  // Скорость времени, как и до Э1.5, после перезагрузки — из разметки (×1).
  expect("после перезагрузки — сохранённое", same(await settings(), afterReset));
  console.log(`настройки мотора (Э1.5): миграция старых сохранений, ползунок → ядро, конфиг v1 по коду, сброс карты, перезагрузка — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.6–Э1.7: старое сохранение (детали, износ, обучение, конфиги) → профиль; склад на верстаке:
// снять изношенный цилиндр, поставить новый, вернуть старый — износ тот же; стоящую деталь не заменить.
{
  const fx = JSON.parse(readFileSync(path.join(ROOT, "tools/harness/fixtures/profile-legacy.json"), "utf8"));
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript((fx) => {
    if (sessionStorage.getItem("profile-seeded")) return;
    sessionStorage.setItem("profile-seeded", "1");
    localStorage.clear();
    for (const [k, v] of Object.entries(fx.legacyStorage)) localStorage.setItem(k, JSON.stringify(v));
    // верстак: верх мотора снят (резонатор, свеча, головка, цилиндр лежат на верстаке)
    localStorage.setItem("twostroke.engine-assembly.v1", JSON.stringify({ installed: { pipe: false, plug: false, head: false, cylinder: false } }));
  }, fx);
  const expect = (label, ok) => { if (!ok) errors.push("склад: " + label); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const wear = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readWear());
  const profile = () => page.evaluate(() => JSON.parse(localStorage.getItem("twostroke.profile")));
  const strip = (w) => ({ ...w, log: w.log.map(({ text, h }) => ({ text, h })) });
  await page.goto("http://localhost:5181/index.html?engine=2t#/workbench");
  await page.waitForTimeout(1500);
  const w0 = await wear();
  const fw = fx.legacyStorage["twostroke.engine-wear.v1"];
  expect("износ из старого сохранения → ядро", w0.hours === fw.hours && same(w0.parts.cylinder, fw.parts.cylinder) && w0.holed === fw.holed && w0.rodWear === fw.rodWear);
  const p0 = await profile();
  expect("профиль версии 1 создан", p0 && p0.saveVersion === 1 && p0.inventory.length === 15);
  expect("обучение и конфиги перенесены", same(p0.questState.tutorial, fx.legacyStorage["twostroke.tutorial.v1"]) && p0.configs.length === 1);
  const oldCyl = p0.engines[0].slots.cylinder;
  // на верстаке разборка включена сразу
  expect("панель разборки на верстаке", await page.isVisible(".assembly-bar"));
  const cylSel = '.asm-row[data-id="cylinder"] select';
  expect("у снятого цилиндра виден склад", await page.isVisible(cylSel));
  expect("у стоящего поршня склада нет", !(await page.isVisible('.asm-row[data-id="piston"] select')));
  const groups = await page.$$eval(`${cylSel} optgroup`, (els) => els.map((e) => e.label));
  expect(`группы списка: ${groups.join(" / ")}`, groups.length === 2 && groups[1].includes("временно, до магазина"));
  const curLabel = await page.$eval(`${cylSel} option[value="cur"]`, (o) => o.textContent);
  expect(`в списке состояние детали: ${curLabel}`, curLabel.includes(oldCyl) && curLabel.includes("износ"));
  await page.selectOption(cylSel, "new:cyl-nikasil");
  await page.waitForTimeout(300);
  const w1 = await wear();
  expect("новый цилиндр — без износа", same(w1.parts.cylinder, { wear: 0, damage: 0, scuff: 0, broken: false, lock: false, cause: "" }));
  const stockLabels = await page.$$eval(`${cylSel} optgroup:nth-of-type(2) option`, (os) => os.map((o) => o.value));
  expect(`старый цилиндр на складе (${stockLabels.join(",")})`, stockLabels.includes(`uid:${oldCyl}`));
  await page.selectOption(cylSel, `uid:${oldCyl}`);
  await page.waitForTimeout(300);
  const w2 = await wear();
  expect("старый цилиндр вернулся со своим износом", same(w2.parts, w0.parts) && w2.holed === w0.holed);
  // стоящую деталь не заменить, даже если список подменить
  await page.evaluate(() => { const s = document.querySelector('.asm-row[data-id="piston"] select'); s.innerHTML = '<option value="new:piston-cast">x</option>'; s.value = "new:piston-cast"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(200);
  const p1 = await profile();
  expect("стоящий поршень не заменён", p1.engines[0].slots.piston === p0.engines[0].slots.piston && (await wear()).parts.ring.broken === true);
  expect("в профиле: цилиндр на месте, новый на складе", p1.engines[0].slots.cylinder === oldCyl && p1.inventory.length === 16);
  expect("старые ключи износа и сборки не пишутся", same(JSON.parse(await page.evaluate(() => localStorage.getItem("twostroke.engine-wear.v1"))), fw));
  await page.reload();
  await page.waitForTimeout(1500);
  const w3 = await wear();
  expect("после перезагрузки — тот же износ", same(strip(w3).parts, strip(w2).parts) && w3.holed === w2.holed && w3.hours >= w2.hours);
  expect("после перезагрузки — тот же склад", (await profile()).inventory.length === 16);
  console.log(`склад и профиль (Э1.6–Э1.7): старое сохранение → профиль → ядро, цилиндр туда-обратно через склад, стоящую не заменить, перезагрузка — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.9: разборка — только на верстаке, мотор один на все экраны. Снял на верстаке трубу, свечу и ГБЦ →
// на стенде они сняты (верстак не рисуется), кик крутит вал, а компрессии нет; собрал → компрессия есть.
// Ушёл с верстака посреди «Разобрать всё» → операция и очередь заморожены, мотор и сохранение — «до
// операции», на стенде ничего не двигается; вернулся → доигрывается с того же места.
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("asm-seeded")) return;
    sessionStorage.setItem("asm-seeded", "1");
    localStorage.clear();
    localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} }));
  });
  const expect = (label, ok) => { if (!ok) errors.push("разборка: " + label); };
  const step = async (label, fn) => {
    try { await fn(); } catch (e) { errors.push(`разборка, ${label}: ${e.message.split("\n")[0]}`); }
  };
  const asm = () => page.evaluate(() => window.TwostrokeDebug.assembly());
  const nav = (id) => page.click(`#screenNav [data-go="${id}"]`, { timeout: 3000 }).then(() => page.waitForTimeout(300));
  const rpm = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readOutputs().rpm);
  const idle = async () => { for (let i = 0; i < 60 && ((await asm()).op || (await asm()).queue.length); i++) await page.waitForTimeout(250); };
  const hold = async (k, ms) => { await page.keyboard.down(k); await page.waitForTimeout(ms); await page.keyboard.up(k); };
  // Кик на стенде: наибольшее давление в цилиндре и угол, на который провернулся вал.
  const kickProbe = async () => {
    const probe = page.evaluate(async () => {
      const core = window.TwostrokeDebug.engineCore;
      const a0 = core.readOutputs().totalAngleRad;
      let pMax = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 2600) {
        pMax = Math.max(pMax, core.readOutputs().pCylPa);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { pMax, turned: core.readOutputs().totalAngleRad - a0 };
    });
    for (let i = 0; i < 4; i++) { await hold("k", 80); await page.waitForTimeout(450); }
    return probe;
  };
  const stopEngine = async () => { for (let i = 0; i < 20 && (await rpm()) > 30; i++) await hold("i", 300); await page.waitForTimeout(500); };
  await page.goto("http://localhost:5181/index.html?engine=2t#/workbench");
  await page.waitForTimeout(1500);
  await step("снять на верстаке", async () => {
    for (const id of ["pipe", "plug", "head"]) {
      await page.click(`.asm-row[data-id="${id}"] .asm-act`, { timeout: 3000 });
      await idle();
    }
    const a = await asm();
    expect("на верстаке не сняты труба, свеча, ГБЦ", !a.installed.pipe && !a.installed.plug && !a.installed.head);
    const f0 = a.benchFrames; await page.waitForTimeout(300);
    expect("на верстаке не рисуется стол со снятыми деталями", (await asm()).benchFrames > f0);
  });
  let open;
  await step("на стенде — снято", async () => {
    await nav("dyno");
    const a = await asm();
    expect("на стенде ГБЦ стоит", !a.installed.head && !a.present.head && !a.installed.plug && !a.installed.pipe);
    expect("сохранено не то, что на моторе", a.saved && a.saved.head === false && a.saved.plug === false && a.saved.pipe === false);
    await page.waitForTimeout(300);
    expect("на стенде рисуется верстак", (await asm()).benchFrames === a.benchFrames);
    expect("на стенде видна панель разборки", !(await page.isVisible(".assembly-bar")) && !(await page.isVisible("#assemblyToggle")));
    open = await kickProbe();
    expect(`без ГБЦ кик не провернул вал (${open.turned.toFixed(1)} рад)`, open.turned > 3);
    expect(`без ГБЦ в цилиндре компрессия (${(open.pMax / 1e5).toFixed(2)} бар)`, open.pMax < 1.5e5);
    await stopEngine();
  });
  await step("обратно на верстак — собрать", async () => {
    await nav("workbench");
    const a = await asm();
    expect("на верстаке ГБЦ стоит", !a.installed.head);
    await page.click('.assembly-bar [data-asm="install"]', { timeout: 3000 });
    await idle();
    const b = await asm();
    expect("«Собрать всё» не собрало", Object.values(b.installed).every(Boolean));
  });
  await step("собранный — компрессия", async () => {
    await nav("dyno");
    const closed = await kickProbe();
    expect(`с ГБЦ нет компрессии (${(closed.pMax / 1e5).toFixed(2)} бар)`, closed.pMax > 4e5);
    console.log(`разборка: кик на стенде — без ГБЦ ${(open.pMax / 1e5).toFixed(2)} бар, вал ${open.turned.toFixed(1)} рад; собранный — ${(closed.pMax / 1e5).toFixed(2)} бар`);
    await stopEngine();
  });
  await step("заморозка «Разобрать всё»", async () => {
    await nav("workbench");
    await page.click('.assembly-bar [data-asm="remove"]', { timeout: 3000 });
    await page.waitForTimeout(40);
    const a = await asm();
    expect(`«Разобрать всё» не идёт (${JSON.stringify(a.op)})`, a.op && a.op.id === "pipe" && a.op.u > 0 && a.op.u < 1 && a.queue.length > 0);
    await nav("dyno");
    const b = await asm();
    expect("на стенде операция не заморожена", !b.op && b.queue.length === 0 && b.frozen && b.frozen.op && b.frozen.op.id === "pipe" && b.frozen.queue.length === a.queue.length);
    expect("на стенде труба не «до операции»", b.installed.pipe && b.present.pipe);
    expect("сохранено не «до операции»", b.saved && b.saved.pipe !== false);
    await page.waitForTimeout(1500);
    const c = await asm();
    expect("на стенде разборка продолжилась", JSON.stringify(c.installed) === JSON.stringify(b.installed) && JSON.stringify(c.frozen) === JSON.stringify(b.frozen));
    // Сразу после перехода, без ожидания: быстрая операция «Разобрать всё» длится доли секунды.
    await page.click('#screenNav [data-go="workbench"]', { timeout: 3000 });
    const d = await asm();
    expect(`на верстаке операция не продолжилась с того же места (${b.frozen.op.u.toFixed(2)} → ${d.op && d.op.u.toFixed(2)})`, d.op && d.op.id === "pipe" && d.op.u >= b.frozen.op.u - 1e-9 && d.op.u < b.frozen.op.u + 0.3 && !d.frozen);
    expect("очередь не вернулась", d.queue.length === b.frozen.queue.length);
    console.log(`разборка: «Разобрать всё» заморожено на «${b.frozen.op.id}» u=${b.frozen.op.u.toFixed(2)}, в очереди ${b.frozen.queue.length}; на стенде 1.5 с — без изменений; на верстаке продолжено с u=${d.op ? d.op.u.toFixed(2) : "—"}`);
    await page.waitForTimeout(2500);
    const e = await asm();
    expect("очередь не доигрывается", !e.installed.pipe && !e.installed.plug);
    await idle();
    const f = await asm();
    expect("«Разобрать всё» не дошло до конца", Object.values(f.installed).every((v) => !v));
  });
  console.log(`разборка (Э1.9): снял на верстаке → снято на стенде, без верстака на стенде, кик без ГБЦ / с ГБЦ, заморозка «Разобрать всё» и продолжение — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.9: руль телефона (ui/input/mobile-controls.ts, TS) — ввод через rider-input.ts доходит до ядра:
// палец на грипсе открывает газ, отпустил — закрывается; кнопки передачи, кика и краника.
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("mobile-seeded")) return;
    sessionStorage.setItem("mobile-seeded", "1");
    localStorage.clear();
    localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} }));
  });
  const expect = (label, ok) => { if (!ok) errors.push("телефон: " + label); };
  const step = async (label, fn) => {
    try { await fn(); } catch (e) { errors.push(`телефон, ${label}: ${e.message.split("\n")[0]}`); }
  };
  const out = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readOutputs());
  // Палец на руле: pointer-события по слою руля (координаты — от правого нижнего угла).
  const finger = (type, id, dx, dy) => page.evaluate(([type, id, dx, dy]) => {
    const c = document.getElementById("handlebarCanvas");
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: r.right - dx, clientY: r.bottom - dy }));
  }, [type, id, dx, dy]);
  const press = (id) => page.evaluate((id) => {
    const el = document.getElementById(id);
    el.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 9, pointerType: "touch", bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { pointerId: 9, pointerType: "touch", bubbles: true, cancelable: true }));
  }, id);
  await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
  await page.waitForTimeout(1500);
  expect("руль не виден", await page.isVisible("#handlebarCanvas") && await page.isVisible("#mcKick"));
  await step("газ пальцем", async () => {
    const t0 = (await out()).throttle;
    await finger("pointerdown", 7, 12, 8);
    await page.waitForTimeout(700);
    const t1 = (await out()).throttle;
    await finger("pointerup", 7, 12, 8);
    await page.waitForTimeout(900);
    const t2 = (await out()).throttle;
    expect(`газ пальцем: ${t0.toFixed(2)} → ${t1.toFixed(2)} → отпустил ${t2.toFixed(2)}`, t1 > 0.5 && t2 < 0.1);
    console.log(`телефон: газ пальцем ${t0.toFixed(2)} → ${t1.toFixed(2)}, отпустил — ${t2.toFixed(2)}`);
  });
  await step("передача", async () => {
    if (!(await page.isVisible("#mcGearUp"))) { console.log("телефон: кнопок передач нет (упрощённая модель без КПП)"); return; }
    const g0 = (await out()).gear;
    await press("mcGearUp");
    await page.waitForTimeout(800);
    const g1 = (await out()).gear;
    await press("mcGearDown");
    await page.waitForTimeout(800);
    const g2 = (await out()).gear;
    expect(`передача кнопками: ${g0} → ${g1} → ${g2}`, g1 === g0 + 1 && g2 === g0);
  });
  await step("кик", async () => {
    const a0 = (await out()).totalAngleRad;
    for (let i = 0; i < 3; i++) { await press("mcKick"); await page.waitForTimeout(400); }
    const a1 = (await out()).totalAngleRad;
    expect(`кик не провернул вал (${(a1 - a0).toFixed(1)} рад)`, a1 - a0 > 3);
  });
  await step("краник", async () => {
    const s0 = await page.textContent("#mcFuelState");
    await press("mcFuel");
    await page.waitForTimeout(400);
    const s1 = await page.textContent("#mcFuelState");
    await press("mcFuel");
    await page.waitForTimeout(400);
    expect(`краник: ${s0} → ${s1} → ${await page.textContent("#mcFuelState")}`, s0 === "откр." && s1 === "закр." && (await page.textContent("#mcFuelState")) === "откр.");
  });
  console.log(`телефон (Э1.9, mobile-controls.ts): газ пальцем, передачи, кик, краник → ядро — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.9: экран «Гараж» — бывшая вкладка «Конфиги». Сохранить → запись в profile.configs; «Применить» → настройки
// ядра; ссылка #cfg=… открывает гараж и добавляет конфиг; у 4Т — пометка вместо конфигов.
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("garage-seeded")) return;
    sessionStorage.setItem("garage-seeded", "1");
    localStorage.clear();
    localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} }));
  });
  const expect = (label, ok) => { if (!ok) errors.push("гараж: " + label); };
  const step = async (label, fn) => {
    try { await fn(); } catch (e) { errors.push(`гараж, ${label}: ${e.message.split("\n")[0]}`); }
  };
  const settings = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readSettings());
  const configs = () => page.evaluate(() => JSON.parse(localStorage.getItem("twostroke.profile")).configs);
  const simClock = () => page.evaluate(() => window.TwostrokeModules.store.timing.simClockSec);
  const screen = () => page.evaluate(() => document.body.dataset.screen);
  const nav = (id) => page.click(`#screenNav [data-go="${id}"]`, { timeout: 3000 }).then(() => page.waitForTimeout(400));
  const setJet = (v) => page.evaluate((v) => { const el = document.getElementById("mainJet"); el.value = String(v); el.dispatchEvent(new Event("input", { bubbles: true })); }, v);
  await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
  await page.waitForTimeout(1500);
  await step("стенд", async () => {
    expect("на стенде осталась вкладка «Конфиги»", (await page.$$('.tab-btn[data-tab="configs"]')).length === 0);
    await setJet(200);
    expect("жиклёр 200 не дошёл до ядра", (await settings()).tune.carb.mainJet === 200);
  });
  const n0 = (await configs()).length;
  await step("сохранить", async () => {
    await nav("garage");
    expect("экран не «Гараж»", (await screen()) === "garage");
    expect("конфигов в гараже не видно", await page.isVisible("#garageScreen #configsGroup"));
    expect("в гараже видна панель стенда", !(await page.isVisible("#settingsPanel")));
    const t0 = await simClock(); await page.waitForTimeout(400);
    expect("в гараже идёт физика", (await simClock()) === t0);
    await page.fill("#configName", "Жиклёр 200");
    await page.click("#configSaveBtn");
    await page.waitForTimeout(300);
    const list = await configs();
    expect(`конфиг не записан в профиль (${n0} → ${list.length})`, list.length === n0 + 1 && list.some((c) => c.name === "Жиклёр 200"));
    expect("конфига нет в списке", await page.isVisible('.config-card:has(b:text-is("Жиклёр 200"))'));
  });
  await step("применить", async () => {
    await nav("dyno");
    await setJet(150);
    expect("жиклёр 150 не дошёл до ядра", (await settings()).tune.carb.mainJet === 150);
    await nav("garage");
    await page.click('.config-card:has(b:text-is("Жиклёр 200")) button:text-is("Применить")', { timeout: 3000 });
    await page.waitForTimeout(400);
    expect("«Применить» не вернуло жиклёр 200 в ядро", (await settings()).tune.carb.mainJet === 200);
    await nav("dyno");
    expect("поле жиклёра на стенде не обновилось", (await page.inputValue("#mainJet")) === "200");
  });
  await step("ссылка", async () => {
    const code = await page.evaluate(async () => {
      const m = window.TwostrokeModules.configs;
      return m.encodeConfigCode(m.captureConfig("По ссылке", ["carb"]));
    });
    const n1 = (await configs()).length;
    await page.goto(`http://localhost:5181/index.html?engine=2t&link=1#cfg=${code}`);
    await page.waitForTimeout(1500);
    expect(`ссылка с конфигом открыла не гараж, а ${await screen()}`, (await screen()) === "garage");
    expect("конфиг по ссылке не добавлен", (await configs()).length === n1 + 1);
    expect("нет сообщения про ссылку", (await page.textContent("#configStatus")).includes("По ссылке"));
  });
  await step("4Т", async () => {
    await page.goto("http://localhost:5181/index.html?engine=4t#/garage");
    await page.waitForTimeout(1500);
    expect("у 4Т нет пометки «только у 2Т»", await page.isVisible('#garageScreen .work-notice[data-engine="4t"]'));
    expect("у 4Т видны конфиги 2Т", !(await page.isVisible("#configsGroup")));
  });
  console.log(`гараж (Э1.9): сохранить → профиль, «Применить» → ядро, пауза физики, ссылка #cfg= → гараж, 4Т — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.9: экран «Мастерская» — бывшая вкладка «Ремонт». Старое сохранение со сломанным кольцом (fixtures):
// «!» на кнопке «Мастерская», на экране физика на паузе, «Заменить» чинит деталь в ядре и меняет экземпляр
// в профиле; мотор, оставленный на стенде работающим, мастерская не глушит — кнопки неактивны, есть «На стенд».
// У 4Т — свой блок ремонта (fs-mode.js) на том же экране.
{
  const fx = JSON.parse(readFileSync(path.join(ROOT, "tools/harness/fixtures/profile-legacy.json"), "utf8"));
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript((fx) => {
    if (sessionStorage.getItem("profile-seeded")) return;
    sessionStorage.setItem("profile-seeded", "1");
    localStorage.clear();
    for (const [k, v] of Object.entries(fx.legacyStorage)) localStorage.setItem(k, JSON.stringify(v));
    localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} }));
  }, fx);
  const expect = (label, ok) => { if (!ok) errors.push("мастерская: " + label); };
  const step = async (label, fn) => {
    try { await fn(); } catch (e) { errors.push(`мастерская, ${label}: ${e.message.split("\n")[0]}`); }
  };
  const wear = () => page.evaluate(() => window.TwostrokeDebug.engineCore.readWear());
  const profile = () => page.evaluate(() => JSON.parse(localStorage.getItem("twostroke.profile")));
  const simClock = () => page.evaluate(() => window.TwostrokeModules.store.timing.simClockSec);
  const rpm = () => page.evaluate(() => window.TwostrokeModules.gasModel.omega * 60 / 2 / Math.PI);
  const nav = (id) => page.click(`#screenNav [data-go="${id}"]`, { timeout: 3000 }).then(() => page.waitForTimeout(400));
  const ringCard = '.repair-card:has(.repair-name:text-is("Поршневое кольцо"))';
  await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
  await page.waitForTimeout(1500);
  await step("стенд", async () => {
    expect("на стенде осталась вкладка «Ремонт»", (await page.$$('.tab-btn[data-tab="repair"]')).length === 0);
    expect("«!» на кнопке «Мастерская» не горит при сломанном кольце", await page.isVisible('#screenNav [data-go="workshop"] #repairTabAlert'));
  });
  await step("переход", async () => {
    await nav("workshop");
    expect("экран не «Мастерская»", (await page.evaluate(() => document.body.dataset.screen)) === "workshop");
    expect("экран мастерской не виден", await page.isVisible("#workshopScreen #repairList"));
    expect("в мастерской видна заглушка", !(await page.isVisible("#stubScreen")));
    expect("в мастерской видна панель стенда", !(await page.isVisible("#settingsPanel")));
    expect("в мастерской не видна полоска экранов", await page.isVisible("#screenNav"));
    const t0 = await simClock(); await page.waitForTimeout(400);
    expect("в мастерской идёт физика", (await simClock()) === t0);
    expect("заглушённому мотору показано «Мотор работает»", !(await page.isVisible("#workshopEngineNotice")));
  });
  const p0 = await profile();
  await step("замена кольца", async () => {
    expect("сломанное кольцо не показано", (await page.textContent(`${ringCard} .repair-pct`)) === "сломано");
    await page.click(`${ringCard} .repair-btn`, { timeout: 3000 });
    await page.waitForTimeout(400);
    const w = await wear();
    expect("кольцо в ядре не починено", w.parts.ring.broken === false && w.parts.ring.wear === 0);
    expect(`на карточке кольца: ${await page.textContent(`${ringCard} .repair-pct`)}`, (await page.textContent(`${ringCard} .repair-pct`)) === "100%");
    // Профиль: ремонт — у экземпляра детали, которой принадлежит узел (запись в истории, узел как новый).
    const fixed = (p) => p.inventory.filter((i) => i.history.some((h) => h.includes("узел «ring»")) && i.wear.ring && i.wear.ring.broken === false);
    expect("в профиле ремонт кольца не записан в экземпляр детали", fixed(p0).length === 0 && fixed(await profile()).length === 1);
  });
  await step("капремонт", async () => {
    await page.click("#repairAllBtn", { timeout: 3000 });
    await page.waitForTimeout(300);
    const w = await wear();
    expect("после капремонта есть сломанные или изношенные", Object.values(w.parts).every((s) => !s.broken && s.wear === 0));
  });
  // Работающий мотор — на чистом профиле (у старого сохранения из fixtures прогоревший поршень, мотор не заводится).
  await step("работающий мотор", async () => {
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} })); });
    // другой адрес, а не тот же с другим #: иначе страница не перезагрузится
    await page.goto("http://localhost:5181/index.html?engine=2t&clean=1#/dyno");
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.getElementById("thermalWarmBtn")?.click());
    for (let i = 0; i < 4; i++) { await page.keyboard.down("k"); await page.waitForTimeout(80); await page.keyboard.up("k"); await page.waitForTimeout(500); }
    await page.waitForTimeout(800);
    const r = await rpm();
    expect(`мотор не завёлся (${Math.round(r)} об/мин)`, r > 500);
    await nav("workshop");
    expect("мастерская заглушила мотор", (await rpm()) > 500);
    expect("нет «Мотор работает — на стенд»", await page.isVisible("#workshopEngineNotice"));
    expect("на работающем моторе кнопка «Заменить» активна", await page.isDisabled(`${ringCard} .repair-btn`) || (await page.textContent(`${ringCard} .repair-pct`)) === "100%");
    expect("на работающем моторе «Капремонт» активен", await page.isDisabled("#repairAllBtn"));
    await page.click("#workshopEngineNotice [data-go=\"dyno\"]", { timeout: 3000 });
    await page.waitForTimeout(400);
    expect("«На стенд» не ведёт на стенд", (await page.evaluate(() => document.body.dataset.screen)) === "dyno");
  });
  // 4Т: тот же экран, блок ремонта 4Т.
  await step("4Т", async () => {
    await page.goto("http://localhost:5181/index.html?engine=4t#/workshop");
    await page.waitForTimeout(1500);
    expect("у 4Т нет блока ремонта", await page.isVisible("#workshopScreen #fsPartsList") && (await page.$$("#fsPartsList > *")).length > 0);
    expect("у 4Т видно ремонт 2Т", !(await page.isVisible("#repairList")));
  });
  console.log(`мастерская (Э1.9): «!» на кнопке, пауза физики, замена сломанного кольца → ядро и профиль, работающий мотор — «На стенд», 4Т — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.3 (найдено в Э1.5): ядро сцены готово до первого тика — перезагрузки сразу на стенд, где
// первый кадр бывает короче тика (раньше readOutputs падал на газовой модели до первого тика).
{
  const RELOADS = Number(process.env.SMOKE_RELOADS || 20);
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 300)); });
  await page.addInitScript(() => localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} })));
  for (let i = 0; i < RELOADS; i += 1) {
    await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
    await page.waitForTimeout(600);
  }
  console.log(`перезагрузки #/dyno: ${RELOADS} раз подряд — ошибок ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
// Э1.12: сбой физики не проходит молча — ни на сервере разработки, ни в собранной версии (SMOKE_PREVIEW),
// ни у 2Т, ни у 4Т. Настоящим путём: исключение в шаге физики (кадр orchestrator.js → recoverSimulation),
// затем NaN без исключения. Ждём: консоль (у исключения — со стеком) и баннер.
for (const kind of ["2t", "4t"]) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  const seen = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")));
  page.on("console", (m) => { if (m.type() === "error") seen.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem("twostroke.tutorial.v1", JSON.stringify({ seen: true, finished: true, chapters: {} })));
  await page.goto(`http://localhost:5181/index.html?engine=${kind}#/dyno`);
  await page.waitForTimeout(1500);
  seen.length = 0;
  const banner = () => page.evaluate(() => document.getElementById("faultBanner")?.textContent || "");
  // 1) исключение в шаге: подменённый шаг бросает один раз
  await page.evaluate(() => {
    const R = window.TwostrokeRegistry;
    const real = R.runSimulationStep;
    R.runSimulationStep = () => { R.runSimulationStep = real; throw new Error("искусственный сбой"); };
  });
  await page.waitForTimeout(400);
  const exLog = seen.some((t) => t.includes("сбой физики №") && t.includes("искусственный сбой") && t.includes("at "));
  const exBanner = (await banner()).includes("искусственный сбой");
  // 2) NaN без исключения (через 2.5 с — новая серия: в собранной версии в консоль пишется первый сбой серии)
  await page.waitForTimeout(2500);
  seen.length = 0;
  await page.evaluate((kind) => {
    if (kind === "4t") window.FourStrokeState.omega = NaN;
    else window.TwostrokeModules.thermal.engineThermal.T.head = NaN; // ω газовой модели каждый кадр берётся из оборотов
  }, kind);
  await page.waitForTimeout(400);
  // NaN ловит проверка кадра («NaN в физике») — или раньше исключение в коде, который его прочёл; оба — громко.
  const nanLog = seen.some((t) => t.includes("сбой физики №"));
  const nanBanner = (await banner()).includes("сбой физики №");
  seen.length = 0;
  // после сброса мотор снова считается
  await page.waitForTimeout(600); // несколько кадров после сброса: и физика, и картинка — без новых ошибок
  const afterReset = [...seen];
  const finite = afterReset.length === 0 && await page.evaluate((kind) => kind === "4t"
    ? Number.isFinite(window.FourStrokeState.omega) && Number.isFinite(window.FourStrokeState.th)
    : Number.isFinite(window.TwostrokeModules.gasModel.omega) && Number.isFinite(window.TwostrokeModules.thermal.engineThermal.T.head), kind);
  for (const t of afterReset) errors.push("после сброса: " + t.slice(0, 300));
  const mode = process.env.SMOKE_PREVIEW ? "собранная версия" : "сервер разработки";
  console.log(`сбой физики ${kind}, ${mode}: исключение — консоль со стеком ${exLog ? "да" : "НЕТ"}, баннер ${exBanner ? "да" : "НЕТ"}; NaN — консоль ${nanLog ? "да" : "НЕТ"}, баннер ${nanBanner ? "да" : "НЕТ"}; после сброса числа конечные и ошибок нет — ${finite ? "да" : "НЕТ"}`);
  if (!exLog || !exBanner || !nanLog || !nanBanner || !finite) errors.push(`сбой физики ${kind} прошёл молча или не сбросился`);
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
await browser.close();
await (server.close ? server.close() : server.httpServer.close());
process.exit(failed ? 1 : 0);
