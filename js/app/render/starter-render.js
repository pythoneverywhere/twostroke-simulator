import { REG } from "../../engine-core/registry.ts";
import { ctx, getKickStarterPivotPosition } from "../core.js";
import { electricStarter } from "../../engine-core/two-stroke/electric-starter.js";
import { drawBoltHead } from "./engine-body-render.js";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { gasModel } from "../../engine-core/two-stroke/gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
REG.drawElectricStarterMotor = drawElectricStarterMotor;

/**
 * Мотор электростартера на сцене (вместо кикстартера). Ось мотора поперёк мотоцикла, поэтому
 * видно его торец: фланец с двумя ушами крепления, стальной стакан, вскрытая задняя крышка —
 * внутри коллектор якоря (12 пластин) с двумя щётками, сверху клемма с красным колпачком и
 * силовым проводом. Коллектор крутится с физическими оборотами якоря (на 13 000 об/мин —
 * размыт, как на видео), щётки искрят под током, корпус темнеет-краснеет от нагрева якоря.
 */
function drawElectricStarterMotor() {
  const s = electricStarter;
  const pos = getElectricStarterPosition();
  const k = pos.k;
  const R = 19 * k; // стакан Ø38 мм
  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Силовой провод от клеммы — назад, к АКБ под сиденьем.
  const termX = -R * 0.15;
  const termY = -R * 1.12;
  ctx.beginPath();
  ctx.moveTo(termX, termY);
  // Полная модель — назад (влево, к АКБ под сиденьем); упрощённая — наружу вправо-вниз, мимо картера.
  const cd = pos.cableDir || -1;
  if (cd < 0) ctx.bezierCurveTo(termX - R * 0.4, termY - R * 1.1, -R * 1.9, -R * 1.4, -R * 3.2, -R * 1.0);
  else ctx.bezierCurveTo(termX + R * 0.3, termY - R * 1.2, R * 2.0, -R * 1.2, R * 2.4, R * 1.6);
  ctx.strokeStyle = "#0d0f12";
  ctx.lineWidth = 4.2 * k;
  ctx.stroke();
  ctx.strokeStyle = s.relay ? "#c62d22" : "#8f1f18";
  ctx.lineWidth = 3 * k;
  ctx.stroke();

  // Фланец крепления с двумя ушами (болты в картер).
  const earA = -0.35;
  const earD = R * 1.45;
  const ears = [earA, earA + Math.PI].map((a) => ({ x: Math.cos(a) * earD, y: Math.sin(a) * earD }));
  ctx.beginPath();
  for (const e of ears) {
    ctx.moveTo(e.x + 6 * k, e.y);
    ctx.arc(e.x, e.y, 6 * k, 0, Math.PI * 2);
  }
  ctx.fillStyle = "#7d8794";
  ctx.fill();
  ctx.save();
  ctx.rotate(earA);
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(-earD, -6 * k, earD * 2, 12 * k, 6 * k) : ctx.rect(-earD, -6 * k, earD * 2, 12 * k);
  ctx.fillStyle = "#7d8794";
  ctx.fill();
  ctx.strokeStyle = "rgba(10, 13, 18, 0.75)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  for (const e of ears) {
    if (typeof drawBoltHead === "function") drawBoltHead(e.x, e.y, 3.6 * k);
    else {
      ctx.beginPath();
      ctx.arc(e.x, e.y, 3.6 * k, 0, Math.PI * 2);
      ctx.fillStyle = "#b9c3cf";
      ctx.fill();
    }
  }

  // Стальной стакан: чёрная окраска, нагрев якоря слегка проступает.
  const hot = clamp01((s.tempK - 323) / 180);
  const body = ctx.createRadialGradient(-R * 0.35, -R * 0.4, R * 0.1, 0, 0, R);
  body.addColorStop(0, `rgb(${70 + hot * 60}, ${74 - hot * 10}, ${82 - hot * 20})`);
  body.addColorStop(0.7, `rgb(${30 + hot * 40}, ${32}, ${37})`);
  body.addColorStop(1, "#0e1014");
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.strokeStyle = "#07080a";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Клемма с колпачком.
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(termX - 4 * k, termY - 2 * k, 8 * k, 9 * k, 2 * k) : ctx.rect(termX - 4 * k, termY - 2 * k, 8 * k, 9 * k);
  ctx.fillStyle = "#b3241b";
  ctx.fill();
  ctx.strokeStyle = "#3b0b07";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Задняя крышка (алюминий) с вырезом — внутри коллектор и щётки.
  const Rc = R * 0.78;
  ctx.beginPath();
  ctx.arc(0, 0, Rc, 0, Math.PI * 2);
  const cap = ctx.createLinearGradient(0, -Rc, 0, Rc);
  cap.addColorStop(0, "#c9d1db");
  cap.addColorStop(1, "#7f8996");
  ctx.fillStyle = cap;
  ctx.fill();
  ctx.strokeStyle = "rgba(10, 13, 18, 0.7)";
  ctx.lineWidth = 1;
  ctx.stroke();
  // Винты крышки.
  for (const a of [Math.PI * 0.25, Math.PI * 1.25]) {
    ctx.beginPath();
    ctx.arc(Math.cos(a) * Rc * 0.82, Math.sin(a) * Rc * 0.82, 1.6 * k, 0, Math.PI * 2);
    ctx.fillStyle = "#4a525d";
    ctx.fill();
  }
  const Rw = Rc * 0.66; // окно
  ctx.beginPath();
  ctx.arc(0, 0, Rw, 0, Math.PI * 2);
  ctx.fillStyle = "#121419";
  ctx.fill();

  // Коллектор: 12 медных пластин. Быстрое вращение — размытое кольцо.
  const Rk = Rw * 0.62;
  const fps = 60;
  const revPerFrame = s.omegaM / (2 * Math.PI) / fps;
  const blur = clamp01((revPerFrame - 0.04) / 0.12);
  if (blur < 1) {
    ctx.save();
    ctx.globalAlpha = 1 - blur;
    for (let i = 0; i < 12; i += 1) {
      const a0 = s.angleM + (i / 12) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / 12 - 0.09;
      ctx.beginPath();
      ctx.arc(0, 0, Rk, a0, a1);
      ctx.arc(0, 0, Rk * 0.55, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? "#c77a3a" : "#b86c30";
      ctx.fill();
    }
    ctx.restore();
  }
  if (blur > 0) {
    ctx.save();
    ctx.globalAlpha = blur;
    ctx.beginPath();
    ctx.arc(0, 0, Rk, 0, Math.PI * 2);
    ctx.arc(0, 0, Rk * 0.55, 0, Math.PI * 2, true);
    const cu = ctx.createRadialGradient(0, 0, Rk * 0.55, 0, 0, Rk);
    cu.addColorStop(0, "#9c5a28");
    cu.addColorStop(0.6, "#c98448");
    cu.addColorStop(1, "#8a4e22");
    ctx.fillStyle = cu;
    ctx.fill("evenodd");
    ctx.restore();
  }
  // Вал якоря.
  ctx.beginPath();
  ctx.arc(0, 0, Rk * 0.42, 0, Math.PI * 2);
  ctx.fillStyle = "#aab4c0";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(s.angleM) * Rk * 0.4, Math.sin(s.angleM) * Rk * 0.4);
  ctx.strokeStyle = blur > 0.5 ? "rgba(40, 46, 56, 0.25)" : "#3a414b";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Щётки (графит) в держателях слева и справа, искрят под током.
  const iN = clamp01(s.current / 180);
  for (const dir of [-1, 1]) {
    const bx = dir * (Rk + 3.2 * k);
    ctx.beginPath();
    ctx.rect(bx - 3.2 * k, -2.6 * k, 6.4 * k, 5.2 * k);
    ctx.fillStyle = "#2b2d31";
    ctx.fill();
    ctx.strokeStyle = "#8a93a0";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    if (s.current > 3 && s.omegaM > 5) {
      const n = 1 + Math.floor(iN * 4);
      for (let j = 0; j < n; j += 1) {
        const sx = dir * Rk + (Math.random() - 0.5) * 2 * k;
        const sy = (Math.random() - 0.5) * 4 * k;
        ctx.beginPath();
        ctx.arc(sx, sy, (0.5 + Math.random() * 0.9) * k, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(150, 200, 255, ${0.35 + 0.5 * iN})`;
        ctx.fill();
      }
    }
  }
  // Ток через мотор — лёгкое свечение окна.
  if (s.current > 3) {
    ctx.beginPath();
    ctx.arc(0, 0, Rw, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 200, 80, ${0.15 + 0.4 * iN})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.restore();
}

/** Мотор стартера на сцене стоит на месте вала кикстартера. */
function getElectricStarterPosition() {
  const full = typeof REG.isFullDrivetrainActive === "function" && REG.isFullDrivetrainActive();
  if (full) {
    const kg = REG.getFullKickGeom();
    return { x: kg.pivot.x, y: kg.pivot.y, k: REG.getTransmissionLayout().k, cableDir: -1 };
  }
  const p = getKickStarterPivotPosition();
  const k = 1 / Math.max(1e-6, (gasModel.mPerPx || 0.00035) * 1000);
  return { x: p.x - 6, y: p.y - 2, k, cableDir: 1 };
}

export { drawElectricStarterMotor, getElectricStarterPosition };
