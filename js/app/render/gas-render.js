import { REG } from "../../engine-core/registry.ts";
import { PARTICLE_SPECIES, PRESSURE_VISUAL_GAIN, ctx, mixtureParticleRadius, mixtureParticles, normalizeParticleSpecies, setMixtureParticleRadius, setUnifiedGrayPath, unifiedGrayPath } from "../core.js";
import { buildUnifiedGrayPath, getPistonSolidBounds, getReedCageGeometry } from "../geometry/section-geometry.js";
import { getPistonY } from "../../engine-core/two-stroke/engine-geometry.ts";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { AFR_STOICH, P_AMB, gasModel } from "../../engine-core/two-stroke/gas-model.js";
import { getCylinderSectionGeom, getPistonCrownTopY } from "../../engine-core/two-stroke/cylinder-section.js";

function applyParticleRadius() {
  setMixtureParticleRadius(2.0);
  for (const p of mixtureParticles) p.radius = mixtureParticleRadius;
}

/**
 * Карта давления: каждая область газа (впуск, картер, цилиндр, выпуск) залита сплошным цветом
 * по своему давлению из 0D-модели — по настоящим контурам полостей, без клеток сетки.
 * Границы областей те же, что у поля течения (classifyFlowRegionAt): зеркало цилиндра, кромка поршня,
 * лепестковый пакет; поршень и щёки коленвала вырезаются. Рисуется в отдельный слой, чтобы
 * области не накладывались друг на друга полупрозрачностью.
 */
let pressureLayer = null;

function drawPressureField() {
  if (!gasModel.initialized || !gasModel.vol) return;
  if (!unifiedGrayPath) setUnifiedGrayPath(buildUnifiedGrayPath());
  const vol = gasModel.vol;
  const colorOf = (p) => {
    const g = p / P_AMB - 1;
    if (Math.abs(g) < 0.006) return null;
    const alpha = Math.min(0.88, 0.08 + Math.abs(g) * 0.46 * PRESSURE_VISUAL_GAIN);
    return g > 0 ? `rgba(255, 72, 58, ${alpha})` : `rgba(58, 132, 255, ${alpha})`;
  };
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  if (!pressureLayer || pressureLayer.width !== W || pressureLayer.height !== H) {
    pressureLayer = document.createElement("canvas");
    pressureLayer.width = W;
    pressureLayer.height = H;
  }
  const g = pressureLayer.getContext("2d");
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, W, H);
  g.setTransform(ctx.getTransform());
  const BIG = 1e5;
  // Область = пересечение клипов; закрашенное раньше под ней стирается (последняя область главнее).
  const paint = (clips, color) => {
    g.save();
    for (const clip of clips) {
      g.beginPath();
      clip();
      g.clip();
    }
    g.clearRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    if (color) {
      g.fillStyle = color;
      g.fillRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    }
    g.restore();
  };
  const rect = (x0, y0, x1, y1) => () => g.rect(x0, y0, x1 - x0, y1 - y0);
  const clipGray = (extra) => {
    g.save();
    g.clip(unifiedGrayPath);
    if (extra) {
      g.beginPath();
      extra();
      g.clip();
    }
    g.clearRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
  };
  const fillHere = (color) => {
    if (color) {
      g.fillStyle = color;
      g.fillRect(-BIG, -BIG, 2 * BIG, 2 * BIG);
    }
    g.restore();
  };
  const cIntake = colorOf(vol.intake.p);
  const cCrank = colorOf(vol.crank.p);
  const cCyl = colorOf(vol.cyl.p);
  const cExhaust = colorOf(vol.exhaust.p);
  const runner = REG.getIntakeRunnerBounds();
  const pipe = REG.getExhaustPipeBounds();
  const pistonY = getPistonY();
  const boreLeft = engineGeom.cylinderX + 16;
  const boreRight = engineGeom.cylinderX + engineGeom.cylinderW - 16;
  const boreBottom = engineGeom.cylinderY + 18 + engineGeom.cylinderH - 56;

  // Патрубок впуска за золотником и выпускной канал до трубы (вне серого контура).
  paint([rect(runner.left, runner.top, runner.right, runner.bottom)], cIntake);
  paint([rect(pipe.startX, pipe.top, pipe.exitX, pipe.bottom)], cExhaust);
  // Внутри серого контура: картер → цилиндр над поршнем → выпускной патрубок → лепестковый пакет.
  clipGray(null);
  fillHere(cCrank);
  clipGray(rect(boreLeft, -BIG, BIG, pistonY));
  fillHere(cCyl);
  clipGray(rect(boreRight, -BIG, BIG, boreBottom));
  fillHere(cExhaust);
  // Окно выпуска занимает дугу зеркала: в проекции оно начинается внутри цилиндра (x = ось + R·cos α).
  {
    const exw = getCylinderSectionGeom().exhaust;
    clipGray(rect(exw.winX0, exw.top, boreRight, exw.bottom));
    fillHere(cExhaust);
  }
  {
    const rg = getReedCageGeometry();
    clipGray(() => {
      g.moveTo(rg.baseX, rg.midY - rg.halfH);
      g.lineTo(rg.noseX, rg.midY);
      g.lineTo(rg.baseX, rg.midY + rg.halfH);
      g.closePath();
    });
    fillHere(cIntake);
  }
  // Твёрдые детали: поршень (с вогнутой юбкой) и щёки коленвала.
  g.save();
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = "#000";
  const ps = getPistonSolidBounds(pistonY, 0);
  g.beginPath();
  g.moveTo(ps.left, pistonY);
  for (let i = 1; i <= 12; i += 1) {
    const x = ps.left + ((ps.right - ps.left) * i) / 12;
    g.lineTo(x, getPistonCrownTopY(x, pistonY));
  }
  g.lineTo(ps.right, ps.bottom);
  g.quadraticCurveTo((ps.left + ps.right) * 0.5, ps.bottom - 2 * ps.concavity, ps.left, ps.bottom);
  g.closePath();
  const asmMask = typeof REG.flowField !== "undefined" ? REG.flowField.asmMask : null;
  if (!asmMask || asmMask.pistonGuided) g.fill();
  if (!asmMask || !asmMask.noCrank) {
    g.beginPath();
    g.arc(engineGeom.crankcaseCx, engineGeom.crankcaseCy, Math.max(8, engineGeom.crankRadius - 6), 0, Math.PI * 2);
    g.fill();
  }
  // Снятые головка / цилиндр: там, где они были, газа больше нет — атмосфера.
  if (asmMask && (asmMask.noHead || asmMask.noCylinder)) {
    const r = REG.getIntakeRunnerBounds();
    g.beginPath();
    g.rect(-BIG, -BIG, 2 * BIG, BIG + (asmMask.noCylinder ? asmMask.deckY : asmMask.jointY));
    if (asmMask.noCylinder) g.rect(r.left - 40, r.top - 4, r.right - r.left + 80, r.bottom - r.top + 8);
    g.fill("evenodd");
  }
  g.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(pressureLayer, 0, 0);
  ctx.restore();
}

// Коэффициент избытка топлива φ = 14.7·f/a по областям (1 — стехиометрия).
// Пределы воспламенения те же, что в gas-model: 0.55 < φ < 1.9.
function getRegionMixturePhi() {
  const phis = [1, 1, 1, 1, 1];
  const keys = REG.flowField && REG.flowField.regionVolumeKey;
  if (!keys || !gasModel || !gasModel.vol) return phis;
  for (let r = 1; r <= 4; r += 1) {
    const v = gasModel.vol[keys[r]];
    if (!v || v.a <= 1e-12) continue;
    phis[r] = Math.max(0, (AFR_STOICH * v.f) / v.a);
  }
  return phis;
}

// Цвет свежего заряда по φ: голубой (не горит, бедно) → зелёный (норма) →
// жёлтый (богато) → оливково-бурый (перелив, не горит). Оранжевый занят выхлопом.
const MIXTURE_COLOR_STOPS = [
  { phi: 0.0, c: [185, 205, 230] },
  { phi: 0.55, c: [150, 222, 220] },
  { phi: 1.0, c: [105, 245, 160] },
  { phi: 1.9, c: [240, 232, 90] },
  { phi: 3.0, c: [150, 135, 55] }
];

function getMixtureColor(phi) {
  const stops = MIXTURE_COLOR_STOPS;
  if (phi <= stops[0].phi) return stops[0].c;
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    if (phi <= b.phi) {
      const t = (phi - a.phi) / (b.phi - a.phi);
      return [0, 1, 2].map((k) => Math.round(a.c[k] + (b.c[k] - a.c[k]) * t));
    }
  }
  return stops[stops.length - 1].c;
}

// Цвет выхлопа по температуре, К: бело-жёлтое пламя → оранжевое → тёмно-красное →
// дым (тёмно-серый горячий → светло-серый остывший). Ниже EXHAUST_GLOW_T газ не светится.
const EXHAUST_GLOW_T = 900;

const EXHAUST_COLOR_STOPS = [
  { T: 350, c: [170, 172, 178] },
  { T: 650, c: [118, 112, 110] },
  { T: 900, c: [150, 62, 40] },
  { T: 1200, c: [240, 105, 35] },
  { T: 1700, c: [255, 175, 70] },
  { T: 2400, c: [255, 240, 190] }
];

function getExhaustColor(T) {
  const stops = EXHAUST_COLOR_STOPS;
  if (T <= stops[0].T) return stops[0].c;
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    if (T <= b.T) {
      const t = (T - a.T) / (b.T - a.T);
      return [0, 1, 2].map((k) => Math.round(a.c[k] + (b.c[k] - a.c[k]) * t));
    }
  }
  return stops[stops.length - 1].c;
}

function drawMixtureParticles() {
  const pistonY = getPistonY();
  const mixturePhi = getRegionMixturePhi();
  // Вид «целиком»: внутренности закрыты, видно только выхлоп в атмосфере.
  const exterior = typeof REG.isExteriorView === "function" && REG.isExteriorView();
  for (const p of mixtureParticles) {
    // Снаружи свежий заряд (воздух, пары бензина) не виден — только дым выхлопа в атмосфере.
    // Исключение — смесь, бьющая из отверстия свечи / раскрытого мотора (разборка).
    if (exterior && (!p.free || (p.species !== PARTICLE_SPECIES.EXHAUST && !p.vent))) continue;
    normalizeParticleSpecies(p);
    const alpha = Math.max(0.16, 1 - p.life / p.ttl);
    const hasBurnFlash = p.burnFlashTtl > 0 && p.burnFlashLife < p.burnFlashTtl;
    const burnFlashNorm = hasBurnFlash
      ? Math.max(0, Math.min(1, p.burnFlashLife / Math.max(0.0001, p.burnFlashTtl)))
      : 1;
    if (p.species !== PARTICLE_SPECIES.EXHAUST) {
      // Свежий заряд окрашен по составу (см. getMixtureColor).
      // Улетевшие в атмосферу хранят последний цвет.
      if (!p.free && p.flowRegion) {
        const target = mixturePhi[p.flowRegion];
        p.mixPhi = p.mixPhi === undefined ? target : p.mixPhi + (target - p.mixPhi) * 0.25;
      }
      const phi = p.mixPhi === undefined ? 1 : p.mixPhi;
      const [cr, cg, cb] = getMixtureColor(phi);
      // Воздух без топлива — бледнее; всё, что содержит топливо, — полной яркости.
      const fuelVis = Math.max(0, Math.min(1, phi / 0.55));
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha * (0.5 + 0.22 * fuelVis)})`;
    } else {
      // Выхлоп: цвет по температуре газа частицы — огонь (раскалённый газ светится) → дым.
      const T = p.gasT === undefined ? 1000 : p.gasT;
      const [er, eg, eb] = getExhaustColor(T);
      const glow = Math.max(0, Math.min(1, (T - EXHAUST_GLOW_T) / 900));
      const flash = hasBurnFlash ? 1 - burnFlashNorm : 0;
      if (glow > 0 || flash > 0) {
        // Пламя: аддитивный ореол + яркое ядро.
        const k = Math.max(glow, flash);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * (1.4 + 1.1 * k), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${er}, ${Math.round(eg * 0.7)}, ${Math.round(eb * 0.5)}, ${alpha * 0.28 * k})`;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * (1 + 0.25 * k), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${er}, ${eg}, ${eb}, ${Math.min(1, alpha * (0.75 + 0.25 * k))})`;
        ctx.fill();
        continue;
      }
      // Дым: в атмосфере расплывается и тает.
      const spread = p.free ? 1 + 1.3 * Math.min(1, p.life / Math.max(0.001, p.ttl)) : 1.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius * spread, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${er}, ${eg}, ${eb}, ${alpha * (p.free ? 0.45 : 0.62)})`;
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
    ctx.fill();
  }

  if (exterior) return;
  const asmMask = typeof REG.flowField !== "undefined" ? REG.flowField.asmMask : null;
  if (asmMask && (asmMask.noCylinder || asmMask.noHead || !asmMask.pistonGuided)) return;
  // Light highlight shows what portion is trapped above piston before spark.
  ctx.fillStyle = "rgba(140, 255, 190, 0.06)";
  const boreTop = engineGeom.cylinderY + 50;
  ctx.fillRect(
    engineGeom.cylinderX + 16,
    boreTop,
    engineGeom.cylinderW - 32,
    Math.max(0, pistonY - boreTop)
  );
}

export { EXHAUST_COLOR_STOPS, EXHAUST_GLOW_T, MIXTURE_COLOR_STOPS, applyParticleRadius, drawMixtureParticles, drawPressureField, getExhaustColor, getMixtureColor, getRegionMixturePhi, pressureLayer };
