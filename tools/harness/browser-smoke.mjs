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
  for (const id of ["race", "shop", "garage", "workshop", "online"]) {
    await go(id);
    expect(`заглушка ${id} не видна`, await page.isVisible("#stubScreen"));
    await go("menu");
  }
  await go("workbench");
  if (kind === "2t") expect("на верстаке не включилась разборка", await page.isVisible(".assembly-bar"));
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
      const a = await page.evaluate(() => window.TwostrokeRegistry.engineCore.readOutputs());
      await page.waitForTimeout(300);
      const b = await page.evaluate(() => ({ o: window.TwostrokeRegistry.engineCore.readOutputs(), rpm: window.TwostrokeModules.gasModel.omega * 60 / 2 / Math.PI }));
      expect("EngineCore стенда не шагает", b.o.tick > a.tick);
      expect(`EngineCore: обороты ${b.o.rpm} ≠ мотора сцены ${b.rpm}`, Math.abs(b.o.rpm - b.rpm) < 1e-6 * Math.max(1, b.rpm));
    });
    // Ядро в Web Worker (ТЗ Э1.4): тот же короткий прогон в Chromium и в Node (worker_threads).
    await step("web worker", async () => {
      const inBrowser = await page.evaluate(async (src) => {
        const probe = (0, eval)(`(${src})`);
        const core = await window.TwostrokeRegistry.createWorkerEngineCore();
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
  // нажать безопасные кнопки сброса/прогрева в панели
  for (const id of ["carbResetBtn", "thermalCoolBtn", "thermalWarmBtn", "ignitionMapResetBtn", "fsCarbResetBtn", "timingResetBtn", "lashResetBtn", "fsWarmBtn"]) {
    await step("btn " + id, () => page.evaluate((i) => { const b = document.getElementById(i); if (b && b.offsetParent !== null) b.click(); }, id));
  }
  await step("close menu", () => page.evaluate(() => document.getElementById("menuCloseBtn")?.click()));
  // На стенде ракурсов нет: V не уводит из живого разреза.
  await press("v");
  if (kind === "2t") expect("на стенде V включила вид снаружи", !(await page.evaluate(() => window.TwostrokeRegistry.isExteriorView())));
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
  const settings = () => page.evaluate(() => window.TwostrokeRegistry.engineCore.readSettings());
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await page.goto("http://localhost:5181/index.html?engine=2t#/dyno");
  await page.waitForTimeout(1500);
  expect("старые сохранения → ядро", same(await settings(), want));
  expect("новый ключ записан", same(await page.evaluate(() => JSON.parse(localStorage.getItem("twostroke.engine-settings.v1"))), want));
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
  // Сервер разработки: сбой физики громкий — в консоль со стеком и баннер (собранная версия — тихо).
  if (!process.env.SMOKE_PREVIEW) {
    const seen = [];
    page.on("console", (m) => { if (m.type() === "error") seen.push(m.text()); });
    await page.evaluate(() => window.TwostrokeRegistry.recoverSimulation("проверка smoke", new Error("искусственный сбой")));
    await page.waitForTimeout(200);
    const loud = seen.some((t) => t.includes("сбой №") && t.includes("искусственный сбой") && t.includes("at "));
    const banner = await page.evaluate(() => (document.getElementById("faultBanner")?.textContent || "").includes("искусственный сбой"));
    errors.length = 0; // эта ошибка — ожидаемая
    if (!loud || !banner) errors.push(`сбой физики в dev не громкий: консоль со стеком ${loud}, баннер ${banner}`);
    console.log(`сбой физики на сервере разработки: в консоли со стеком — ${loud ? "да" : "нет"}, баннер — ${banner ? "да" : "нет"}`);
  }
  for (const e of [...new Set(errors)].slice(0, 15)) console.log("   ", e);
  if (errors.length) failed = true;
  await page.close();
}
await browser.close();
await (server.close ? server.close() : server.httpServer.close());
process.exit(failed ? 1 : 0);
