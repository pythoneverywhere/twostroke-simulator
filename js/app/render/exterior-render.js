import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx, setUnifiedGrayPath, unifiedGrayPath } from "../core.js";
import { buildUnifiedGrayPath, getReedCageGeometry } from "../geometry/section-geometry.js";
import { getSectionMmPerPx } from "../../engine-core/two-stroke/cylinder-section.js";
import { engineThermal, getHotMetalColor, rgbCss } from "../../engine-core/two-stroke/thermal.js";
import { coolingWindState, getThermalWallZones } from "./thermal-render.js";
import { buildCastingFins, castingColor, drawBoltHead, drawNutSide, getCastTemps, getCastingFrame, getCrankcaseBolts, getCrankcaseLugs, getLeftCavityX, roundRectPath } from "./engine-body-render.js";
import { clipToCastingPart, getCrankcaseOuterR } from "./engine-parts-render.js";
import { TRANSMISSION_LAYOUT_MM, circlePoints, convexHull, getCasePieces, getFullKickGeom, getTransmissionLayout, getUnifiedCaseColor, getUnifiedCaseLugs, isInsideConvexPoly, tracePolys, undoEngineTiltTransform } from "./transmission-render.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { drawCarbExteriorMm } from "./carb-section.js";
import { getCarbLayout } from "../../engine-core/two-stroke/carburetor.ts";
import { getExhaustPipeDiameterAt } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { screenAllows } from "../../ui/screens/screen-state.ts";
import { EXHAUST_PIPE_WALL_MM, buildExhaustPipeRoute, getExhaustPxPerMm } from "./exhaust-pipe-render.js";
import { isAssemblyPartInPlace, isEngineAssemblyIntact } from "../assembly/engine-assembly.js";


/**
 * Вид двигателя «целиком» — снаружи, справа (со стороны сцепления и кика), вместо разреза.
 *
 * Рисуется поверх разреза по тем же контурам: силуэт отливки — это газовые полости разреза
 * со стенкой литья (как в engine-body-render.js), поэтому правки геометрии в редакторе
 * сразу видны и снаружи. Сверху — то, что видно с боку: рёбра цилиндра и головки поперёк
 * всей ширины, прилив и фланец выпуска, правая крышка картера (сцепление и первичная
 * передача), болты разъёма, лепестковый блок с резиновым патрубком, корпус карбюратора,
 * колпачок свечи с проводом, сплошная труба резонатора. Внутренности (поршень, газ,
 * давление) не видны; частицы — только вылетевшие в атмосферу.
 *
 * Переключение: кнопка «Целиком ⇄ / Разрез ⇄» или клавиша V. Выбор запоминается.
 */

const ENGINE_VIEW_KEY = "twostroke.engine-view.v1";
const engineView = { mode: "section", btn: null };
try {
  if (localStorage.getItem(ENGINE_VIEW_KEY) === "exterior") engineView.mode = "exterior";
} catch { /* хранилище недоступно */ }

const EXT_OUTLINE = "rgba(14, 19, 28, 0.9)";

function isExteriorView() {
  if (engineView.mode !== "exterior") return false;
  // Вид «целиком» — ракурс верстака; на стенде всегда разрез.
  if (!screenAllows("views")) return false;
  if (window.ENGINE_KIND === "4t") return false;
  return !(typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive());
}

function setEngineViewMode(mode) {
  engineView.mode = mode === "exterior" ? "exterior" : "section";
  try {
    localStorage.setItem(ENGINE_VIEW_KEY, engineView.mode);
  } catch { /* хранилище недоступно */ }
  updateEngineViewButton();
}

function toggleEngineViewMode() {
  setEngineViewMode(engineView.mode === "exterior" ? "section" : "exterior");
}

function updateEngineViewButton() {
  const btn = engineView.btn;
  if (!btn) return;
  const ext = engineView.mode === "exterior";
  btn.textContent = ext ? "Разрез ⇄" : "Целиком ⇄";
  btn.title = ext ? "Показать двигатель в разрезе (V)" : "Показать двигатель целиком, снаружи (V)";
  btn.classList.toggle("active", ext);
}

function initEngineViewControls() {
  if (window.ENGINE_KIND === "4t") return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "engineViewToggle";
  btn.className = "engine-switch engine-view-switch";
  btn.dataset.engine = "2t";
  btn.addEventListener("click", toggleEngineViewMode);
  document.body.appendChild(btn);
  engineView.btn = btn;
  updateEngineViewButton();
  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.code !== "KeyV" || event.ctrlKey || event.metaKey || event.altKey) return;
    const t = event.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive()) return;
    if (!screenAllows("views")) return;
    toggleEngineViewMode();
  });
}

// ───────────────────────────── силуэт отливки ─────────────────────────────

/** Газовые полости + стенка литья = наружный обвод цилиндра и картера (до фланца выпуска). */
function drawExteriorSilhouette(g, f, T) {
  if (!unifiedGrayPath) setUnifiedGrayPath(buildUnifiedGrayPath());
  const path = unifiedGrayPath;
  const W = canvas.width;
  const H = canvas.height;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-1e5, -1e5, g.rightSpurOuterX + 1e5, 2e5);
  ctx.clip();
  ctx.lineJoin = "round";
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = f.w * 2 + 2.5;
  ctx.stroke(path);
  const zones = typeof getThermalWallZones === "function" && engineThermal.initialized
    ? getThermalWallZones(g)
    : [{ clip: { x0: -W, y0: -H, x1: 2 * W, y1: 2 * H }, T: T.crank }];
  for (const z of zones) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(z.clip.x0, z.clip.y0, z.clip.x1 - z.clip.x0, z.clip.y1 - z.clip.y0);
    ctx.clip();
    const col = castingColor(z.T, 0.8);
    ctx.strokeStyle = col;
    ctx.lineWidth = f.w * 2;
    ctx.stroke(path);
    ctx.fillStyle = col;
    ctx.fill(path);
    ctx.restore();
  }
  ctx.restore();
}

// ───────────────────────────── картер справа ─────────────────────────────

/** Упрощённая модель (без коробки): картер коленвала с крышкой первичной передачи. */
function drawCrankcaseSideExterior(g, f, T) {
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const caseR = engineGeom.crankcaseRx + 6 + f.w;
  // Боковая плоскость половины картера: литьё чуть выпуклое — свет сверху-слева.
  ctx.beginPath();
  ctx.arc(cx, cy, caseR, 0, Math.PI * 2);
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = castingColor(T.crank, 0.8);
  ctx.fill();
  const sh = ctx.createRadialGradient(cx - caseR * 0.35, cy - caseR * 0.4, caseR * 0.1, cx, cy, caseR);
  sh.addColorStop(0, "rgba(255, 255, 255, 0.12)");
  sh.addColorStop(0.7, "rgba(0, 0, 0, 0)");
  sh.addColorStop(1, "rgba(0, 0, 0, 0.25)");
  ctx.fillStyle = sh;
  ctx.fill();
  drawRaisedCover(cx, cy, caseR * 0.6, T.crank, 6);
  const lugs = getCrankcaseLugs(caseR);
  for (const b of getCrankcaseBolts(g, caseR, lugs)) drawExteriorBolt(b.x, b.y, T.crank);
}

/** Круглая привалочная крышка с болтами по ободу и пробкой в центре. */
function drawRaisedCover(cx, cy, r, Tc, nBolts) {
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = castingColor(Tc, 0.9);
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  const gr = ctx.createRadialGradient(cx - r * 0.4, cy - r * 0.45, r * 0.05, cx, cy, r);
  gr.addColorStop(0, "rgba(255, 255, 255, 0.2)");
  gr.addColorStop(0.75, "rgba(0, 0, 0, 0.02)");
  gr.addColorStop(1, "rgba(0, 0, 0, 0.2)");
  ctx.fillStyle = gr;
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 5, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(14, 19, 28, 0.35)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  for (let i = 0; i < nBolts; i += 1) {
    const a = -Math.PI / 2 + (i / nBolts) * Math.PI * 2 + 0.3;
    drawBoltHead(cx + Math.cos(a) * (r - 9), cy + Math.sin(a) * (r - 9), 3.6);
  }
  // Пробка (смотровое окно метки зажигания / заливная горловина).
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fillStyle = "#3a414d";
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fillStyle = "#59616e";
  ctx.fill();
  ctx.fillStyle = "#1d2129";
  ctx.fillRect(cx - 5, cy - 1.2, 10, 2.4);
}

function drawExteriorBolt(x, y, Tc) {
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, Math.PI * 2);
  ctx.fillStyle = castingColor(Tc, 0.9);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.55)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  drawBoltHead(x, y, 4.2);
}

/** Полная модель: общая отливка картера и коробки, правая крышка над сцеплением. */
function drawUnifiedCaseExterior() {
  const lay = getTransmissionLayout();
  const L = TRANSMISSION_LAYOUT_MM;
  const k = lay.k;
  const pieces = getCasePieces(lay);
  const all = [...pieces.gearbox, pieces.crank];
  const T = getCastTemps();
  ctx.save();
  ctx.lineJoin = "round";
  // Отливка: тёмная кромка, потом металл (внутренние кромки кусков закрываются).
  ctx.beginPath();
  tracePolys(all);
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = getUnifiedCaseColor(0.8);
  ctx.fill();
  ctx.save();
  ctx.clip();
  const shade = ctx.createLinearGradient(lay.counter.x - 120, lay.crank.y - 160, lay.crank.x + 160, lay.main.y + 200);
  shade.addColorStop(0, "rgba(255, 255, 255, 0.12)");
  shade.addColorStop(0.55, "rgba(0, 0, 0, 0)");
  shade.addColorStop(1, "rgba(0, 0, 0, 0.24)");
  ctx.fillStyle = shade;
  ctx.fillRect(lay.counter.x - 400, lay.crank.y - 400, 1100, 1100);
  ctx.restore();

  // Крепления к раме.
  for (const l of getUnifiedCaseLugs(lay)) {
    ctx.beginPath();
    ctx.arc(l.x, l.y, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1b1f26";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(l.x, l.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#8995a8";
    ctx.fill();
  }

  // Правая крышка: от конца коленвала (первичная шестерня) до корзины сцепления.
  const coverHull = convexHull([
    ...circlePoints(lay.crank, 34 * k),
    ...circlePoints(lay.main, (L.basketPitchR + 9) * k)
  ]);
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.beginPath();
  tracePolys([coverHull]);
  ctx.fillStyle = castingColor(T.crank, 0.88);
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  tracePolys([coverHull]);
  const cg = ctx.createLinearGradient(lay.main.x - 80, lay.main.y - 90, lay.crank.x + 60, lay.main.y + 120);
  cg.addColorStop(0, "rgba(255, 255, 255, 0.16)");
  cg.addColorStop(0.6, "rgba(0, 0, 0, 0)");
  cg.addColorStop(1, "rgba(0, 0, 0, 0.2)");
  ctx.fillStyle = cg;
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Болты по краю крышки.
  const cover = insetPolyPoints(coverHull, 8, 64);
  for (const p of cover) drawBoltHead(p.x, p.y, 3.6);
  // Выпуклость над корзиной сцепления.
  drawRaisedCover(lay.main.x, lay.main.y, 46 * k, T.crank, 5);

  // Болты разъёма по наружному краю отливки.
  const bolts = [];
  for (const poly of all) {
    for (const p of insetPolyPoints(poly, 10, 30)) {
      const out = { x: p.x + p.nx * 18, y: p.y + p.ny * 18 };
      if (all.some((q) => isInsideConvexPoly(q, out.x, out.y))) continue;
      if (isInsideConvexPoly(coverHull, p.x, p.y)) continue;
      if (bolts.some((b) => Math.hypot(b.x - p.x, b.y - p.y) < 62)) continue;
      bolts.push(p);
    }
  }
  for (const b of bolts) drawExteriorBolt(b.x, b.y, T.crank);

  // Бобышка вала кикстартера (рычаг рисуется дальше, поверх).
  {
    const kg = getFullKickGeom();
    ctx.beginPath();
    ctx.arc(kg.pivot.x, kg.pivot.y, 15, 0, Math.PI * 2);
    ctx.fillStyle = castingColor(T.crank, 0.92);
    ctx.fill();
    ctx.strokeStyle = EXT_OUTLINE;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();
}

/** Точки вдоль выпуклого многоугольника через шаг step, отступив inset внутрь; n — наружная нормаль. */
function insetPolyPoints(poly, inset, step) {
  let cx = 0;
  let cy = 0;
  for (const p of poly) {
    cx += p.x;
    cy += p.y;
  }
  cx /= poly.length;
  cy /= poly.length;
  const out = [];
  let carry = step * 0.5;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) continue;
    let nx = (b.y - a.y) / len;
    let ny = -(b.x - a.x) / len;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if ((mx - cx) * nx + (my - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    let t = carry;
    while (t < len) {
      const u = t / len;
      out.push({ x: a.x + (b.x - a.x) * u - nx * inset, y: a.y + (b.y - a.y) * u - ny * inset, nx, ny });
      t += step;
    }
    carry = t - len;
  }
  return out;
}

// ───────────────────────────── цилиндр и головка ─────────────────────────────

/** Рёбра с боку видны пластинами поперёк всей ширины: между ними — тень у тела цилиндра. */
function drawCylinderExterior(g, f, T, parts = { head: true, barrel: true }) {
  const fins = buildCastingFins(g);
  const rows = new Map();
  for (const fin of fins) {
    if (fin.top) continue;
    const key = Math.round(fin.y * 4);
    const row = rows.get(key) || { y: fin.y, x0: Infinity, x1: -Infinity, right: false, T: fin.T, root: fin.root };
    row.x0 = Math.min(row.x0, fin.xt, fin.xr);
    row.x1 = Math.max(row.x1, fin.xt, fin.xr);
    if (fin.xt > fin.xr) row.right = true;
    rows.set(key, row);
  }
  const list = [...rows.values()].sort((a, b) => a.y - b.y);
  const head = list.filter((r) => r.y < f.gasketY);
  const barrel = list.filter((r) => r.y >= f.gasketY);
  const coreR = g.rightWallX + f.w;

  // Тело цилиндра между рёбрами: темнее (в тени рёбер).
  if (parts.barrel && barrel.length) {
    const y0 = barrel[0].y - 3;
    const y1 = barrel[barrel.length - 1].y + 3;
    ctx.beginPath();
    const left = [];
    for (let y = y0; y <= y1; y += 2) left.push([getLeftCavityX(g, y) - f.w, y]);
    left.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.lineTo(coreR, y1);
    ctx.lineTo(coreR, y0);
    ctx.closePath();
    ctx.fillStyle = castingColor(T.barrel, 0.5);
    ctx.fill();
  }
  // Головка: блок, тело между рёбрами темнее.
  if (parts.head) {
    ctx.beginPath();
    roundRectPath(f.headL, f.headTopY, f.headR - f.headL, f.gasketY - f.headTopY, 7);
    ctx.fillStyle = castingColor(T.head, 0.55);
    ctx.fill();
    ctx.strokeStyle = EXT_OUTLINE;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  if (parts.barrel) {
    for (const r of barrel) {
      // Справа у выпуска рёбер нет — пластина кончается на теле цилиндра.
      drawFinPlate(r.x0, r.right ? r.x1 : coreR, r.y, r.T, r.root);
    }
  }
  if (parts.head) for (const r of head) drawFinPlate(r.x0, r.x1, r.y, r.T, r.root);
  if (!parts.barrel) return;

  // Прокладка головки и фланец основания цилиндра.
  ctx.fillStyle = "#2c3340";
  ctx.fillRect(f.headL - 1, f.gasketY - 1, f.headR - f.headL + 2, 2.4);
  ctx.fillStyle = "rgba(190, 160, 110, 0.55)";
  ctx.fillRect(f.headL, f.gasketY - 0.4, f.headR - f.headL, 0.9);
  const baseL = getLeftCavityX(g, f.baseY - 4) - f.w - 9;
  const baseR = g.rightWallX + f.w + 9;
  ctx.beginPath();
  roundRectPath(baseL, f.baseY - 9, baseR - baseL, 9, 2);
  ctx.fillStyle = castingColor(T.barrel, 0.84);
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#2c3340";
  ctx.fillRect(baseL, f.baseY - 0.6, baseR - baseL, 1.8);
  drawNutSide(baseL + 6, f.baseY - 16, 10, 7);
  drawNutSide(baseR - 6, f.baseY - 16, 10, 7);

  drawExhaustBossExterior(g, f, T);
}

function drawFinPlate(x0, x1, y, Tf, root) {
  if (!(x1 > x0 + 2)) return;
  const h = Math.max(3.2, (root || 5) * 0.75);
  ctx.beginPath();
  roundRectPath(x0, y - h / 2, x1 - x0, h, h / 2);
  ctx.fillStyle = castingColor(Tf, 0.95);
  ctx.fill();
  ctx.strokeStyle = "rgba(14, 19, 28, 0.6)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
  ctx.fillRect(x0 + 2, y - h / 2 + 0.4, x1 - x0 - 4, 0.9);
  // Тень под ребром на теле цилиндра.
  ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
  ctx.fillRect(x0 + 2, y + h / 2, x1 - x0 - 4, 1.6);
  if (engineThermal.initialized) {
    const { rgb, glow } = getHotMetalColor(Tf);
    if (glow > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = rgbCss(rgb, 0.3 * glow);
      ctx.fillRect(x0, y - h, x1 - x0, 2 * h);
      ctx.restore();
    }
  }
}

/** Прилив выпуска (круглый в сечении — свет сверху) и фланец трубы со шпильками. */
function drawExhaustBossExterior(g, f, T) {
  const top0 = g.rightSpurTopY - f.w;
  const bot0 = g.rightSpurBottomY + f.w;
  const top1 = (g.rightSpurOutTopY ?? g.rightSpurTopY) - f.w;
  const bot1 = (g.rightSpurOutBottomY ?? g.rightSpurBottomY) + f.w;
  const knee = g.rightSpurKneeX ?? g.rightWallX;
  const x0 = g.rightWallX + f.w - 1;
  const x1 = g.rightSpurOuterX;
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(x0, top0);
    ctx.lineTo(knee, top1);
    ctx.lineTo(x1, top1);
    ctx.lineTo(x1, bot1);
    ctx.lineTo(knee, bot1);
    ctx.lineTo(x0, bot0);
    ctx.closePath();
  };
  trace();
  ctx.fillStyle = castingColor(T.pipe > T.barrel ? (T.pipe + T.barrel) / 2 : T.barrel, 0.82);
  ctx.fill();
  const gr = ctx.createLinearGradient(0, top1, 0, bot1);
  gr.addColorStop(0, "rgba(0, 0, 0, 0.18)");
  gr.addColorStop(0.3, "rgba(255, 255, 255, 0.16)");
  gr.addColorStop(0.55, "rgba(0, 0, 0, 0)");
  gr.addColorStop(1, "rgba(0, 0, 0, 0.3)");
  ctx.fillStyle = gr;
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // Фланец со шпильками.
  const exTop = top1 - 10;
  const exBot = bot1 + 10;
  ctx.beginPath();
  roundRectPath(x1 - 7, exTop, 9, exBot - exTop, 3);
  ctx.fillStyle = castingColor(T.pipe, 0.82);
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1;
  ctx.stroke();
  for (const y of [exTop + 6, exBot - 6]) {
    ctx.save();
    ctx.translate(x1 + 2, y);
    ctx.rotate(Math.PI / 2);
    drawNutSide(0, -7, 8, 6);
    ctx.restore();
  }
}

/** Колпачок свечи (резиновый) и высоковольтный провод к катушке. */
function drawPlugCapExterior() {
  const sparkX = engineGeom.cylinderX + engineGeom.cylinderW * 0.5;
  const bodyTop = engineGeom.cylinderY + 12 - 34;
  const capTop = bodyTop - 34;
  const capBot = bodyTop + 12;
  // Провод: от колпачка назад-вверх к катушке за цилиндром.
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = "#16191e";
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(sparkX - 4, capTop + 6);
  ctx.bezierCurveTo(sparkX - 30, capTop - 40, sparkX - 110, capTop - 30, sparkX - 150, capTop + 20);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  // Колпачок: изогнутый резиновый наконечник.
  ctx.beginPath();
  roundRectPath(sparkX - 11, capTop, 22, capBot - capTop, 8);
  const gr = ctx.createLinearGradient(sparkX - 11, 0, sparkX + 11, 0);
  gr.addColorStop(0, "#1c1f25");
  gr.addColorStop(0.35, "#4a505b");
  gr.addColorStop(1, "#15181d");
  ctx.fillStyle = gr;
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  for (let y = capTop + 10; y < capBot - 6; y += 6) {
    ctx.beginPath();
    ctx.moveTo(sparkX - 10, y);
    ctx.lineTo(sparkX + 10, y);
    ctx.stroke();
  }
}

// ───────────────────────────── впуск ─────────────────────────────

/** Лепестковый блок на картере, резиновый патрубок с хомутами, корпус карбюратора. */
function drawIntakeExterior(f, T) {
  const lay = getCarbLayout();
  const reed = getReedCageGeometry();
  const midY = (lay.T + lay.B) * 0.5;
  const bodyX1 = lay.slideX1 + lay.outMm * lay.pxPerMm;
  // Корпус лепесткового блока (проставка) с болтами.
  const blkX0 = reed.baseX - 12;
  const blkTop = reed.top - f.w - 8;
  const blkBot = reed.bottom + f.w + 8;
  ctx.beginPath();
  roundRectPath(blkX0, blkTop, 14, blkBot - blkTop, 3);
  ctx.fillStyle = castingColor(T.crank, 0.86);
  ctx.fill();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  drawBoltHead(blkX0 + 7, blkTop + 7, 3.4);
  drawBoltHead(blkX0 + 7, blkBot - 7, 3.4);

  // Резиновый патрубок: от карбюратора к блоку, расширяется к пакету.
  const hL = lay.H * 0.5 + 5 * lay.pxPerMm;
  const hR = (reed.bottom - reed.top) * 0.5 + 6;
  const bx0 = bodyX1 - 4;
  const bx1 = blkX0 + 1;
  ctx.beginPath();
  ctx.moveTo(bx0, midY - hL);
  ctx.bezierCurveTo((bx0 + bx1) / 2, midY - hL, (bx0 + bx1) / 2, reed.midY - hR, bx1, reed.midY - hR);
  ctx.lineTo(bx1, reed.midY + hR);
  ctx.bezierCurveTo((bx0 + bx1) / 2, reed.midY + hR, (bx0 + bx1) / 2, midY + hL, bx0, midY + hL);
  ctx.closePath();
  const rg = ctx.createLinearGradient(0, midY - hL, 0, midY + hL);
  rg.addColorStop(0, "#2a2e35");
  rg.addColorStop(0.3, "#4b515b");
  rg.addColorStop(1, "#1a1d22");
  ctx.fillStyle = rg;
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.lineWidth = 1;
  ctx.stroke();
  // Хомуты.
  for (const [x, hh] of [[bx0 + 6, hL + 1.5], [bx1 - 7, hR + 1.5]]) {
    const y0 = x < (bx0 + bx1) / 2 ? midY : reed.midY;
    ctx.fillStyle = "#a7b1c0";
    ctx.fillRect(x - 2.5, y0 - hh, 5, 2 * hh);
    ctx.strokeStyle = "rgba(14, 19, 28, 0.7)";
    ctx.lineWidth = 0.7;
    ctx.strokeRect(x - 2.5, y0 - hh, 5, 2 * hh);
    ctx.fillStyle = "#7c8696";
    ctx.fillRect(x - 4, y0 - hh - 6, 8, 7);
  }

  drawCarbExterior(lay);
}

function drawCarbExterior(lay) {
  // Те же размеры, что у разреза (carb-section.js), — снаружи ничего из разреза не выглядывает.
  const k = lay.pxPerMm;
  ctx.save();
  ctx.translate(lay.slideX1, (lay.T + lay.B) * 0.5);
  ctx.scale(k, k);
  // Раньше здесь было REG.carbSpec || …, но ключ carbSpec в реестр никто не записывал — всегда
  // работала эта ветка (диаметр по высоте карбюратора на схеме). Брать carbSpec из
  // engine-core/two-stroke/carburetor.ts — отдельное решение: изменит картинку (ТЗ Э1.9, журнал).
  drawCarbExteriorMm(ctx, { kind: "pwk", geo: { boreM: lay.H / k / 1000 }, outMm: lay.outMm, edge: EXT_OUTLINE });
  ctx.restore();
}

// ───────────────────────────── труба ─────────────────────────────

/** Полоса вдоль трубы между долями радиуса a…b (−1 — верхняя кромка в повёрнутом виде). */
function traceExhaustPipeStrip(a, b) {
  const R = buildExhaustPipeRoute();
  const k = getExhaustPxPerMm();
  const wall = EXHAUST_PIPE_WALL_MM;
  const sideA = [];
  const sideB = [];
  for (let i = 0; i < R.n; i += 1) {
    const r = (0.5 * getExhaustPipeDiameterAt(R.s[i]) + wall) * k;
    sideA.push([R.x[i] - R.ty[i] * r * a, R.y[i] + R.tx[i] * r * a]);
    sideB.push([R.x[i] - R.ty[i] * r * b, R.y[i] + R.tx[i] * r * b]);
  }
  ctx.beginPath();
  for (let i = 0; i < sideA.length; i += 1) ctx.lineTo(sideA[i][0], sideA[i][1]);
  for (let i = sideB.length - 1; i >= 0; i -= 1) ctx.lineTo(sideB[i][0], sideB[i][1]);
  ctx.closePath();
}

/** Объём трубы снаружи: блик и тень вдоль, тёмный срез стингера. Вызывается из drawExhaustPipe. */
function drawExhaustPipeExteriorShading() {
  ctx.save();
  // В повёрнутой системе разреза «верх» трубы — сторона к −нормали.
  traceExhaustPipeStrip(-0.72, -0.3);
  ctx.fillStyle = "rgba(255, 255, 255, 0.17)";
  ctx.fill();
  traceExhaustPipeStrip(0.35, 1);
  ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
  ctx.fill();
  traceExhaustPipeStrip(-1, 1);
  ctx.strokeStyle = "rgba(14, 19, 28, 0.75)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

// ───────────────────────────── сборка ─────────────────────────────

/**
 * Вид «целиком»: рисуется в drawScene после разреза, в той же (наклонённой) системе.
 */
function drawEngineExterior() {
  const g = coolingWindState.geom;
  if (!g) return;
  const f = getCastingFrame(g);
  const T = getCastTemps();
  // Разборка (engine-assembly.js): снятой детали снаружи нет — под ней виден разрез (поршень,
  // шатун, полости). Без правой половины картера в картер смотрим через разъём.
  const placed = (id) => isAssemblyPartInPlace(id);
  const intact = isEngineAssemblyIntact();
  const caseOpen = !placed("caseHalf");
  const caseGone = !placed("caseLeft");
  const inCasting = (id, fn) => {
    if (intact) return fn();
    ctx.save();
    clipToCastingPart(id, g);
    if (id === "caseHalf" && caseOpen) clipOutCrankCavity();
    fn();
    ctx.restore();
  };
  if (!caseGone) inCasting("caseHalf", () => drawExteriorSilhouette(g, f, T));
  if (placed("cylinder")) inCasting("cylinder", () => drawExteriorSilhouette(g, f, T));
  if (placed("head")) inCasting("head", () => drawExteriorSilhouette(g, f, T));
  const full = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  ctx.save();
  if (caseGone) clipOutCrankCase();
  else if (caseOpen) clipOutCrankCavity();
  if (full) {
    ctx.save();
    undoEngineTiltTransform();
    drawUnifiedCaseExterior();
    ctx.restore();
  } else {
    drawCrankcaseSideExterior(g, f, T);
  }
  ctx.restore();
  if (caseOpen && !caseGone) drawOpenCaseRimExterior(f);
  const parts = { head: placed("head"), barrel: placed("cylinder") };
  if (parts.head || parts.barrel) drawCylinderExterior(g, f, T, parts);
  drawIntakeExterior(f, T);
  if (placed("head")) {
    if (placed("plug")) drawPlugCapExterior();
    else drawPlugHoleExterior(g, f);
  }
}

/** Отрезать полость коленвала (смотрим в раскрытый картер). */
function clipOutCrankCavity() {
  ctx.beginPath();
  ctx.rect(-1e5, -1e5, 2e5, 2e5);
  ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, engineGeom.crankcaseRx + 6, 0, Math.PI * 2, true);
  ctx.clip("evenodd");
}

/** Снята и левая половина: на месте картера коленвала — пусто (коробка передач остаётся). */
function clipOutCrankCase() {
  ctx.beginPath();
  ctx.rect(-1e5, -1e5, 2e5, 2e5);
  ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, getCrankcaseOuterR() + 2, 0, Math.PI * 2, true);
  ctx.clip("evenodd");
}

/** Кромка разъёма раскрытого картера: привалочная плоскость вокруг полости. */
function drawOpenCaseRimExterior(f) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, engineGeom.crankcaseRx + 6, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(210, 220, 234, 0.65)";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.strokeStyle = EXT_OUTLINE;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  void f;
}

/** Свеча выкручена: снаружи видно резьбовое отверстие в головке. */
function drawPlugHoleExterior(g, f) {
  const r = 7 / getSectionMmPerPx();
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(g.sparkX, f.headTopY + 1, r + 3, 4, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(190, 200, 215, 0.5)";
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(g.sparkX, f.headTopY + 1, r, 2.8, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#06080c";
  ctx.fill();
  ctx.restore();
}

initEngineViewControls();

export { ENGINE_VIEW_KEY, EXT_OUTLINE, clipOutCrankCavity, drawCarbExterior, drawCrankcaseSideExterior, drawCylinderExterior, drawEngineExterior, drawExhaustBossExterior, drawExhaustPipeExteriorShading, drawExteriorBolt, drawExteriorSilhouette, drawFinPlate, drawIntakeExterior, drawOpenCaseRimExterior, drawPlugCapExterior, drawPlugHoleExterior, drawRaisedCover, drawUnifiedCaseExterior, engineView, initEngineViewControls, insetPolyPoints, isExteriorView, setEngineViewMode, toggleEngineViewMode, traceExhaustPipeStrip, updateEngineViewButton };
