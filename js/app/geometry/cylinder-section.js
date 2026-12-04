import { REG } from "../registry.ts";
import { engineGeom } from "../physics/engine-state.ts";
import { EXHAUST_PORT_HALF_WIDTH, getGeometryMmPerPx } from "../physics/engine-geometry.ts";
import { GeometrySharedConfig } from "../../geometry-shared-config.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.getCylinderSectionGeom = getCylinderSectionGeom;
REG.getPistonCrownTopY = getPistonCrownTopY;

/**
 * Геометрия разреза цилиндра 2Т в одном месте (по мотивам Yamaha YZ125):
 *
 *  • Камера сгорания в головке — вытеснитель (squish-полоса ≈54 % площади поршня, зазор 1.2 мм,
 *    повторяет выпуклое днище) и сферическая чаша по центру под свечой. Глубина чаши
 *    подбирается так, чтобы объём камеры равнялся прежнему «плоскому» зазору между поршнем
 *    в ВМТ и потолком (cylinderY + 18): степень сжатия по-прежнему задаётся редактором геометрии.
 *  • Стык головки и цилиндра (прокладка) — на уровне кромки вытеснителя у зеркала.
 *  • Днище поршня выпуклое (купол 1.6 мм), кромка днища — pistonY кинематики.
 *  • Окно выпуска — вырез в стенке зеркала, а не отросток от линии стенки: главное окно шириной
 *    ≈0.71 диаметра по хорде занимает ±45° по окружности, поэтому в разрезе его край начинается
 *    внутри цилиндра (x = ось + R·cos 45°). По бокам — два дополнительных окна (как у YZ125 с
 *    YPVS), их каналы сливаются с главным. Верхние углы окон скруглены — открытие плавное.
 *
 * Всё в пикселях разреза (координаты двигателя до наклона), мм — через getGeometryMmPerPx().
 */

const CHAMBER_SPEC = {
  squishMm: 1.2,       // зазор вытеснителя в ВМТ
  minSquishMm: 0.5,
  crownMm: 1.6,        // высота купола днища поршня
  bandFrac: 0.68,      // радиус чаши / радиус цилиндра (вытеснитель ≈ 1 − 0.68² = 54 %)
  maxBandFrac: 0.86
};

const EXHAUST_PORT_SPEC = {
  cornerMm: 4.5,       // радиус верхних и нижних углов главного окна
  aux: {
    widthMm: 6,        // ширина дополнительного окна по хорде
    bridgeMm: 4,       // перемычка между главным и дополнительным окном
    heightFrac: 0.72,  // высота дополнительного окна от высоты главного
    dropMm: 0.4,       // верх дополнительного окна ниже главного
    cornerMm: 2.5
  }
};

const sectionCache = { key: "", geom: null };

function getSectionMmPerPx() {
  return typeof getGeometryMmPerPx === "function" ? getGeometryMmPerPx() : 0.4467;
}

/** Ширина главного окна выпуска по хорде, px (та же формула, что getExhaustPortWidthM). */
function getExhaustMainChordPx(boreW) {
  const hw = typeof EXHAUST_PORT_HALF_WIDTH !== "undefined" ? EXHAUST_PORT_HALF_WIDTH : 29;
  return boreW * (0.5 + 0.35 * Math.max(0, Math.min(1, (hw - 12) / 28)));
}

/** Объём камеры (px³) при заданных радиусе чаши Rb, глубине сферической части h и цилиндрической e. */
function chamberVolumePx3(R, Rb, s, hc, h, e) {
  const squish = Math.PI * (R * R - Rb * Rb) * s;
  const bowlBase = Math.PI * Rb * Rb * s - (hc * Math.PI * Rb ** 4) / (2 * R * R);
  const cap = (Math.PI * h * (3 * Rb * Rb + h * h)) / 6;
  return squish + bowlBase + cap + Math.PI * Rb * Rb * e;
}

function solveChamber(R, gapPx, mmPx) {
  const target = Math.PI * R * R * Math.max(0.5, gapPx);
  const hc = CHAMBER_SPEC.crownMm / mmPx;
  let s = CHAMBER_SPEC.squishMm / mmPx;
  const sMin = CHAMBER_SPEC.minSquishMm / mmPx;
  let Rb = CHAMBER_SPEC.bandFrac * R;
  // Совсем маленький объём: сначала уменьшаем зазор вытеснителя.
  while (chamberVolumePx3(R, Rb, s, hc, 0, 0) > target && s > sMin) s = Math.max(sMin, s * 0.9);
  let h = 0;
  let e = 0;
  for (let iter = 0; iter < 20; iter += 1) {
    const vMax = chamberVolumePx3(R, Rb, s, hc, Rb, 0);
    if (vMax >= target || Rb >= CHAMBER_SPEC.maxBandFrac * R - 1e-6) break;
    Rb = Math.min(CHAMBER_SPEC.maxBandFrac * R, Rb + 0.02 * R);
  }
  const v0 = chamberVolumePx3(R, Rb, s, hc, 0, 0);
  if (v0 < target) {
    const vHemi = chamberVolumePx3(R, Rb, s, hc, Rb, 0);
    if (vHemi <= target) {
      h = Rb;
      e = (target - vHemi) / (Math.PI * Rb * Rb);
    } else {
      let lo = 0;
      let hi = Rb;
      for (let i = 0; i < 40; i += 1) {
        const mid = 0.5 * (lo + hi);
        if (chamberVolumePx3(R, Rb, s, hc, mid, 0) < target) lo = mid; else hi = mid;
      }
      h = 0.5 * (lo + hi);
    }
  }
  const rho = h > 1e-6 ? (Rb * Rb + h * h) / (2 * h) : Infinity;
  return { s, hc, Rb, h, e, rho, volumePx3: chamberVolumePx3(R, Rb, s, hc, h, e) };
}

function buildSectionGeom() {
  const g = engineGeom;
  const mmPx = getSectionMmPerPx();
  const boreX = g.cylinderX + 16;
  const boreY = g.cylinderY + 18;
  const boreW = g.cylinderW - 32;
  const boreH = g.cylinderH - 56;
  const R = 0.5 * boreW;
  const axisX = boreX + R;
  const rightWallX = boreX + boreW;
  const baseY = g.cylinderY + g.cylinderH - 22;
  const tdcY = g.pistonMinY;

  // ── камера сгорания ──
  const ch = solveChamber(R, tdcY - boreY, mmPx);
  const crownTdc = (r) => tdcY - ch.hc * (1 - (r * r) / (R * R));
  const bandInnerY = crownTdc(ch.Rb) - ch.s;
  const capZ = (r) => (ch.h > 1e-6 ? ch.h - ch.rho + Math.sqrt(Math.max(0, ch.rho * ch.rho - r * r)) : 0);
  const headYAtR = (r) => {
    if (r >= ch.Rb) return crownTdc(Math.min(R, r)) - ch.s;
    return bandInnerY - ch.e - capZ(r);
  };
  const apexY = bandInnerY - ch.e - ch.h;
  const jointY = tdcY - ch.s;
  // Контур потолка камеры слева направо (x, y): вытеснитель, стенка чаши, сфера, обратно.
  const headProfile = [];
  const nBand = 6;
  const nCap = 18;
  for (let i = 0; i <= nBand; i += 1) {
    const r = R - ((R - ch.Rb) * i) / nBand;
    headProfile.push({ x: axisX - r, y: headYAtR(r) });
  }
  if (ch.e > 0.3) headProfile.push({ x: axisX - ch.Rb, y: bandInnerY - ch.e });
  for (let i = 1; i < nCap; i += 1) {
    const r = ch.Rb * (1 - (2 * i) / nCap);
    headProfile.push({ x: axisX - r, y: bandInnerY - ch.e - capZ(Math.abs(r)) });
  }
  if (ch.e > 0.3) headProfile.push({ x: axisX + ch.Rb, y: bandInnerY - ch.e });
  for (let i = 0; i <= nBand; i += 1) {
    const r = ch.Rb + ((R - ch.Rb) * i) / nBand;
    headProfile.push({ x: axisX + r, y: headYAtR(r) });
  }

  // ── окно и канал выпуска (как в getPassThroughOpenings) ──
  const rightSpurW = Math.max(0, g.rightSpurW ?? 80);
  const rightSpurH = Math.max(6, Math.min(boreH - 8, g.rightSpurH ?? 32));
  const rightSpurHalfH = rightSpurH * 0.5;
  const minOff = rightSpurHalfH + 2;
  const maxOff = Math.max(minOff, boreH - rightSpurHalfH - 2);
  const rightSpurOffsetY = Math.min(maxOff, Math.max(minOff, g.rightSpurOffsetY ?? 72));
  const rightSpurCenterY = boreY + rightSpurOffsetY;
  const exTop = Math.round(rightSpurCenterY - rightSpurHalfH);
  const exBottom = Math.round(rightSpurCenterY + rightSpurHalfH);
  const flare = GeometrySharedConfig.getExhaustDuctFlareSplitPx(exBottom - exTop, g.exhaustFlare);
  const outerX = rightWallX + rightSpurW;
  const kneeX = rightWallX + rightSpurW * GeometrySharedConfig.EXHAUST_DUCT.kneeFrac;

  const mainChordPx = getExhaustMainChordPx(boreW);
  const alpha = Math.asin(Math.min(0.98, mainChordPx / (2 * R)));
  const Rmm = R * mmPx;
  const A = EXHAUST_PORT_SPEC.aux;
  const auxStart = alpha + A.bridgeMm / Rmm;
  const auxArc = A.widthMm / Rmm;
  const auxAz = auxStart + 0.5 * auxArc;
  const auxTop = exTop + A.dropMm / mmPx;
  const aux = {
    azDeg: (auxAz * 180) / Math.PI,
    endAzDeg: ((auxStart + auxArc) * 180) / Math.PI,
    x: axisX + R * Math.cos(auxAz),
    halfW: 0.5 * (A.widthMm / mmPx) * Math.sin(auxAz),
    top: auxTop,
    bottom: auxTop + A.heightFrac * (exBottom - exTop),
    widthMm: A.widthMm,
    cornerPx: A.cornerMm / mmPx
  };
  const exhaust = {
    top: exTop,
    bottom: exBottom,
    outTop: exTop - flare.up,
    outBottom: exBottom + flare.down,
    outerX,
    kneeX,
    mainChordPx,
    alpha,
    alphaDeg: (alpha * 180) / Math.PI,
    winX0: axisX + R * Math.cos(alpha),
    cornerPx: EXHAUST_PORT_SPEC.cornerMm / mmPx,
    aux,
    endAzDeg: aux.endAzDeg
  };

  return {
    mmPx, boreX, boreY, boreW, boreH, R, axisX, rightWallX, baseY, tdcY,
    chamber: ch, crownHeightPx: ch.hc, bandInnerY, apexY, jointY, headProfile,
    headYAtX: (x) => headYAtR(Math.abs(x - axisX)),
    exhaust
  };
}

function getCylinderSectionGeom() {
  const g = engineGeom;
  const key = [
    g.cylinderX, g.cylinderY, g.cylinderW, g.cylinderH, g.pistonMinY, g.rightSpurW, g.rightSpurH,
    g.rightSpurOffsetY, g.exhaustFlare, typeof REG.gasModel !== "undefined" ? REG.gasModel.mPerPx : 0
  ].join("|");
  if (key !== sectionCache.key || !sectionCache.geom) {
    sectionCache.geom = buildSectionGeom();
    sectionCache.key = key;
  }
  return sectionCache.geom;
}

/** Верх днища поршня (выпуклый купол) над точкой x, когда кромка днища на pistonY. */
function getPistonCrownTopY(x, pistonY) {
  const s = getCylinderSectionGeom();
  const r = Math.min(s.R, Math.abs(x - s.axisX));
  return pistonY - s.crownHeightPx * (1 - (r * r) / (s.R * s.R));
}

/** Трассировка потолка камеры в текущий путь (слева направо, без moveTo). */
function traceHeadProfile(target, fromLeft = true) {
  const pts = getCylinderSectionGeom().headProfile;
  if (fromLeft) for (const p of pts) target.lineTo(p.x, p.y);
  else for (let i = pts.length - 1; i >= 0; i -= 1) target.lineTo(pts[i].x, pts[i].y);
}

// ───────────────────── площадь окна выпуска ─────────────────────

/** Сколько площади «съедают» два скруглённых угла радиуса rc на глубине d от кромки (d ≤ rc). */
function roundedCornerLoss(rc, d) {
  if (rc <= 0 || d <= 0) return 0;
  const dd = Math.min(rc, d);
  const F = (u) => 0.5 * (u * Math.sqrt(Math.max(0, rc * rc - u * u)) + rc * rc * Math.asin(Math.max(-1, Math.min(1, u / rc))));
  // ∫₀^dd (rc − √(rc² − (rc − y)²)) dy, на оба угла.
  return 2 * (rc * dd - (F(rc) - F(rc - dd)));
}

/** Открытая площадь окна ширины w, высоты H со скруглёнными углами rc, открытого на глубину h. */
function roundedWindowOpenArea(w, H, rc, h) {
  if (h <= 0 || w <= 0 || H <= 0) return 0;
  const hh = Math.min(H, h);
  const r = Math.max(0, Math.min(rc, 0.5 * w, 0.5 * H));
  let area = w * hh - roundedCornerLoss(r, hh);
  if (hh > H - r) area -= roundedCornerLoss(r, r) - roundedCornerLoss(r, H - hh);
  return Math.max(0, area);
}

/**
 * Параметры окон выпуска для газовой модели, м: главное окно (ширина по хорде, высота, углы)
 * и два дополнительных. Верх/низ — в px разреза (сравниваются с kin.y).
 */
function getExhaustWindowSpec(mPerPx) {
  const s = getCylinderSectionGeom();
  const ex = s.exhaust;
  return {
    top: ex.top,
    bottom: ex.bottom,
    wMain: ex.mainChordPx * mPerPx,
    rcMain: ex.cornerPx * mPerPx,
    auxTop: ex.aux.top,
    auxBottom: ex.aux.bottom,
    wAux: ex.aux.widthMm * 1e-3,
    rcAux: ex.aux.cornerPx * mPerPx,
    auxCount: 2
  };
}

/** Открытая поршнем площадь всех окон выпуска, м², при кромке днища на pistonY (px). */
function getExhaustOpenAreaM2(spec, pistonY, mPerPx) {
  const H = (spec.bottom - spec.top) * mPerPx;
  const h = (pistonY - spec.top) * mPerPx;
  let a = roundedWindowOpenArea(spec.wMain, H, spec.rcMain, h);
  if (spec.auxCount > 0) {
    const Ha = (spec.auxBottom - spec.auxTop) * mPerPx;
    const ha = (pistonY - spec.auxTop) * mPerPx;
    a += spec.auxCount * roundedWindowOpenArea(spec.wAux, Ha, spec.rcAux, ha);
  }
  return a;
}

export { CHAMBER_SPEC, EXHAUST_PORT_SPEC, buildSectionGeom, chamberVolumePx3, getCylinderSectionGeom, getExhaustMainChordPx, getExhaustOpenAreaM2, getExhaustWindowSpec, getPistonCrownTopY, getSectionMmPerPx, roundedCornerLoss, roundedWindowOpenArea, sectionCache, solveChamber, traceHeadProfile };
