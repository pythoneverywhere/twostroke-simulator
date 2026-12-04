import { applyDesktopViewTransform, applyMobileViewTransform, canvas as canvasEl, canvasWrap as canvasWrapEl, closeMobileMenu, desktopView, getWorldFromClient, isMobileDevice, kickStarterBaseGeom, mobileView, throttleBaseGeom } from "../../app/core.js";
import { REG } from "../../engine-core/registry.ts";
import { engineGeom, kickStarter, throttleHandle } from "../../engine-core/two-stroke/engine-state.ts";
import { getCarbLayout } from "../../engine-core/two-stroke/carburetor.ts";

const canvas = canvasEl as HTMLCanvasElement;
const canvasWrap = canvasWrapEl as HTMLElement;

REG.getSceneWorldBounds = getSceneWorldBounds;
REG.fitMobileViewToScene = fitMobileViewToScene;

function getCanvasPos(event: { clientX: number; clientY: number }) {
  return getWorldFromClient(event.clientX, event.clientY);
}

function applyDeviceLayout() {
  document.body.classList.toggle("mobile-device", isMobileDevice);
  if (isMobileDevice) {
    const portrait = window.innerHeight >= window.innerWidth;
    // Руль и кнопки — отдельный слой внизу экрана (mobile-controls.js).
    if (typeof REG.layoutMobileControls === "function") REG.layoutMobileControls();
    // Large world map on mobile; user navigates it with pan + pinch zoom.
    canvas.width = 2400;
    canvas.height = portrait ? 1850 : 1300;
    kickStarter.length = portrait ? 98 : 92;
    kickStarter.pivotX = engineGeom.crankcaseCx + engineGeom.crankcaseRx + (portrait ? 8 : 12);
    kickStarter.pivotY = engineGeom.crankcaseCy + (portrait ? 14 : 16);
    throttleHandle.radius = throttleBaseGeom.radius;
    throttleHandle.pivotX = throttleBaseGeom.pivotX;
    throttleHandle.pivotY = throttleBaseGeom.pivotY;
    const focusX = engineGeom.crankcaseCx + 40;
    const focusY = engineGeom.crankcaseCy - 110;
    mobileView.scale = portrait ? 1.15 : 0.95;
    mobileView.tx = window.innerWidth * 0.48 - focusX * mobileView.scale;
    mobileView.ty = window.innerHeight * 0.58 - focusY * mobileView.scale;
    REG.fitMobileViewToScene();
    applyMobileViewTransform();
    return;
  }
  const wrapRect = canvasWrap.getBoundingClientRect();
  // Desktop uses a larger world map than the viewport so zoom/pan navigates inside it.
  // Мир: слева — коробка и резонатор, снизу — труба под днищем.
  canvas.width = Math.max(2400, Math.floor((wrapRect.width || 980) * 1.6));
  canvas.height = Math.max(1200, Math.floor((wrapRect.height || 620) * 1.6));
  const minScaleCover = Math.max(
    wrapRect.width / Math.max(1, canvas.width),
    wrapRect.height / Math.max(1, canvas.height)
  );
  desktopView.minScale = minScaleCover;
  desktopView.scale = Math.max(desktopView.minScale, 1.12);
  // Полная модель шире: коробка и кикстартер позади коленвала.
  const fullModel = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const focusX = engineGeom.crankcaseCx + (fullModel ? -90 : 20);
  const focusY = engineGeom.crankcaseCy - (fullModel ? 60 : 120);
  desktopView.tx = wrapRect.width * 0.5 - focusX * desktopView.scale;
  desktopView.ty = wrapRect.height * 0.58 - focusY * desktopView.scale;
  fitDesktopViewToScene();
  applyDesktopViewTransform();
  kickStarter.length = kickStarterBaseGeom.length;
  kickStarter.pivotX = kickStarterBaseGeom.pivotX;
  kickStarter.pivotY = kickStarterBaseGeom.pivotY;
  throttleHandle.radius = throttleBaseGeom.radius;
  throttleHandle.pivotX = throttleBaseGeom.pivotX;
  throttleHandle.pivotY = throttleBaseGeom.pivotY;
  closeMobileMenu();
}

/**
 * Габариты сцены в координатах мира: цилиндр с головкой, картеры с коробкой, карбюратор с баком,
 * резонатор. Заднюю звезду (цепь уходит далеко назад) не учитываем.
 */
function getSceneWorldBounds() {
  const pts: { x: number; y: number }[] = [];
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const c = Math.cos(tilt);
  const sn = Math.sin(tilt);
  const addLocal = (x: number, y: number) => {
    const dx = x - cx;
    const dy = y - cy;
    pts.push({ x: cx + dx * c - dy * sn, y: cy + dx * sn + dy * c });
  };
  const gx = engineGeom.cylinderX;
  const gy = engineGeom.cylinderY;
  // Цилиндр с рёбрами и головкой (рёбра выступают по бокам, головка — над зеркалом).
  addLocal(gx - 40, gy - 50);
  addLocal(gx + engineGeom.cylinderW + 40, gy - 50);
  addLocal(gx - 40, gy + engineGeom.cylinderH);
  addLocal(gx + engineGeom.cylinderW + 40, gy + engineGeom.cylinderH);
  const rCase = engineGeom.crankcaseRx + 30;
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    addLocal(cx + Math.cos(a) * rCase, cy + Math.sin(a) * rCase);
  }
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive() && typeof REG.getCasePieces === "function") {
    const pieces = REG.getCasePieces(REG.getTransmissionLayout());
    for (const poly of pieces.gearbox) for (const p of poly) addLocal(p.x, p.y);
  }
  {
    const lay = getCarbLayout();
    // Бак с карбюратором рисуются без наклона.
    pts.push({ x: lay.tank.x0 - 10, y: lay.tank.y0 - 10 }, { x: lay.bowl.x1, y: lay.bowl.y1 + 10 });
  }
  if (typeof REG.buildExhaustPipeRoute === "function") {
    const R = REG.buildExhaustPipeRoute();
    const pad = 0.5 * 75 * (typeof REG.getExhaustPxPerMm === "function" ? REG.getExhaustPxPerMm() : 2);
    for (let i = 0; i < R.n; i += 4) {
      addLocal(R.x[i] - pad, R.y[i] - pad);
      addLocal(R.x[i] + pad, R.y[i] + pad);
    }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/**
 * Телефон: стартовый вид — двигатель целиком между кнопкой меню и рулём внизу.
 * Резонатор и коробка могут уйти за край — сцену листают пальцем и зумят щипком.
 */
function fitMobileViewToScene() {
  let b = null;
  try {
    b = REG.getSceneWorldBounds();
  } catch {
    b = null;
  }
  if (!b) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const landscape = W > H;
  // Сверху — счётчик оборотов и кнопки; в альбомной они по углам, мотор встаёт между ними.
  const topReserve = landscape ? 6 : 64;
  const bottomReserve = (typeof REG.getMobileControlsHeight === "function" ? REG.getMobileControlsHeight() : 0) + (landscape ? 2 : 8);
  const margin = landscape ? 120 : 8;
  const availW = Math.max(120, W - 2 * margin);
  const availH = Math.max(120, H - topReserve - bottomReserve);
  // Главное — сам мотор (цилиндр, картер, карбюратор); резонатор — сколько влезет.
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const full = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  const core = {
    x0: Math.max(b.x0, cx - (full ? 420 : 300)),
    x1: Math.min(b.x1, cx + 330),
    y0: b.y0,
    y1: Math.min(b.y1, cy + engineGeom.crankcaseRx + (full ? 140 : 60))
  };
  const fit = Math.min(availW / Math.max(1, core.x1 - core.x0), availH / Math.max(1, core.y1 - core.y0));
  // Холст с запасом: вся сцена плюс поля, чтобы её можно было долистать до края и из-под руля.
  const fitScale = Math.max(0.15, fit);
  canvas.width = Math.max(canvas.width, Math.ceil(b.x1 + 300), Math.ceil(0.5 * (core.x0 + core.x1) + (W * 0.5 + 40) / fitScale));
  canvas.height = Math.max(canvas.height, Math.ceil(b.y1 + 300 + bottomReserve / fitScale));
  const cover = Math.max(W / canvas.width, H / canvas.height);
  mobileView.minScale = Math.max(cover, Math.min(0.45, fit * 0.6));
  mobileView.maxScale = Math.max(1.8, fit * 3);
  mobileView.scale = Math.max(mobileView.minScale, Math.min(mobileView.maxScale, fit));
  mobileView.tx = W * 0.5 - 0.5 * (core.x0 + core.x1) * mobileView.scale;
  mobileView.ty = topReserve + availH * 0.5 - 0.5 * (core.y0 + core.y1) * mobileView.scale;
}

/** Стартовый вид: вся сцена помещается в окно (сверху — место под руль). */
function fitDesktopViewToScene() {
  if (isMobileDevice) return;
  let b = null;
  try {
    b = REG.getSceneWorldBounds();
  } catch {
    b = null;
  }
  if (!b) return;
  const wrapRect = canvasWrap.getBoundingClientRect();
  const W = wrapRect.width || 980;
  const H = wrapRect.height || 620;
  const topReserve = 96;   // руль в левом верхнем углу
  const margin = 18;
  const availW = Math.max(200, W - 2 * margin);
  const availH = Math.max(200, H - topReserve - margin);
  const bw = Math.max(1, b.x1 - b.x0);
  const bh = Math.max(1, b.y1 - b.y0);
  const fit = Math.min(availW / bw, availH / bh);
  // Сцена должна поместиться и при минимальном зуме: если мир мал — увеличиваем холст.
  if (fit < desktopView.minScale) {
    const need = W / fit;
    canvas.width = Math.max(canvas.width, Math.ceil(need * 1.05));
    canvas.height = Math.max(canvas.height, Math.ceil((H / fit) * 1.05));
    desktopView.minScale = Math.max(W / canvas.width, H / canvas.height);
  }
  desktopView.scale = Math.max(desktopView.minScale, Math.min(desktopView.maxScale, fit));
  const midX = 0.5 * (b.x0 + b.x1);
  const midY = 0.5 * (b.y0 + b.y1);
  desktopView.tx = W * 0.5 - midX * desktopView.scale;
  desktopView.ty = topReserve + availH * 0.5 - midY * desktopView.scale;
}

export { applyDeviceLayout, fitDesktopViewToScene, fitMobileViewToScene, getCanvasPos, getSceneWorldBounds };
