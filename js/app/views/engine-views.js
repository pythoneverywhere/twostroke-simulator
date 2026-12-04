import { REG } from "../../engine-core/registry.ts";
import { canvas, ctx, getWorldFromClient, isMobileDevice } from "../core.js";
import { drivetrain, getClutchEngagement } from "../../engine-core/two-stroke/drivetrain.js";
import { GEARBOX_CENTER_MM, GEAR_TEETH, GROUP_NAMES, PRIMARY, SHAFTS, getYz125Layout } from "../../engine-core/layout/yz125-layout.ts";

/**
 * Ракурсы мотора (технический рисунок): справа, слева, сверху, снизу, спереди, сзади и
 * развёртка КПП. Всё строится проекцией одной компоновки в миллиметрах
 * (engine-core/layout/yz125-layout.ts), поэтому ракурсы не расходятся между собой.
 *
 * Детали — выдавленные контуры, диски на валах и трубы; в ракурсе они рисуются от дальних к
 * ближним (алгоритм художника по ближней грани). Валы крутятся вместе с физикой: коленвал —
 * по углу кадра, первичный и вторичный валы, барабан — по drivetrain.
 *
 * «Разрез» — прежняя сцена с газом и разборкой; остальные ракурсы рисуются вместо неё.
 * Клавиши 1–8 — ракурсы, X — «рентген» (наружные детали прозрачные).
 */

REG.isAltEngineView = isAltEngineView;

const VIEW_STORAGE_KEY = "twostroke.engine-views.v1";
const DEG = Math.PI / 180;

const VIEWS = [
  { id: "section", key: "1", short: "Разрез", title: "Разрез по цилиндру" },
  { id: "right", key: "2", short: "Справа", title: "Вид справа (сторона сцепления)" },
  { id: "left", key: "3", short: "Слева", title: "Вид слева (сторона магнето и звезды)" },
  { id: "top", key: "4", short: "Сверху", title: "Вид сверху (перёд — вправо)" },
  { id: "bottom", key: "5", short: "Снизу", title: "Вид снизу (перёд — вправо)" },
  { id: "front", key: "6", short: "Спереди", title: "Вид спереди" },
  { id: "rear", key: "7", short: "Сзади", title: "Вид сзади" },
  { id: "gearbox", key: "8", short: "КПП", title: "Развёртка КПП: валы в одной плоскости" }
];
const VIEW_BY_ID = Object.fromEntries(VIEWS.map((v) => [v.id, v]));

const views = {
  current: "section",
  xray: false,
  anim: null,        // { from, to, t0 }
  hits: [],          // [{ path, part }] — для подсказки под курсором, в координатах холста
  hover: null,
  pointer: null,
  bar: null,
  tip: null,
  fit: null,
  zoom: 1,
  pan: { x: 0, y: 0 },  // сдвиг рисунка, px экрана
  drag: null
};

try {
  const saved = JSON.parse(localStorage.getItem(VIEW_STORAGE_KEY) || "null");
  if (saved && VIEW_BY_ID[saved.view] && window.ENGINE_KIND !== "4t") views.current = saved.view;
  if (saved && saved.xray) views.xray = true;
} catch { /* хранилище недоступно */ }

function saveViews() {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({ view: views.current, xray: views.xray }));
  } catch { /* хранилище недоступно */ }
}

function isAltEngineView() {
  if (window.ENGINE_KIND === "4t") return false;
  // Ракурсы — только на экранах, где они включены (верстак, ui/main.ts); на стенде всегда живой разрез.
  if (typeof REG.screenAllows === "function" && !REG.screenAllows("views")) return false;
  if (typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive()) return false;
  return views.current !== "section" || Boolean(views.anim && views.anim.from !== "section");
}

function setEngineView(id) {
  if (!VIEW_BY_ID[id] || id === views.current) return;
  views.anim = { from: views.current, to: id, t0: performance.now() };
  views.current = id;
  views.hover = null;
  saveViews();
  updateViewBar();
}

function toggleXray() {
  views.xray = !views.xray;
  saveViews();
  updateViewBar();
}

// ───────────────────────── проекции ─────────────────────────

/** (x, y, z) мм → (u, v) на рисунке и глубина d (больше — ближе к зрителю). */
const PROJ = {
  right: (x, y, z) => [x, y, z],
  left: (x, y, z) => [-x, y, -z],
  top: (x, y, z) => [x, z, -y],
  bottom: (x, y, z) => [x, -z, y],
  front: (x, y, z) => [-z, y, x],
  rear: (x, y, z) => [z, y, -x]
};
const SIDE_VIEWS = new Set(["right", "left"]);

/** Угол поворота вала для рисунка, рад. */
function getShaftAngle(shaft, crankRad) {
  switch (shaft) {
    case "crank":
      return crankRad;
    case "main":
      return drivetrain.hubAngle || 0;
    case "counter":
      return drivetrain.counterAngle || 0;
    case "drum":
      return drivetrain.drumAngle || 0;
    case "pump":
      return -crankRad * (14 / 18);
    default:
      return 0;
  }
}

// ───────────────────────── цвета ─────────────────────────

const MAT_RGB = {
  alu: [195, 202, 211],
  aluDark: [160, 169, 181],
  machined: [218, 223, 229],
  steel: [140, 152, 168],
  gear: [170, 180, 192],
  gearActive: [230, 186, 82],
  brass: [201, 164, 90],
  rubber: [48, 52, 59],
  plastic: [86, 94, 108],
  pipe: [120, 128, 140],
  chain: [70, 75, 84],
  fiber: [140, 106, 62],
  magnet: [104, 114, 132],
  coolant: [58, 123, 213]
};
const OUTLINE = "rgba(14, 18, 26, 0.92)";

function matColor(mat, shade) {
  const c = MAT_RGB[mat] || MAT_RGB.steel;
  return `rgb(${Math.round(c[0] * shade)}, ${Math.round(c[1] * shade)}, ${Math.round(c[2] * shade)})`;
}

// ───────────────────────── видимость ─────────────────────────

function isPartPresent(part) {
  if (!part.asm) return true;
  return typeof REG.isAssemblyPartInPlace !== "function" || REG.isAssemblyPartInPlace(part.asm);
}

function getPartMat(part) {
  if (part.kind === "disc" && part.gear && part.gear === drivetrain.gear && drivetrain.shiftTimer <= 0) return "gearActive";
  return part.mat;
}

// ───────────────────────── построение рисунка ─────────────────────────

/** Контур диска в плоскости x–y: окружность или шестерня с зубьями, повёрнутая на угол a. */
function discOutlinePts(cx, cy, part, a) {
  const pts = [];
  if (part.teeth && part.module) {
    const n = part.teeth;
    const tip = part.r;
    const root = Math.max(part.r - 2.25 * part.module, part.r * 0.6);
    const step = (Math.PI * 2) / n;
    for (let i = 0; i < n; i += 1) {
      const b = a + i * step;
      pts.push([cx + Math.cos(b) * root, cy + Math.sin(b) * root]);
      pts.push([cx + Math.cos(b + step * 0.22) * tip, cy + Math.sin(b + step * 0.22) * tip]);
      pts.push([cx + Math.cos(b + step * 0.5) * tip, cy + Math.sin(b + step * 0.5) * tip]);
      pts.push([cx + Math.cos(b + step * 0.72) * root, cy + Math.sin(b + step * 0.72) * root]);
    }
    return pts;
  }
  const n = Math.max(24, Math.min(72, Math.round(part.r * 1.2)));
  for (let i = 0; i < n; i += 1) {
    const b = (i / n) * Math.PI * 2;
    pts.push([cx + Math.cos(b) * part.r, cy + Math.sin(b) * part.r]);
  }
  return pts;
}

/**
 * Детали ракурса: { part, depth, shapes: [{ pts, holes }], deco } в координатах (u, v) мм.
 * depth — глубина ближней грани (по ней сортировка).
 */
function buildDrawables(view, crankRad) {
  const P = PROJ[view];
  const side = SIDE_VIEWS.has(view);
  const out = [];
  for (const part of getYz125Layout()) {
    if (!isPartPresent(part)) continue;
    if (part.kind === "prism") {
      if (side) {
        const pts = part.poly.map(([x, y]) => P(x, y, 0));
        const depth = Math.max(P(0, 0, part.z0)[2], P(0, 0, part.z1)[2]);
        const holes = (part.holes || []).map((h) => {
          const [u, v] = P(h.x, h.y, 0);
          return { u, v, r: h.r };
        });
        out.push({ part, depth, far: Math.min(P(0, 0, part.z0)[2], P(0, 0, part.z1)[2]), shapes: [{ pts: pts.map((p) => [p[0], p[1]]), holes }] });
      } else {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const [x, y] of part.poly) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        out.push(boxDrawable(P, part, x0, x1, y0, y1, part.z0, part.z1));
      }
    } else if (part.kind === "disc") {
      const s = part.at || SHAFTS[part.shaft];
      const a = part.at ? 0 : getShaftAngle(part.shaft, crankRad);
      if (side) {
        const pts = discOutlinePts(s.x, s.y, part, a).map(([x, y]) => {
          const p = P(x, y, 0);
          return [p[0], p[1]];
        });
        const [cu, cv] = P(s.x, s.y, 0);
        const depth = Math.max(P(0, 0, part.z0)[2], P(0, 0, part.z1)[2]);
        const far = Math.min(P(0, 0, part.z0)[2], P(0, 0, part.z1)[2]);
        const holes = part.rIn ? [{ u: cu, v: cv, r: part.rIn }] : [];
        out.push({ part, depth, far, shapes: [{ pts, holes }], deco: { kind: "discFace", cu, cv, r: part.r, rIn: part.rIn || 0, spokes: part.spokes || 0, a: view === "left" ? -a : a, teeth: part.teeth } });
      } else {
        const d = boxDrawable(P, part, s.x - part.r, s.x + part.r, s.y - part.r, s.y + part.r, part.z0, part.z1);
        if (part.teeth) d.deco = { kind: "teethStripes", part, shaftAngle: a, s, P };
        out.push(d);
      }
    } else if (part.kind === "tube") {
      out.push(...tubeDrawables(P, part));
    }
  }
  out.sort((a, b) => a.depth - b.depth || a.far - b.far);
  return out;
}

/**
 * Труба — гладкая лента: нормали в вершинах усреднены, поэтому соседние участки стыкуются без
 * швов. Каждый участок — отдельная деталь со своей глубиной (труба огибает мотор: где-то
 * впереди него, где-то за ним); обводятся только боковые кромки, торцы — на концах трубы.
 */
/** Сглаживание ломаной трубы (Катмулл — Ром): изгибы — дугами, а не углами. */
function smoothTubePts(pts, sub = 5) {
  if (pts.length < 3) return pts;
  const out = [];
  for (let i = 0; i + 1 < pts.length; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < sub; k += 1) {
      const t = k / sub;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push(p1.map((_, j) => 0.5 * ((2 * p1[j]) + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function tubeDrawables(P, part) {
  const pr = smoothTubePts(part.pts).map(([x, y, z, r]) => {
    const q = P(x, y, z);
    return { u: q[0], v: q[1], d: q[2], r };
  });
  const n = pr.length;
  const segN = [];
  for (let i = 0; i + 1 < n; i += 1) {
    const du = pr[i + 1].u - pr[i].u;
    const dv = pr[i + 1].v - pr[i].v;
    const len = Math.hypot(du, dv);
    segN.push(len > 1e-6 ? [-dv / len, du / len] : null);
  }
  // Вырожденные участки (труба идёт на зрителя) берут нормаль соседа.
  for (let i = 0; i < segN.length; i += 1) if (!segN[i]) segN[i] = segN[i - 1] || segN.find(Boolean) || [0, 1];
  const vn = pr.map((_, i) => {
    const a = segN[Math.max(0, i - 1)];
    const b = segN[Math.min(segN.length - 1, i)];
    let nu = a[0] + b[0];
    let nv = a[1] + b[1];
    const l = Math.hypot(nu, nv);
    if (l < 1e-6) return { nu: b[0], nv: b[1], k: 1 };
    nu /= l;
    nv /= l;
    // Митра: на изгибе лента не сужается (с ограничением на острых углах).
    const cos = nu * b[0] + nv * b[1];
    return { nu, nv, k: Math.min(1.6, 1 / Math.max(0.3, cos)) };
  });
  const out = [];
  for (let i = 0; i + 1 < n; i += 1) {
    const A = pr[i];
    const B = pr[i + 1];
    const na = vn[i];
    const nb = vn[i + 1];
    const ra = A.r * na.k;
    const rb = B.r * nb.k;
    const pts = [
      [A.u + na.nu * ra, A.v + na.nv * ra], [B.u + nb.nu * rb, B.v + nb.nv * rb],
      [B.u - nb.nu * rb, B.v - nb.nv * rb], [A.u - na.nu * ra, A.v - na.nv * ra]
    ];
    const caps = [];
    if (i === 0) caps.push({ u: A.u, v: A.v, r: A.r });
    if (i + 2 === n) caps.push({ u: B.u, v: B.v, r: B.r });
    out.push({
      part, depth: Math.max(A.d, B.d) + Math.max(A.r, B.r) * 0.5, far: Math.min(A.d, B.d) - Math.max(A.r, B.r),
      shapes: [{ pts, holes: [] }], tube: { caps, A, B, na, nb }
    });
  }
  return out;
}

/** Выдавленная деталь в виде сверху/снизу/спереди/сзади — прямоугольник проекции. */
function boxDrawable(P, part, x0, x1, y0, y1, z0, z1) {
  const corners = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) corners.push(P(x, y, z));
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, d0 = Infinity, d1 = -Infinity;
  for (const [u, v, d] of corners) {
    u0 = Math.min(u0, u); u1 = Math.max(u1, u);
    v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    d0 = Math.min(d0, d); d1 = Math.max(d1, d);
  }
  // Диски сверху/спереди — цилиндры: блик и тень по образующей.
  const round = part.kind === "disc";
  return { part, depth: d1, far: d0, shapes: [{ pts: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], holes: [] }], round, box: { u0, u1, v0, v1 } };
}

// ───────────────────────── отрисовка ─────────────────────────

function getViewport() {
  const top = isMobileDevice ? 200 : 96;
  const bottom = isMobileDevice ? 180 : 40;
  let left = 24;
  const panel = document.querySelector(".assembly-bar:not([hidden])");
  if (panel && !isMobileDevice) left = Math.max(left, panel.getBoundingClientRect().right + 16);
  const hud = document.querySelector(".stats-panel, #statsPanel");
  let right = window.innerWidth - 24;
  if (hud && !isMobileDevice) {
    const r = hud.getBoundingClientRect();
    if (r.width > 0 && r.top < window.innerHeight * 0.5) right = Math.min(right, r.left - 12);
  }
  const a = getWorldFromClient(left, top);
  const b = getWorldFromClient(Math.max(left + 200, right), Math.max(top + 200, window.innerHeight - bottom));
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y, pxPerClient: (b.x - a.x) / Math.max(1, Math.max(left + 200, right) - left) };
}

/** Общий масштаб для всех ракурсов (поворот не меняет размер мотора) и рамки каждого ракурса. */
function getFit(vp) {
  const key = `${Math.round(vp.x1 - vp.x0)}x${Math.round(vp.y1 - vp.y0)}`;
  if (views.fit && views.fit.key === key) return views.fit;
  const boxes = {};
  let scale = Infinity;
  for (const id of Object.keys(PROJ)) {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const d of buildDrawables(id, 0)) {
      if (d.part.id === "chain" || d.part.id === "chainLow") continue;
      for (const s of d.shapes) for (const [u, v] of s.pts) {
        u0 = Math.min(u0, u); u1 = Math.max(u1, u);
        v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
    }
    boxes[id] = { u0, u1, v0, v1 };
    scale = Math.min(scale, (vp.x1 - vp.x0) / (u1 - u0), (vp.y1 - vp.y0 - 40 * vp.pxPerClient) / (v1 - v0));
  }
  views.fit = { key, boxes, scale: scale * 0.92 };
  return views.fit;
}

function traceShape(shape, T) {
  const pts = shape.pts;
  ctx.moveTo(T.x(pts[0][0]), T.y(pts[0][1]));
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(T.x(pts[i][0]), T.y(pts[i][1]));
  ctx.closePath();
  for (const h of shape.holes) {
    ctx.moveTo(T.x(h.u) + h.r * T.s, T.y(h.v));
    ctx.arc(T.x(h.u), T.y(h.v), h.r * T.s, 0, Math.PI * 2, true);
  }
}

function shapePath(d, T) {
  const path = new Path2D();
  for (const shape of d.shapes) {
    const pts = shape.pts;
    path.moveTo(T.x(pts[0][0]), T.y(pts[0][1]));
    for (let i = 1; i < pts.length; i += 1) path.lineTo(T.x(pts[i][0]), T.y(pts[i][1]));
    path.closePath();
  }
  for (const c of d.tube ? d.tube.caps : []) {
    path.moveTo(T.x(c.u) + c.r * T.s, T.y(c.v));
    path.arc(T.x(c.u), T.y(c.v), c.r * T.s, 0, Math.PI * 2);
  }
  return path;
}

function drawTube(d, T, shade, ghost, hover) {
  const { caps, A, B, na, nb } = d.tube;
  const mat = getPartMat(d.part);
  const fill = ghost ? "rgba(170, 196, 230, 0.08)" : matColor(mat, hover ? Math.min(1.15, shade * 1.12) : shade);
  const q = d.shapes[0].pts.map(([u, v]) => [T.x(u), T.y(v)]);
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  q.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  for (const c of caps) {
    ctx.moveTo(T.x(c.u) + c.r * T.s, T.y(c.v));
    ctx.arc(T.x(c.u), T.y(c.v), c.r * T.s, 0, Math.PI * 2);
  }
  ctx.fill("nonzero");
  // Перекрыть волосяную щель между участками.
  ctx.strokeStyle = fill;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(q[1][0], q[1][1]);
  ctx.lineTo(q[2][0], q[2][1]);
  ctx.moveTo(q[3][0], q[3][1]);
  ctx.lineTo(q[0][0], q[0][1]);
  ctx.stroke();
  if (!ghost) {
    // Блик вдоль трубы — объём без светотени.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = Math.max(1, Math.min(A.r, B.r) * 0.35 * T.s);
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(T.x(A.u + na.nu * A.r * 0.38), T.y(A.v + na.nv * A.r * 0.38));
    ctx.lineTo(T.x(B.u + nb.nu * B.r * 0.38), T.y(B.v + nb.nv * B.r * 0.38));
    ctx.stroke();
  }
  ctx.strokeStyle = ghost ? "rgba(170, 196, 230, 0.5)" : hover ? "rgba(255, 214, 120, 0.95)" : OUTLINE;
  ctx.lineWidth = hover ? 2 : 1.1;
  if (ghost) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(q[0][0], q[0][1]);
  ctx.lineTo(q[1][0], q[1][1]);
  ctx.moveTo(q[2][0], q[2][1]);
  ctx.lineTo(q[3][0], q[3][1]);
  for (const c of caps) {
    ctx.moveTo(T.x(c.u) + c.r * T.s, T.y(c.v));
    ctx.arc(T.x(c.u), T.y(c.v), c.r * T.s, 0, Math.PI * 2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawDrawable(d, T, dmin, dmax) {
  const part = d.part;
  const ghost = views.xray && part.outer;
  const shade = 0.74 + 0.26 * ((d.depth - dmin) / Math.max(1, dmax - dmin));
  const mat = getPartMat(part);
  const hover = views.hover === part.id;
  if (d.tube) {
    drawTube(d, T, shade, ghost, hover);
    return;
  }
  ctx.save();
  ctx.beginPath();
  for (const s of d.shapes) traceShape(s, T);
  if (ghost) {
    ctx.fillStyle = matColor(mat, shade).replace("rgb", "rgba").replace(")", ", 0.12)");
    ctx.fill("evenodd");
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "rgba(170, 196, 230, 0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.fillStyle = matColor(mat, hover ? Math.min(1.15, shade * 1.12) : shade);
  ctx.fill("evenodd");
  if (d.round && d.box) {
    // Цилиндрическая деталь в профиль: блик посередине образующей.
    const b = d.box;
    // Образующая идёт вдоль оси вала: блик — поперёк неё.
    const gr2 = isRoundAxisAlongU(d) ? ctx.createLinearGradient(T.x(b.u0), T.y(b.v0), T.x(b.u1), T.y(b.v0)) : ctx.createLinearGradient(T.x(b.u0), T.y(b.v0), T.x(b.u0), T.y(b.v1));
    gr2.addColorStop(0, "rgba(0, 0, 0, 0.28)");
    gr2.addColorStop(0.42, "rgba(255, 255, 255, 0.16)");
    gr2.addColorStop(1, "rgba(0, 0, 0, 0.34)");
    ctx.fillStyle = gr2;
    ctx.fill("evenodd");
  }
  if (part.kind === "prism") drawPrismFace(d, T, mat);
  ctx.lineJoin = "round";
  ctx.strokeStyle = hover ? "rgba(255, 214, 120, 0.95)" : OUTLINE;
  ctx.lineWidth = hover ? 2 : 1.1;
  ctx.stroke();
  if (d.deco) drawDeco(d, T, shade);
  ctx.restore();
}

/**
 * Лицо выдавленной детали: у литья — светлая фаска по кромке, у радиатора — соты (вертикальные
 * трубки и рёбра). Путь детали уже задан в ctx.
 */
function drawPrismFace(d, T, mat) {
  ctx.save();
  ctx.clip("evenodd");
  if (mat === "coolant") {
    const b = d.shapes[0].pts;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of b) {
      u0 = Math.min(u0, u); u1 = Math.max(u1, u);
      v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    ctx.fillStyle = "rgba(20, 26, 34, 0.55)";
    ctx.fillRect(T.x(u0), T.y(v0), (u1 - u0) * T.s, (v1 - v0) * T.s);
    // Штриховка — отдельными Path2D: текущий путь ctx (контур детали) нужен для обводки.
    const step = Math.max(2.2, 3.2 * T.s);
    const tubes = new Path2D();
    for (let x = T.x(u0); x < T.x(u1); x += step) {
      tubes.moveTo(x, T.y(v0));
      tubes.lineTo(x, T.y(v1));
    }
    ctx.strokeStyle = "rgba(190, 200, 214, 0.32)";
    ctx.lineWidth = 0.8;
    ctx.stroke(tubes);
    const fins = new Path2D();
    for (let y = T.y(v0); y < T.y(v1); y += step * 2.5) {
      fins.moveTo(T.x(u0), y);
      fins.lineTo(T.x(u1), y);
    }
    ctx.strokeStyle = "rgba(190, 200, 214, 0.16)";
    ctx.stroke(fins);
  } else if (mat === "alu" || mat === "aluDark") {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.13)";
    ctx.lineWidth = Math.max(2, 5 * T.s);
    ctx.stroke();
  }
  ctx.restore();
}

/** У диска в виде сверху/спереди ось вала идёт вдоль z: вдоль u (сверху, снизу) или v? */
function isRoundAxisAlongU(d) {
  const b = d.box;
  const zLen = d.part.z1 - d.part.z0;
  // Ось вала — та сторона прямоугольника, что равна толщине диска по z.
  return Math.abs((b.v1 - b.v0) - zLen) < Math.abs((b.u1 - b.u0) - zLen);
}

function drawDeco(d, T, shade) {
  const deco = d.deco;
  if (deco.kind === "discFace") {
    const cx = T.x(deco.cu);
    const cy = T.y(deco.cv);
    const r = deco.r * T.s;
    // Делительная окружность у шестерни и отверстия облегчения / тела качения подшипника.
    if (deco.teeth) {
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2, r - 2.6 * T.s * (d.part.module || 2)), 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(14, 18, 26, 0.35)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    if (deco.spokes > 0) {
      const rr = (deco.rIn * T.s + r) * 0.5;
      const hr = Math.max(1.5, (r - deco.rIn * T.s) * 0.16);
      ctx.fillStyle = matColor("plastic", shade * 0.6);
      for (let i = 0; i < deco.spokes; i += 1) {
        const a = deco.a + (i / deco.spokes) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, hr, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(14, 18, 26, 0.6)";
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    } else if (deco.spokes < 0) {
      // Подшипник: шарики между кольцами.
      const n = -deco.spokes;
      const rr = (deco.rIn * T.s + r) * 0.5;
      const br = Math.max(1, (r - deco.rIn * T.s) * 0.22);
      ctx.fillStyle = "rgba(230, 236, 244, 0.9)";
      for (let i = 0; i < n; i += 1) {
        const a = deco.a * 0.4 + (i / n) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, br, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Шлицы/ось вала.
    if (deco.rIn > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, deco.rIn * T.s, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(14, 18, 26, 0.7)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
  } else if (deco.kind === "teethStripes") {
    // Зубья в профиль: полоски по образующей, бегут при вращении вала.
    const b = d.box;
    const alongU = isRoundAxisAlongU(d);
    const part = deco.part;
    const n = part.teeth;
    ctx.save();
    ctx.beginPath();
    ctx.rect(T.x(b.u0), T.y(b.v0), (b.u1 - b.u0) * T.s, (b.v1 - b.v0) * T.s);
    ctx.clip();
    ctx.strokeStyle = "rgba(14, 18, 26, 0.45)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const mid = alongU ? 0.5 * (b.u0 + b.u1) : 0.5 * (b.v0 + b.v1);
    for (let i = 0; i < n; i += 1) {
      const a = deco.shaftAngle + (i / n) * Math.PI * 2;
      if (Math.sin(a) <= 0) continue;
      const off = Math.cos(a) * part.r;
      if (alongU) {
        const u = mid + off;
        ctx.moveTo(T.x(u), T.y(b.v0));
        ctx.lineTo(T.x(u), T.y(b.v1));
      } else {
        const v = mid + off;
        ctx.moveTo(T.x(b.u0), T.y(v));
        ctx.lineTo(T.x(b.u1), T.y(v));
      }
    }
    ctx.stroke();
    ctx.restore();
  }
}

/** Перевод мм ракурса в координаты холста. */
function makeTransform(vp, box, scale, squeeze, axis) {
  scale *= views.zoom;
  const cx = 0.5 * (vp.x0 + vp.x1) + views.pan.x * vp.pxPerClient;
  const cy = 0.5 * (vp.y0 + vp.y1) + 14 * vp.pxPerClient + views.pan.y * vp.pxPerClient;
  const mu = 0.5 * (box.u0 + box.u1);
  const mv = 0.5 * (box.v0 + box.v1);
  const sx = scale * (axis === "u" ? squeeze : 1);
  const sy = scale * (axis === "v" ? squeeze : 1);
  return { s: scale, x: (u) => cx + (u - mu) * sx, y: (v) => cy + (v - mv) * sy };
}

function drawProjectedView(view, vp, crankRad, squeeze, axis) {
  const fit = getFit(vp);
  const T = makeTransform(vp, fit.boxes[view], fit.scale, squeeze, axis);
  // Рисунок сжимается при повороте: масштаб радиусов (отверстия, торцы) — по меньшей оси.
  T.s = fit.scale * views.zoom * Math.max(0.05, squeeze);
  const list = buildDrawables(view, crankRad);
  let dmin = Infinity, dmax = -Infinity;
  for (const d of list) {
    dmin = Math.min(dmin, d.depth);
    dmax = Math.max(dmax, d.depth);
  }
  const hits = [];
  for (const d of list) {
    drawDrawable(d, T, dmin, dmax);
    if (!(views.xray && d.part.outer)) hits.push({ path: shapePath(d, T), part: d.part });
  }
  if (squeeze > 0.98) views.hits = hits;
  drawViewAxes(view, vp, T);
}

/** Подпись сторон: куда «перёд» и «верх» у ракурса. */
function drawViewAxes(view, vp) {
  const k = vp.pxPerClient;
  const labels = {
    right: ["← зад", "перёд →"],
    left: ["← перёд", "зад →"],
    top: ["← зад   (левый бок — сверху)", "перёд →"],
    bottom: ["← зад   (правый бок — сверху)", "перёд →"],
    front: ["← правый бок", "левый бок →"],
    rear: ["← левый бок", "правый бок →"],
    gearbox: ["← левый бок (звезда)", "правый бок (сцепление) →"]
  }[view];
  if (!labels) return;
  ctx.save();
  ctx.font = `${Math.round(12 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  ctx.fillStyle = "rgba(170, 190, 215, 0.6)";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  ctx.fillText(labels[0], vp.x0, vp.y1);
  ctx.textAlign = "right";
  ctx.fillText(labels[1], vp.x1, vp.y1);
  ctx.restore();
}

// ───────────────────────── развёртка КПП ─────────────────────────

/**
 * Валы коленвала, первичный, вторичный и барабан разложены в одну плоскость (как на схеме
 * в мануале): по горизонтали — ось вала z, по вертикали — истинные межосевые расстояния.
 * Детали — в продольном разрезе, зубья бегут при вращении, включённая пара и путь момента
 * подсвечены.
 */
function drawGearboxDevelopment(vp, crankRad, squeeze) {
  const parts = getYz125Layout().filter((p) => p.kind === "disc" && ["crank", "main", "counter", "drum"].includes(p.shaft) && isPartPresent(p));
  const forks = getYz125Layout().filter((p) => p.group === "shift" && p.kind === "prism" && p.id.startsWith("fork"));
  const primaryC = Math.hypot(SHAFTS.main.x, SHAFTS.main.y);
  const drumC = Math.hypot(SHAFTS.drum.x - SHAFTS.counter.x, SHAFTS.drum.y - SHAFTS.counter.y);
  // Межосевые — истинные, кроме коленвала: щёки (Ø112) в развёртке легли бы на шестерни
  // первичного вала (в моторе их разделяет стенка картера), поэтому его ось поднята.
  const lineV = { crank: -Math.max(primaryC, 104), main: 0, counter: GEARBOX_CENTER_MM, drum: GEARBOX_CENTER_MM + drumC };
  const box = { u0: -110, u1: 128, v0: lineV.crank - 66, v1: lineV.drum + 52 };
  const scale = Math.min((vp.x1 - vp.x0) / (box.u1 - box.u0), (vp.y1 - vp.y0 - 40 * vp.pxPerClient) / (box.v1 - box.v0)) * 0.9;
  const T = makeTransform(vp, box, scale, squeeze, "u");
  T.s = scale * views.zoom;
  const k = vp.pxPerClient;
  const S = T.s;
  ctx.save();
  // Стенки картера в разрезе: штриховка, в них подшипники.
  const walls = [[-58, -44], [44, 58]];
  for (const [z0, z1] of walls) {
    const x = T.x(z0);
    const w = T.x(z1) - x;
    const y0 = T.y(lineV.crank - 62);
    const y1 = T.y(lineV.drum + 30);
    ctx.fillStyle = "rgba(150, 160, 174, 0.28)";
    ctx.fillRect(x, y0, w, y1 - y0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y0, w, y1 - y0);
    ctx.clip();
    ctx.strokeStyle = "rgba(190, 200, 214, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = y0 - w; t < y1; t += 7 * k) {
      ctx.moveTo(x, t + w);
      ctx.lineTo(x + w, t);
    }
    ctx.stroke();
    ctx.restore();
  }
  // Оси валов (штрихпунктир).
  ctx.setLineDash([12 * k, 4 * k, 2 * k, 4 * k]);
  ctx.strokeStyle = "rgba(200, 215, 235, 0.35)";
  ctx.lineWidth = 1;
  for (const v of Object.values(lineV)) {
    ctx.beginPath();
    ctx.moveTo(T.x(box.u0), T.y(v));
    ctx.lineTo(T.x(box.u1), T.y(v));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // Детали: от длинных валов к шестерням, чтобы шестерни ложились поверх вала.
  const sorted = parts.slice().sort((a, b) => (b.z1 - b.z0) - (a.z1 - a.z0));
  const hits = [];
  for (const p of sorted) {
    const v = lineV[p.shaft];
    const x0 = T.x(p.z0);
    const x1 = T.x(p.z1);
    const mat = getPartMat(p);
    const hover = views.hover === p.id;
    const path = new Path2D();
    if (p.rIn) {
      path.rect(x0, T.y(v - p.r), x1 - x0, (p.r - p.rIn) * S);
      path.rect(x0, T.y(v + p.rIn), x1 - x0, (p.r - p.rIn) * S);
    } else {
      path.rect(x0, T.y(v - p.r), x1 - x0, 2 * p.r * S);
    }
    ctx.fillStyle = matColor(mat, hover ? 1.08 : 0.95);
    ctx.fill(path);
    // Разрез металла — штриховка (кроме тонких дисков).
    if (x1 - x0 > 5) {
      ctx.save();
      ctx.clip(path);
      ctx.strokeStyle = "rgba(14, 18, 26, 0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y0 = T.y(v - p.r);
      const y1 = T.y(v + p.r);
      for (let t = y0 - (x1 - x0); t < y1; t += 5 * k) {
        ctx.moveTo(x0, t + (x1 - x0));
        ctx.lineTo(x1, t);
      }
      ctx.stroke();
      ctx.restore();
    }
    // Зубья на образующей бегут при вращении.
    if (p.teeth) {
      const a0 = getShaftAngle(p.shaft, crankRad);
      ctx.save();
      ctx.clip(path);
      ctx.strokeStyle = "rgba(14, 18, 26, 0.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < p.teeth; i += 1) {
        const a = a0 + (i / p.teeth) * Math.PI * 2;
        if (Math.sin(a) < 0.25) continue;
        const off = Math.cos(a);
        // У зубьев, видимых с образующей, — полоска у вершины (над и под осью).
        for (const sgn of [-1, 1]) {
          const yy = T.y(v + sgn * (p.r - (p.module || 2) * (1.2 - 0.6 * Math.abs(off))));
          ctx.moveTo(x0, yy);
          ctx.lineTo(x1, yy);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    // Кулачки подвижных шестерён — к соседней шестерне своей пары переключения.
    if (p.slider) {
      ctx.fillStyle = matColor(mat, 0.7);
      const dogH = Math.max(2, p.r * 0.35 * S);
      for (const side of [-1, 1]) {
        const x = side < 0 ? x0 - 2.2 * S : x1;
        ctx.fillRect(x, T.y(v - p.rIn - 5) , 2.2 * S, dogH * 0.5);
        ctx.fillRect(x, T.y(v + p.rIn + 5) - dogH * 0.5, 2.2 * S, dogH * 0.5);
      }
    }
    ctx.strokeStyle = hover ? "rgba(255, 214, 120, 0.95)" : OUTLINE;
    ctx.lineWidth = hover ? 2 : 1;
    ctx.stroke(path);
    hits.push({ path, part: p });
  }
  // Вилки: от барабана к канавкам подвижных шестерён.
  for (const f of forks) {
    const zc = 0.5 * (f.z0 + f.z1);
    const target = f.id === "forkMain" ? "main" : "counter";
    const xc = T.x(zc);
    ctx.beginPath();
    ctx.moveTo(xc, T.y(lineV.drum - 18));
    ctx.lineTo(xc, T.y(lineV[target] + (target === "main" ? 22 : 34)));
    ctx.strokeStyle = matColor("brass", 0.95);
    ctx.lineWidth = Math.max(2, 4 * S);
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = OUTLINE;
    ctx.strokeRect(xc - 2.5 * S, T.y(lineV[target] + (target === "main" ? 22 : 34)) - 2, 5 * S, 4);
  }
  // Подписи пар: номер передачи и передаточное число.
  ctx.font = `600 ${Math.round(12 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const p of parts) {
    if (!p.gear || p.shaft !== "counter") continue;
    const [zm, zc] = GEAR_TEETH[p.gear - 1];
    const active = p.gear === drivetrain.gear;
    ctx.fillStyle = active ? "rgba(255, 214, 120, 1)" : "rgba(200, 215, 235, 0.75)";
    ctx.fillText(String(p.gear), T.x(0.5 * (p.z0 + p.z1)), T.y(lineV.main - 40));
    ctx.font = `${Math.round(10 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
    ctx.fillText(`${zc}/${zm}`, T.x(0.5 * (p.z0 + p.z1)), T.y(lineV.drum + 34));
    ctx.font = `600 ${Math.round(12 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  }
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(200, 215, 235, 0.6)";
  ctx.font = `${Math.round(11 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  const labelX = T.x(box.u0) + 2;
  ctx.fillText("коленвал", labelX, T.y(lineV.crank) - 10 * k);
  ctx.fillText("первичный", labelX, T.y(lineV.main) - 10 * k);
  ctx.fillText("вторичный", labelX, T.y(lineV.counter) - 10 * k);
  ctx.fillText("барабан", labelX, T.y(lineV.drum) - 10 * k);
  ctx.fillText(`первичка ${PRIMARY.driven}/${PRIMARY.drive}, ${primaryC.toFixed(0)} мм`, T.x(60), T.y(lineV.crank - 40));
  ctx.fillText("числа зубьев", T.x(box.u0) + 2, T.y(lineV.drum + 34));
  drawTorquePath(T, lineV, parts);
  ctx.restore();
  if (squeeze > 0.98) views.hits = hits;
  drawViewAxes("gearbox", vp);
}

/** Путь момента: коленвал → первичка → корзина → (сцепление) → включённая пара → звезда. */
function drawTorquePath(T, lineV, parts) {
  const g = drivetrain.gear;
  if (!g || drivetrain.shiftTimer > 0) return;
  const gm = parts.find((p) => p.shaft === "main" && p.gear === g);
  if (!gm) return;
  const zc = 0.5 * (gm.z0 + gm.z1);
  const engaged = getClutchEngagement() > 0.05;
  const pts = [[0, lineV.crank], [67, lineV.crank], [67, lineV.main], [zc, lineV.main], [zc, lineV.counter], [-66.5, lineV.counter]];
  ctx.save();
  ctx.setLineDash([8, 6]);
  ctx.lineDashOffset = -performance.now() / 30;
  ctx.strokeStyle = engaged ? "rgba(255, 196, 70, 0.9)" : "rgba(255, 196, 70, 0.3)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  pts.forEach(([u, v], i) => (i ? ctx.lineTo(T.x(u), T.y(v)) : ctx.moveTo(T.x(u), T.y(v))));
  ctx.stroke();
  ctx.restore();
}

// ───────────────────────── кадр ─────────────────────────

const ANIM_SEC = 0.42;

// ───────────────────────── зум и сдвиг ─────────────────────────

function zoomViewAt(clientX, clientY, factor) {
  const vp = getViewport();
  const k = vp.pxPerClient || 1;
  // Центр рисунка в экранных px.
  const a = getWorldFromClient(0, 0);
  const cxClient = (0.5 * (vp.x0 + vp.x1) - a.x) / k;
  const cyClient = (0.5 * (vp.y0 + vp.y1) + 14 * k - a.y) / k;
  const next = Math.max(0.6, Math.min(8, views.zoom * factor));
  const f = next / views.zoom;
  views.pan.x = clientX - cxClient - (clientX - cxClient - views.pan.x) * f;
  views.pan.y = clientY - cyClient - (clientY - cyClient - views.pan.y) * f;
  views.zoom = next;
}

function resetViewZoom() {
  views.zoom = 1;
  views.pan.x = 0;
  views.pan.y = 0;
}

/** Рисует ракурс вместо сцены разреза. Возвращает false, если активен «Разрез». */
function drawAltEngineView(angleDeg) {
  if (!isAltEngineView()) return false;
  const vp = getViewport();
  const crankRad = angleDeg * DEG;
  let view = views.current;
  let squeeze = 1;
  let axis = "u";
  if (views.anim) {
    const p = (performance.now() - views.anim.t0) / (ANIM_SEC * 1000);
    if (p >= 1) {
      views.anim = null;
      // Переход в «Разрез» закончен — дальше рисует обычная сцена.
      if (view === "section") return false;
    } else {
      const { from, to } = views.anim;
      const vertical = (["top", "bottom"].includes(from) !== ["top", "bottom"].includes(to));
      axis = vertical ? "v" : "u";
      // Первая половина — прежний ракурс «уходит в ребро», вторая — новый разворачивается.
      if (p < 0.5 && from !== "section") {
        view = from;
        squeeze = Math.cos(p * Math.PI);
      } else {
        view = to;
        squeeze = from === "section" ? Math.sin(Math.min(1, p) * Math.PI * 0.5) : -Math.cos(p * Math.PI);
      }
      if (view === "section") return false;
    }
  }
  squeeze = Math.max(0.02, squeeze);
  if (view === "gearbox") drawGearboxDevelopment(vp, crankRad, squeeze);
  else drawProjectedView(view, vp, crankRad, squeeze, axis);
  drawViewTitle(view, vp);
  return true;
}

function drawViewTitle(view, vp) {
  const k = vp.pxPerClient;
  ctx.save();
  ctx.font = `600 ${Math.round(15 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  ctx.fillStyle = "rgba(225, 235, 248, 0.9)";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(VIEW_BY_ID[view].title, vp.x0, vp.y0);
  ctx.font = `${Math.round(12 * k)}px Inter, 'Segoe UI', Arial, sans-serif`;
  ctx.fillStyle = "rgba(170, 190, 215, 0.65)";
  const hint = isMobileDevice ? "Yamaha YZ125 · коснитесь детали — название" : "Yamaha YZ125 · 1–8 — ракурсы, X — рентген, колесо — зум, тащить — сдвиг, двойной клик — сброс";
  ctx.fillText(hint, vp.x0, vp.y0 + 20 * k);
  ctx.restore();
}

// ───────────────────────── подсказка под курсором ─────────────────────────

function updateHover(clientX, clientY) {
  if (!isAltEngineView() || views.anim) {
    setHover(null);
    return;
  }
  const p = getWorldFromClient(clientX, clientY);
  let found = null;
  for (let i = views.hits.length - 1; i >= 0; i -= 1) {
    if (ctx.isPointInPath(views.hits[i].path, p.x, p.y)) {
      found = views.hits[i].part;
      break;
    }
  }
  setHover(found, clientX, clientY);
}

function setHover(part, clientX = 0, clientY = 0) {
  views.hover = part ? part.id : null;
  const tip = views.tip;
  if (!tip) return;
  if (!part) {
    tip.hidden = true;
    return;
  }
  tip.hidden = false;
  tip.innerHTML = `<b>${part.name}</b><span>${GROUP_NAMES[part.group] || ""}</span>`;
  tip.style.left = `${Math.min(window.innerWidth - 260, clientX + 14)}px`;
  tip.style.top = `${Math.max(8, clientY + 16)}px`;
}

// ───────────────────────── панель ракурсов ─────────────────────────

function updateViewBar() {
  const bar = views.bar;
  if (!bar) return;
  for (const b of bar.querySelectorAll("[data-view]")) b.classList.toggle("active", b.dataset.view === views.current);
  const sel = bar.querySelector("[data-view-select]");
  if (sel) sel.value = views.current;
  const x = bar.querySelector("[data-xray]");
  if (x) {
    x.classList.toggle("active", views.xray);
    x.hidden = views.current === "section" || views.current === "gearbox";
  }
  document.body.classList.toggle("alt-engine-view", views.current !== "section");
}

function initEngineViews() {
  if (window.ENGINE_KIND === "4t") return;
  const bar = document.createElement("div");
  bar.className = "view-bar";
  // На телефоне вместо полосы кнопок — выпадающий список (полоса закрыла бы мотор).
  bar.innerHTML = (isMobileDevice
    ? `<select data-view-select aria-label="Ракурс">${VIEWS.map((v) => `<option value="${v.id}">${v.short}</option>`).join("")}</select>`
    : VIEWS.map((v) => `<button type="button" data-view="${v.id}" title="${v.title} (${v.key})">${v.short}</button>`).join(""))
    + `<button type="button" data-xray title="Наружные детали прозрачные (X)">Рентген</button>`;
  bar.addEventListener("change", (e) => {
    if (e.target.matches("[data-view-select]")) setEngineView(e.target.value);
  });
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.view) setEngineView(b.dataset.view);
    else if (b.hasAttribute("data-xray")) toggleXray();
  });
  document.body.appendChild(bar);
  views.bar = bar;
  const tip = document.createElement("div");
  tip.className = "view-tip";
  tip.hidden = true;
  document.body.appendChild(tip);
  views.tip = tip;
  updateViewBar();
  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    const t = event.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (typeof REG.isGeometryEditorActive === "function" && REG.isGeometryEditorActive()) return;
    if (typeof REG.screenAllows === "function" && !REG.screenAllows("views")) return;
    const m = /^Digit([1-8])$/.exec(event.code);
    if (m) {
      setEngineView(VIEWS[Number(m[1]) - 1].id);
      return;
    }
    if (event.code === "KeyX" && views.current !== "section") toggleXray();
  });
  window.addEventListener("pointermove", (e) => {
    views.pointer = { x: e.clientX, y: e.clientY };
    if (e.target === canvas) updateHover(e.clientX, e.clientY);
    else setHover(null);
  });
  canvas.addEventListener("pointerdown", (e) => {
    if (!isAltEngineView()) return;
    updateHover(e.clientX, e.clientY);
    const pos = getWorldFromClient(e.clientX, e.clientY);
    if (typeof REG.getHandlebarHit === "function" && REG.getHandlebarHit(pos.x, pos.y)) return;
    views.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, px: views.pan.x, py: views.pan.y };
  });
  window.addEventListener("pointermove", (e) => {
    const d = views.drag;
    if (!d || d.id !== e.pointerId) return;
    views.pan.x = d.px + (e.clientX - d.x);
    views.pan.y = d.py + (e.clientY - d.y);
  });
  const endDrag = (e) => {
    if (views.drag && views.drag.id === e.pointerId) views.drag = null;
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  // В ракурсах колесо — зум к курсору (своё, сцена разреза не двигается).
  canvas.addEventListener("wheel", (e) => {
    if (!isAltEngineView()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    zoomViewAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  }, { capture: true, passive: false });
  canvas.addEventListener("dblclick", () => {
    if (isAltEngineView()) resetViewZoom();
  });
  window.addEventListener("resize", () => {
    views.fit = null;
  });
}

initEngineViews();

export { VIEWS, drawAltEngineView, isAltEngineView, setEngineView, toggleXray, views };
