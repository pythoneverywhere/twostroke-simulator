import { REG } from "../../engine-core/registry.ts";
import { canvas, engineAudio, isMobileDevice } from "../../app/core.js";
import { initEngineAudio } from "../../app/audio/engine-sound.js";
import { applyDeviceLayout } from "../viewport/scene-fit.ts";
import { carbState } from "../../engine-core/two-stroke/carburetor.ts";
import { HB, drawHandlebar } from "../../app/render/transmission-render.js";
import { performQuickKick } from "./engine-input.ts";
import { pointerHolds, pushRiderAction, riderControls } from "./rider-input.ts";
import { throttleHandle } from "../../engine-core/two-stroke/engine-state.ts";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { drivetrain, getGearLabel } from "../../engine-core/two-stroke/drivetrain.js";

// Подмена 4Т (реестр REG, до Э8): js/fourstroke/fs-mode.js заменяет эти функции своими.
REG.updateMobileButtons = updateMobileButtons;

/**
 * Телефон/планшет: руль — отдельный слой внизу экрана во всю ширину (не двигается вместе со
 * сценой при листании и зуме), над ним — кнопки «Кик», передачи и краник.
 *
 * Мультитач: каждый палец держит своё — газ правым большим пальцем, сцепление/кик левым.
 *   правая часть руля: грипса — газ: чем ниже палец, тем сильнее открыт (как прокрутка грипсы
 *     на себя), можно вести палец и газовать плавно; рычаг над ней — передний тормоз (полная модель);
 *   левая часть: рычаг сцепления (полная модель) — палец у грипсы выжимает полностью,
 *     ведя палец вверх (к концу рычага), сцепление плавно отпускается;
 *   красная кнопка — глушение (держать), жёлтая (если включён электростартер) — стартер (держать).
 */
/*
 * Ввод — только в rider-input.ts (riderControls, pointerHolds, pushRiderAction), как у клавиатуры и
 * мыши (engine-input.ts); состояние физики (throttleHandle, drivetrain, carbState) здесь только
 * читается — для рисования шкалы газа и подписей кнопок.
 */
type MobileRole = "throttle" | "clutch" | "brake" | "kill" | "start";
interface BarPoint {
  x: number;
  y: number;
}

const mobileControlsEl = document.getElementById("mobileControls");
const handlebarCanvas = document.getElementById("handlebarCanvas") as HTMLCanvasElement | null;
const handlebarCtx = handlebarCanvas ? handlebarCanvas.getContext("2d") : null;

// Вертикальный диапазон раскладки руля (единицы HB), который помещается на слой.
const MC_Y0 = 8;
const MC_Y1 = 98;

const mobileBar = {
  u: 1,          // CSS-пикселей на единицу раскладки
  dr: 0,         // растяжение руля вширь, единицы раскладки
  cssW: 0,
  cssH: 0,
  dpr: 1,
  pointers: new Map<number, MobileRole>(), // pointerId → что держит палец
  throttleByPointer: new Map<number, number>(), // pointerId → доля открытия газа
  lastGear: "",
  lastFuel: null as boolean | null
};

function getMobileControlsHeight(): number {
  if (!isMobileDevice || !mobileControlsEl || mobileControlsEl.hidden) return 0;
  return mobileControlsEl.getBoundingClientRect().height || 0;
}

/** Размер слоя руля: во всю ширину; высота ограничена, чтобы в альбомной ориентации руль не съел экран. */
function layoutMobileControls(): void {
  if (!mobileControlsEl || !handlebarCanvas) return;
  mobileControlsEl.hidden = !isMobileDevice;
  if (!isMobileDevice) return;
  const W = Math.max(200, window.innerWidth);
  const H = window.innerHeight;
  const maxH = Math.max(92, Math.min(170, H * 0.2));
  const u = Math.min(W / HB.W, maxH / (MC_Y1 - MC_Y0));
  mobileBar.u = u;
  mobileBar.dr = Math.max(0, W / u - HB.W);
  mobileBar.cssW = W;
  mobileBar.cssH = Math.round((MC_Y1 - MC_Y0) * u);
  mobileBar.dpr = Math.min(3, window.devicePixelRatio || 1);
  handlebarCanvas.style.width = `${W}px`;
  handlebarCanvas.style.height = `${mobileBar.cssH}px`;
  handlebarCanvas.width = Math.round(W * mobileBar.dpr);
  handlebarCanvas.height = Math.round(mobileBar.cssH * mobileBar.dpr);
  document.body.classList.toggle("mc-landscape", W > H);
  document.documentElement.style.setProperty("--mc-h", `${Math.round(getMobileControlsHeight())}px`);
}

function toMobileBarLocal(canvasEl: HTMLCanvasElement, event: PointerEvent): BarPoint {
  const rect = canvasEl.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / mobileBar.u,
    y: (event.clientY - rect.top) / mobileBar.u + MC_Y0
  };
}

/** Зоны касания на телефоне крупнее нарисованных деталей — под палец. */
function getMobileBarHit(p: BarPoint): MobileRole | null {
  const full = REG.isFullDrivetrainActive();
  const kb = HB.killBtn;
  if (p.x > 98 && Math.hypot(p.x - kb.x, p.y - kb.y) <= kb.r + 11) return "kill";
  const sb = HB.startBtn;
  if (REG.isElectricStarterEnabled() && p.y > HB.gripY - 4 && Math.hypot(p.x - (sb.x + mobileBar.dr), p.y - sb.y) <= sb.r + 11) return "start";
  if (p.x >= 186 + mobileBar.dr) {
    return full && p.y < HB.gripY - HB.gripH * 0.5 - 2 ? "brake" : "throttle";
  }
  if (full && p.x <= 104) return "clutch";
  return null;
}

/** Сцепление пальцем: у грипсы — выжато, у конца рычага — отпущено. */
function getMobileClutchTarget(p: BarPoint): number {
  return clamp01((p.y - 18) / (HB.gripY - 6 - 18));
}

/** Газ пальцем: верх грипсы — холостой, вниз к краю руля — полный газ. */
const MC_THROTTLE_Y0 = HB.gripY - HB.gripH * 0.5;
const MC_THROTTLE_Y1 = MC_Y1 - 10;
function getMobileThrottleTarget(p: BarPoint): number {
  return clamp01((p.y - MC_THROTTLE_Y0) / (MC_THROTTLE_Y1 - MC_THROTTLE_Y0));
}

/** Несколько пальцев на газе — берём самый глубокий. */
function updateMobileThrottleTarget(): void {
  let t: number | null = null;
  for (const [id, role] of mobileBar.pointers) {
    if (role !== "throttle") continue;
    const v = mobileBar.throttleByPointer.get(id) ?? 0;
    t = t === null ? v : Math.max(t, v);
  }
  riderControls.throttleTarget = t;
}

function syncMobileBarRoles(): void {
  const roles = new Set(mobileBar.pointers.values());
  riderControls.throttleHold = roles.has("throttle");
  for (const id of mobileBar.throttleByPointer.keys()) {
    if (mobileBar.pointers.get(id) !== "throttle") mobileBar.throttleByPointer.delete(id);
  }
  updateMobileThrottleTarget();
  riderControls.killPointer = roles.has("kill");
  riderControls.starterPointer = roles.has("start");
  riderControls.clutchPointer = roles.has("clutch");
  const brake = roles.has("brake");
  if (brake || pointerHolds.brake) {
    pointerHolds.brake = brake;
    riderControls.brakeHold = brake;
  }
}

function releaseMobileBarPointers(): void {
  mobileBar.pointers.clear();
  syncMobileBarRoles();
}

function wakeEngineAudio(): void {
  initEngineAudio();
  const ctx = engineAudio.ctx as AudioContext | null;
  if (ctx && ctx.state === "suspended") ctx.resume();
}

/**
 * Долгое удержание пальца (газ, сцепление, кнопки) телефон принимает за выделение текста или
 * вызов меню — и отвечает вибрацией и лупой. Гасим это на руле, кнопках и сцене: касания
 * обрабатываются через pointer-события, нативные жесты тут не нужны.
 */
function suppressNativeTouchGestures(el: HTMLElement | null): void {
  if (!el) return;
  el.addEventListener("touchstart", (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  el.addEventListener("selectstart", (e) => e.preventDefault());
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}
suppressNativeTouchGestures(mobileControlsEl);
suppressNativeTouchGestures(canvas as HTMLCanvasElement);

if (handlebarCanvas) {
  const hb = handlebarCanvas;
  hb.addEventListener("contextmenu", (e) => e.preventDefault());
  hb.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    wakeEngineAudio();
    const p = toMobileBarLocal(hb, event);
    const role = getMobileBarHit(p);
    if (!role) return;
    try {
      hb.setPointerCapture(event.pointerId);
    } catch {
      // синтетическое событие без активного указателя
    }
    mobileBar.pointers.set(event.pointerId, role);
    if (role === "clutch") riderControls.clutchTarget = getMobileClutchTarget(p);
    if (role === "throttle") mobileBar.throttleByPointer.set(event.pointerId, getMobileThrottleTarget(p));
    syncMobileBarRoles();
  });
  hb.addEventListener("pointermove", (event) => {
    const role = mobileBar.pointers.get(event.pointerId);
    if (!role) return;
    event.preventDefault();
    const p = toMobileBarLocal(hb, event);
    if (role === "clutch") riderControls.clutchTarget = getMobileClutchTarget(p);
    if (role === "throttle") {
      mobileBar.throttleByPointer.set(event.pointerId, getMobileThrottleTarget(p));
      updateMobileThrottleTarget();
    }
  });
  const up = (event: PointerEvent): void => {
    if (!mobileBar.pointers.delete(event.pointerId)) return;
    syncMobileBarRoles();
  };
  hb.addEventListener("pointerup", up);
  hb.addEventListener("pointercancel", up);
  hb.addEventListener("lostpointercapture", up);
}

function bindMobileButton(id: string, onPress: () => void): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    wakeEngineAudio();
    onPress();
    el.classList.add("pressed");
  });
  const off = () => el.classList.remove("pressed");
  el.addEventListener("pointerup", off);
  el.addEventListener("pointercancel", off);
  el.addEventListener("pointerleave", off);
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}

bindMobileButton("mcKick", () => {
  if (!REG.isGeometryEditorActive()) performQuickKick();
});
bindMobileButton("mcGearDown", () => pushRiderAction({ type: "shift", dir: -1 }));
bindMobileButton("mcGearUp", () => pushRiderAction({ type: "shift", dir: 1 }));
bindMobileButton("mcFuel", () => pushRiderAction({ type: "fuelTap" }));

// Скорость времени на телефоне — компактная плашка «⏱ …», касание раскрывает ползунок.
{
  const widget = document.getElementById("timeWidget");
  if (widget && isMobileDevice) {
    widget.addEventListener("click", (event) => {
      if ((event.target as Element).closest("input, .help-tip")) return;
      widget.classList.toggle("open");
    });
    document.addEventListener("pointerdown", (event) => {
      if (!widget.contains(event.target as Node)) widget.classList.remove("open");
    }, true);
  }
}

// Окошко оборотов на телефоне — касание раскрывает подробности (мощность, смесь, температура…).
{
  const hud = document.getElementById("hud");
  if (hud && isMobileDevice) {
    hud.addEventListener("click", () => hud.classList.toggle("open"));
    hud.addEventListener("contextmenu", (e) => e.preventDefault());
  }
}

window.addEventListener("blur", releaseMobileBarPointers);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseMobileBarPointers();
});

function updateMobileButtons(): void {
  const d = drivetrain;
  const gear = d.shiftTimer > 0 ? `${getGearLabel(d.targetGear)}…` : getGearLabel(d.gear);
  if (gear !== mobileBar.lastGear) {
    mobileBar.lastGear = gear;
    const el = document.getElementById("mcGear");
    if (el) el.textContent = gear;
  }
  const fuel = Boolean(carbState.tapOpen);
  if (fuel !== mobileBar.lastFuel) {
    mobileBar.lastFuel = fuel;
    const el = document.getElementById("mcFuelState");
    if (el) el.textContent = fuel ? "откр." : "закр.";
    document.getElementById("mcFuel")?.classList.toggle("off", !fuel);
  }
}

/** Кадр слоя руля (вызывается из drawThrottleHandle вместо руля на сцене). */
function drawMobileHandlebar(): void {
  if (!handlebarCanvas || !handlebarCtx || !mobileControlsEl || mobileControlsEl.hidden) return;
  const g = handlebarCtx;
  const k = mobileBar.dpr;
  const u = mobileBar.u * k;
  const dr = mobileBar.dr;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, handlebarCanvas.width, handlebarCanvas.height);
  drawHandlebar({ ctx: g, o: { x: 0, y: -MC_Y0 * u }, u, dr });

  // Подписи зон под пальцы.
  const full = REG.isFullDrivetrainActive();
  g.save();
  g.setTransform(u, 0, 0, u, 0, -MC_Y0 * u);
  g.font = "600 7.5px Inter, 'Segoe UI', Arial, sans-serif";
  g.textBaseline = "alphabetic";
  g.fillStyle = "rgba(200, 215, 235, 0.55)";
  g.textAlign = "right";
  g.fillText("ГАЗ ▾", HB.W + dr - 8, MC_Y1 - 6);
  // Шкала газа у правого края: заполнение — открытие, засечка — куда указывает палец.
  {
    const x = HB.W + dr - 1.8;
    const y0 = MC_THROTTLE_Y0;
    const y1 = MC_THROTTLE_Y1;
    g.fillStyle = "rgba(200, 215, 235, 0.18)";
    g.fillRect(x - 1.2, y0, 2.4, y1 - y0);
    g.fillStyle = "rgba(255, 210, 122, 0.85)";
    g.fillRect(x - 1.2, y0, 2.4, (y1 - y0) * clamp01(throttleHandle.position));
    const pt = throttleHandle.pointerTarget;
    if (throttleHandle.isHolding && pt !== null && Number.isFinite(pt)) {
      g.fillStyle = "#ffd27a";
      g.fillRect(x - 3, y0 + (y1 - y0) * pt - 0.6, 6, 1.2);
    }
  }
  if (full) {
    g.textAlign = "left";
    g.fillText("◂ СЦЕПЛЕНИЕ", 8, MC_Y1 - 6);
  }
  g.restore();
  REG.updateMobileButtons();
}

export { MC_THROTTLE_Y0, MC_THROTTLE_Y1, MC_Y0, MC_Y1, bindMobileButton, drawMobileHandlebar, getMobileBarHit, getMobileClutchTarget, getMobileControlsHeight, getMobileThrottleTarget, handlebarCanvas, handlebarCtx, layoutMobileControls, mobileBar, mobileControlsEl, releaseMobileBarPointers, suppressNativeTouchGestures, syncMobileBarRoles, toMobileBarLocal, updateMobileButtons, updateMobileThrottleTarget, wakeEngineAudio };
