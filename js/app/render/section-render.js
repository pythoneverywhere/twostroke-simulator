import { getEngineBodyGeom, getReedCageGeometry, reedPetalShape } from "../geometry/section-geometry.js";
import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx, getKickStarterPivotPosition, isMobileDevice, staticWalls } from "../core.js";
import { getPistonY, getTransferPortLayout } from "../../engine-core/two-stroke/engine-geometry.ts";
import { engine, engineGeom, kickStarter } from "../../engine-core/two-stroke/engine-state.ts";
import { getKickHandlePosition } from "../../ui/input/kick-throttle.ts";
import { gasModel } from "../../engine-core/two-stroke/gas-model.js";
import { drawAsmPartInEngine, drawAssemblyFasteners, drawOpenCaseOverlay, isAssemblyPartInPlace, isEngineAssemblyIntact } from "../assembly/engine-assembly.js";
import { drawCrankAndRod, getCrankAngleOffsetRad } from "./crank-render.js";
import { drawElectricStarterMotor } from "./starter-render.js";
import { drawEngineBodyLayer, drawEngineBodyStack, drawPistonPart, drawSparkPlugHole, drawSparkPlugPart } from "./engine-parts-render.js";
import { drawFreeRodFx, drawFreeRodNicks, drawPistonOnFreeRod, freeRod, updateFreeRod } from "../assembly/assembly-physics.js";
import { drawHandlebar, drawYzKickStarter } from "./transmission-render.js";
import { drawMobileHandlebar } from "../../ui/input/mobile-controls.ts";
import { drawScuffAndSeizure } from "./thermal-render.js";
import { drawWearEngineOverlay, getWearReedPetalFraction } from "./wear-effects.js";
import { roundRectPath } from "./engine-body-render.js";

function drawReedValve() {
  const g = getReedCageGeometry();
  const lift = Math.max(0, Math.min(1, gasModel.reed.x)) * g.maxLiftPx;
  const seatLen = Math.hypot(g.length, g.halfH);
  // Лепесток короче седла: конец не доходит до носа, чтобы было куда открываться.
  const petalLen = seatLen * 0.9;
  const N = 18;
  for (const side of [-1, 1]) {
    // side −1 — верхняя грань, +1 — нижняя.
    const rootX = g.baseX;
    const rootY = g.midY + side * g.halfH;
    const ux = g.length / seatLen;
    const uy = (-side * g.halfH) / seatLen;
    // Наружная нормаль к грани (от оси пакета).
    let nx = -uy;
    let ny = ux;
    if (ny * side < 0) { nx = -nx; ny = -ny; }

    // Ограничитель хода: стальная пластина над лепестком, изогнута с запасом над крайним положением.
    ctx.beginPath();
    for (let i = 0; i <= N; i += 1) {
      const xi = i / N;
      const s = xi * petalLen * 0.97;
      const w = reedPetalShape(xi) * (g.maxLiftPx + 2.5) + 2.5;
      const x = rootX + ux * s + nx * w;
      const y = rootY + uy * s + ny * w;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#8fa3bf";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.stroke();

    // Седло пакета (каркас с резиновым покрытием).
    ctx.beginPath();
    ctx.moveTo(rootX, rootY);
    ctx.lineTo(g.noseX, g.midY);
    ctx.strokeStyle = "#3a4250";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.stroke();

    // Лепесток (стеклотекстолит): прижат у основания, конец поднимается на lift.
    // Сколотый/отломанный лепесток короче (wear.js).
    const petalFrac = getWearReedPetalFraction(side);
    ctx.beginPath();
    for (let i = 0; i <= N; i += 1) {
      const xi = (i / N) * petalFrac;
      const s = xi * petalLen;
      const w = reedPetalShape(xi) * lift + 2.2;
      const x = rootX + ux * s + nx * w;
      const y = rootY + uy * s + ny * w;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#e9d48f";
    ctx.lineWidth = 1.8;
    ctx.lineCap = "butt";
    ctx.stroke();

    // Винт, прижимающий лепесток и ограничитель к пакету.
    ctx.beginPath();
    ctx.arc(rootX + ux * 4 + nx * 3, rootY + uy * 4 + ny * 3, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = "#c3cfdf";
    ctx.fill();
  }
  // Нос пакета.
  ctx.beginPath();
  ctx.arc(g.noseX, g.midY, 2.6, 0, Math.PI * 2);
  ctx.fillStyle = "#3a4250";
  ctx.fill();
  // Фланец с прокладкой между карбюратором и пакетом.
  ctx.fillStyle = "#4b5566";
  ctx.fillRect(g.baseX - 1.5, g.top - 4, 3, g.bottom - g.top + 8);
}

/** Фон (градиент и сетка) статичен: рисуем его один раз в отдельный холст и потом только копируем. */
const backgroundCache = { canvas: null, w: 0, h: 0 };

function renderBackgroundCache() {
  const w = canvas.width;
  const h = canvas.height;
  const bg = backgroundCache.canvas || (backgroundCache.canvas = document.createElement("canvas"));
  bg.width = w;
  bg.height = h;
  const c = bg.getContext("2d");
  const grad = c.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, "#121b2a");
  grad.addColorStop(1, "#0b1321");
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);
  c.strokeStyle = "rgba(111, 154, 210, 0.12)";
  c.lineWidth = 1;
  for (let x = 0; x <= w; x += 40) {
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x, h);
    c.stroke();
  }
  for (let y = 0; y <= h; y += 40) {
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
  backgroundCache.w = w;
  backgroundCache.h = h;
}

function drawBackground() {
  if (!backgroundCache.canvas || backgroundCache.w !== canvas.width || backgroundCache.h !== canvas.height) {
    renderBackgroundCache();
  }
  // Фон непрозрачный — очищать холст под ним не нужно.
  ctx.drawImage(backgroundCache.canvas, 0, 0);
}

/**
 * Боковые перепускные окна (A — главные, B — вспомогательные) на задней половине зеркала,
 * видимой в разрезе. Канал за стенкой — пунктиром (скрытые линии). Пока окно открыто и газ идёт
 * в цилиндр, из окна видна стрелка струи в проекции на плоскость рисунка.
 */
function drawSideTransferPorts(skirtBottomY) {
  const layout = getTransferPortLayout();
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = boreLeft + engineGeom.cylinderW - 32;
  const ducts = gasModel.initialized ? gasModel.trDucts : [];
  const pistonY = getPistonY();
  ctx.save();
  for (let i = 0; i < layout.ports.length; i += 1) {
    const p = layout.ports[i];
    if (p.inPlane || p.halfWPx < 1) continue;
    const x0 = Math.max(boreLeft + 1, p.x - p.halfWPx);
    const x1 = Math.min(boreRight - 1, p.x + p.halfWPx);
    if (x1 - x0 < 1) continue;
    const h = p.bottom - p.top;
    // Канал за стенкой: от окна вниз к картеру.
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(170, 196, 226, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, p.top);
    ctx.lineTo(x0 - 3, skirtBottomY + 14);
    ctx.moveTo(x1, p.top);
    ctx.lineTo(x1 + 3, skirtBottomY + 14);
    ctx.stroke();
    ctx.setLineDash([]);
    // Окно — углубление в стенке: тёмное, со светлой нижней кромкой (свет сверху).
    const grad = ctx.createLinearGradient(0, p.top, 0, p.bottom);
    grad.addColorStop(0, "#262c35");
    grad.addColorStop(1, "#353d48");
    ctx.fillStyle = grad;
    ctx.beginPath();
    roundRectPath(x0, p.top, x1 - x0, h, Math.min(3, 0.25 * (x1 - x0)));
    ctx.fill();
    ctx.strokeStyle = "rgba(150, 170, 196, 0.55)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // Подпись окна мелко, у верхней кромки.
    ctx.fillStyle = "rgba(200, 214, 232, 0.55)";
    ctx.font = "8px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(p.key, 0.5 * (x0 + x1), p.top - 1);
    // Струя: только пока окно открыто поршнем и газ идёт в цилиндр.
    const d = ducts[i];
    const open = pistonY > p.top + 0.5;
    const flow = d && open ? d.mdot : 0;
    if (flow > 1e-4) {
      const k = Math.min(1, flow / 0.06);
      const theta = ((p.azDeg + 180 - p.aimDeg) * Math.PI) / 180;
      const up = (p.upDeg * Math.PI) / 180;
      const jx = Math.cos(theta) * Math.cos(up);
      const jy = -Math.sin(up);
      const n = Math.hypot(jx, jy) || 1;
      const len = 10 + 26 * k;
      const ax = 0.5 * (x0 + x1);
      const ay = Math.min(pistonY - 3, 0.5 * (p.top + Math.min(p.bottom, pistonY)));
      const bx = ax + (jx / n) * len;
      const by = ay + (jy / n) * len;
      ctx.strokeStyle = `rgba(120, 236, 170, ${0.25 + 0.55 * k})`;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      const ang = Math.atan2(by - ay, bx - ax);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - 5 * Math.cos(ang - 0.45), by - 5 * Math.sin(ang - 0.45));
      ctx.lineTo(bx - 5 * Math.cos(ang + 0.45), by - 5 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Двигатель в разрезе. Корпус — три отливки (картер, цилиндр, головка), поверх — свеча, поршень,
 * коленвал и шатун. Собранный мотор рисуется одним проходом; при разборке (engine-assembly.js)
 * каждая отливка рисуется отдельно по своему стыку, снятые детали — на верстаке.
 */
function drawEngine(angleDeg) {
  void angleDeg;
  const pistonY = getPistonY();
  const g = getEngineBodyGeom();
  const placed = (id) => isAssemblyPartInPlace(id);
  const intact = isEngineAssemblyIntact();
  // Снимаемая деталь, пока она у мотора, рисуется в своём слое (engine-assembly.js).
  const moving = (id) => drawAsmPartInEngine(id);

  if (intact) {
    drawEngineBodyStack(g);
  } else {
    // Левая половина картера — основа: в ней лежит вал. Отливка картера в разрезе — она;
    // без правой половины видно её изнутри (прокладка, подшипник, сальник).
    if (placed("caseLeft")) {
      drawEngineBodyLayer("caseHalf", g, true);
      drawOpenCaseOverlay(g);
    } else moving("caseLeft");
    for (const id of ["cylinder", "head"]) {
      if (placed(id)) drawEngineBodyLayer(id, g, true);
      else moving(id);
    }
  }
  // Свеча стоит в головке.
  if (placed("head") && placed("plug")) drawSparkPlugPart(g);
  else if (placed("head")) {
    drawSparkPlugHole(g);
    moving("plug");
  }
  // Износ цилиндра, прокладки, свечи, сальников (wear-effects.js).
  if (placed("head") && placed("cylinder")) drawWearEngineOverlay(g.sparkX, g.apexY);
  // Гайки, болты, пружины, стопор поршня — в движении; забоины от шатуна на кромке картера.
  drawAssemblyFasteners();
  if (!placed("cylinder")) drawFreeRodNicks();

  // Шатун без поршня/цилиндра болтается на шейке (assembly-physics.js).
  const aVis = engine.crankAngle + getCrankAngleOffsetRad();
  const rodFree = placed("crank") && placed("rod");
  if (rodFree) updateFreeRod(aVis);
  const guided = !rodFree || freeRod.mode === "guided";
  if (placed("piston")) {
    if (guided) drawPistonPart(pistonY);
    else drawPistonOnFreeRod(aVis);
    if (placed("cylinder")) drawScuffAndSeizure(g);
  } else moving("piston");
  // Коленвал, шатун, пальцы; при обрыве — обломки и осколки (crank-render.js).
  if (placed("crank")) drawCrankAndRod(pistonY, { rod: placed("rod"), piston: placed("piston"), rodChi: guided ? undefined : freeRod.chi });
  else moving("crank");
  drawFreeRodFx();

  // Вспышка искры — перед зеркалом и поршнем.
  if (engine.sparkFlash > 0.01 && placed("head") && placed("plug")) {
    const flash = Math.max(0, Math.min(2.0, engine.sparkFlash));
    const radius = 4 + flash * 10;
    const alpha = Math.min(0.95, 0.16 + flash * 0.5);
    const fy = g.apexY + 4;
    ctx.beginPath();
    ctx.arc(g.sparkX, fy, radius, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 190, 95, ${alpha})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(g.sparkX, fy, radius * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 242, 186, ${Math.min(0.9, alpha + 0.2)})`;
    ctx.fill();
  }
}

function drawStaticExhaust() {
  const heat = Math.max(0, Math.min(1, (engine.portWavePressure + 0.2) / 2.2));
  const r = Math.round(95 + 120 * heat);
  const g = Math.round(126 - 54 * heat);
  const b = Math.round(168 - 78 * heat);
  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.72)`;
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  for (const wall of staticWalls) {
    ctx.beginPath();
    ctx.moveTo(wall.a.x, wall.a.y);
    ctx.lineTo(wall.b.x, wall.b.y);
    ctx.stroke();
  }
}

function drawKickStarter() {
  // Электростартер включён — кикстартера нет, на его месте мотор стартера.
  if (typeof REG.isElectricStarterEnabled === "function" && REG.isElectricStarterEnabled()) {
    drawElectricStarterMotor();
    return;
  }
  if (typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive()) {
    drawYzKickStarter();
    return;
  }
  const pivot = getKickStarterPivotPosition();
  const h = getKickHandlePosition();
  const glow = kickStarter.flash;
  const leverWidth = 7;

  ctx.strokeStyle = "#9fb3ce";
  ctx.lineWidth = leverWidth;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(h.x, h.y);
  ctx.stroke();

  if (glow > 0.01) {
    ctx.beginPath();
    ctx.arc(h.x, h.y, 13 + glow * 8, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 201, 128, ${0.12 + glow * 0.24})`;
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 8, 0, Math.PI * 2);
  ctx.fillStyle = "#586a84";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(h.x, h.y, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#d7e4f6";
  ctx.fill();
  ctx.strokeStyle = "#8da4c1";
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Руль с ручкой газа (и в полной модели — рычагами сцепления и тормоза): transmission-render.js. */
function drawThrottleHandle() {
  if (isMobileDevice) {
    drawMobileHandlebar();
    return;
  }
  drawHandlebar();
}

export { backgroundCache, drawBackground, drawEngine, drawKickStarter, drawReedValve, drawSideTransferPorts, drawStaticExhaust, drawThrottleHandle, renderBackgroundCache };
