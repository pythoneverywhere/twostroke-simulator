import { carbSpec, carbState, getBowlFuelLevelM, getCarbLayout, getCarbSettings, getCarbSlideLiftFraction } from "../../engine-core/two-stroke/carburetor.ts";
import { floatCloseLevel } from "../../engine-core/carb-model.ts";
import { ctx } from "../core.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { carbSectionAnchors, drawCarbSection } from "./carb-section.js";
import { gasModel, getTimeScale } from "../../engine-core/two-stroke/gas-model.js";
import { getCylinderTiltRad } from "./transmission-render.js";
import { isExteriorView } from "./exterior-render.js";

/**
 * Карбюратор 2Т (Keihin PWK38S) в разрезе: бак, краник, шланг — в пикселях сцены; сам карбюратор —
 * подробный разрез из carb-section.js в миллиметрах (масштаб по диаметру диффузора).
 */
function drawCarburetor() {
  const nowMs = performance.now();
  const realDt = Math.min(0.1, Math.max(0, (nowMs - (carbState.lastDrawMs ?? nowMs)) / 1000));
  carbState.lastDrawMs = nowMs;
  const lay = getCarbLayout();
  const { T, B, H, slideX1, tank, tap } = lay;
  const edge = "#9aa8ba";
  const fuelCol = "#e0b341";
  const timeScale = Math.max(0.01, getTimeScale());
  const airMdot = gasModel.frame && gasModel.frame.dt > 0 ? gasModel.frame.throttle.a / gasModel.frame.dt : 0;
  carbState.lineFlowPhase = ((carbState.lineFlowPhase || 0) + carbState.inflow * 6000 * realDt * timeScale) % 14;
  const k = H / (carbSpec.boreM * 1000);          // px на мм
  const midY = (T + B) / 2;
  const R = carbSpec.boreM * 500;
  const anc = carbSectionAnchors("pwk", R, lay.outMm);
  // Вид «целиком»: корпус рисует exterior-render.js (drawCarbExteriorMm) — разрез под ним не нужен.
  const exterior = isExteriorView();
  const toPx = (p) => ({ x: slideX1 + p.x * k, y: midY + p.y * k });

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // ── Топливный шланг: бак → краник → штуцер поплавковой камеры ──
  const inlet = toPx(anc.hoseInlet);
  const drawHose = (pts, filled, flowing) => {
    ctx.strokeStyle = "#202836";
    ctx.lineWidth = 7;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    if (!filled) return;
    ctx.strokeStyle = fuelCol;
    ctx.lineWidth = 3;
    if (flowing) {
      ctx.setLineDash([6, 8]);
      ctx.lineDashOffset = -carbState.lineFlowPhase;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  };
  const flowing = carbState.inflow > 1e-6;
  drawHose([[tap.x, tap.y], [tap.x, inlet.y], [inlet.x, inlet.y]], true, flowing);

  // Бак стоит на раме: при наклоне двигателя он остаётся горизонтальным — поворачиваем
  // его вокруг краника (сам краник остаётся на месте, по нему по-прежнему кликают).
  const tankTilt = getCylinderTiltRad();
  ctx.save();
  if (tankTilt) {
    ctx.translate(tap.x, tap.y);
    ctx.rotate(-tankTilt);
    ctx.translate(-tap.x, -tap.y);
  }

  // ── Бак ──
  ctx.fillStyle = "#2a3444";
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(tank.x0, tank.y0, tank.x1 - tank.x0, tank.y1 - tank.y0);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = fuelCol;
  ctx.globalAlpha = 0.75;
  const tankFuelTop = tank.y0 + (tank.y1 - tank.y0) * 0.3;
  ctx.fillRect(tank.x0 + 2, tankFuelTop, tank.x1 - tank.x0 - 4, tank.y1 - tankFuelTop - 2);
  ctx.globalAlpha = 1;

  drawHose([[tap.x, tank.y1], [tap.x, tap.y]], true, flowing);

  // ── Краник ──
  ctx.beginPath();
  ctx.arc(tap.x, tap.y, tap.r, 0, Math.PI * 2);
  ctx.fillStyle = "#1a212c";
  ctx.fill();
  ctx.strokeStyle = carbState.tapOpen ? "#5fd28a" : "#e0605a";
  ctx.lineWidth = 3;
  ctx.stroke();
  // Флажок: вдоль шланга — открыт, поперёк — закрыт.
  const leverAngle = carbState.tapOpen ? Math.PI / 2 : 0;
  ctx.strokeStyle = "#e6ecf5";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(tap.x - Math.cos(leverAngle) * (tap.r + 7), tap.y - Math.sin(leverAngle) * (tap.r + 7));
  ctx.lineTo(tap.x + Math.cos(leverAngle) * (tap.r + 7), tap.y + Math.sin(leverAngle) * (tap.r + 7));
  ctx.stroke();
  ctx.restore(); // конец бака на раме

  if (exterior) {
    ctx.restore();
    return;
  }

  // ── Сам карбюратор: разрез в мм ──
  const bodyX1 = slideX1 + anc.bodyX1 * k;
  const tune = getCarbSettings();
  ctx.save();
  ctx.translate(slideX1, midY);
  ctx.scale(k, k);
  drawCarbSection(ctx, {
    kind: "pwk",
    key: "2t",
    geo: carbSpec,
    tune,
    st: carbState,
    lift: getCarbSlideLiftFraction(),
    air: airMdot,
    dt: realDt * timeScale,
    levelMm: getBowlFuelLevelM() * 1000,
    closeMm: floatCloseLevel(carbSpec, tune) * 1000,
    outMm: anc.bodyX1
  });
  ctx.restore();

  // Соединительный патрубок: от корпуса карбюратора до фланца лепесткового пакета.
  // Стенки вровень с диффузором, поверх — хомут, стягивающий резиновый патрубок.
  const flangeX = engineGeom.intakeRight + 1.5;
  if (flangeX > bodyX1 + 1) {
    const wallT = 10;
    ctx.fillStyle = "#3d4655";
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    for (const [y0, y1] of [[T - wallT, T], [B, B + wallT]]) {
      ctx.beginPath();
      ctx.rect(bodyX1, y0, flangeX - bodyX1, y1 - y0);
      ctx.fill();
      ctx.stroke();
    }
    const clampX = (bodyX1 + flangeX) * 0.5 - 3;
    ctx.fillStyle = "#aeb9c8";
    ctx.fillRect(clampX, T - wallT - 2, 6, wallT + 1);
    ctx.fillRect(clampX, B + 1, 6, wallT + 1);
  }
  ctx.restore();
}

export { drawCarburetor };
