/**
 * Рисование разреза YZ250F: картер с коленвалом и маслонасосом, шатун и поршень, цилиндр с рёбрами
 * охлаждения, головка DOHC (кулачки, стаканы, пружины, 4 клапана — в разрезе видна пара впуск/выпуск),
 * цепь ГРМ с натяжителем и успокоителем, карбюратор FCR с баком (рисунок 2Т), коллектор по профилю и глушитель,
 * масляные магистрали. Мировые координаты — миллиметры, ось Y вверх, начало — ось коленвала.
 * Раскладка как у 2Т (карбюраторный YZ250F): впуск сзади (слева), выпуск спереди (справа), коллектор под двигателем.
 */
import { carbSectionAnchors, drawCarbSection } from "../app/render/carb-section.js";
import { floatCloseLevel } from "../engine-core/carb-model.ts";

(function (root) {
  "use strict";
  const FS = root.FourStroke;
  const { SPEC, DEG, TAU } = FS;
  const AFR_ST = FS.AFR_ST || 14.7;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;

  // Кривошип и шатун — по текущей сборке (FS.applyBuild меняет SPEC); остальной рисунок — заводской.
  const R0 = SPEC.r * 1000;
  const LROD0 = SPEC.rod * 1000;
  let R = R0;
  let LROD = LROD0;
  const BORE = SPEC.bore * 1000;
  const HB = BORE / 2;
  // Текущая сборка (обновляется в draw): диаметр цилиндра, купол поршня, грязь масла.
  let HBc = HB;
  let DOME = 0.35;
  let PORT_W = 32;   // ширина впускного канала на рисунке, мм (∝ наименьшему диаметру канала)
  let STACK = 0;     // удлинитель раструба, мм
  let OIL_DIRT = 0;
  const COMP_H = 18;
  const DECK = R0 + LROD0 + COMP_H + 0.3;
  const ROOF = 7.2;
  const TILT = -SPEC.tilt; // наклон цилиндра (0 — вертикально; >0 по SPEC — верх уходит вправо)

  const ax = { x: Math.sin(TILT), y: Math.cos(TILT) };  // ось цилиндра
  const nx = { x: Math.cos(TILT), y: -Math.sin(TILT) }; // поперёк, + назад
  function P(u, w) { return { x: u * ax.x + w * nx.x, y: u * ax.y + w * nx.y }; }
  function rot(v, a) { const c = Math.cos(a), s = Math.sin(a); return { x: v.x * c - v.y * s, y: v.x * s + v.y * c }; }
  function add(a, b, k = 1) { return { x: a.x + b.x * k, y: a.y + b.y * k }; }
  function roofH(w) { return ROOF * (1 - Math.min(1, Math.abs(w) / HB)); }

  const U = (p) => p.x * ax.x + p.y * ax.y;   // координата вдоль оси цилиндра
  const Wc = (p) => p.x * nx.x + p.y * nx.y;  // поперёк (+ к выпуску)
  const dot = (a, b) => a.x * b.x + a.y * b.y;

  /*
   * Клапанный механизм DOHC с прямым приводом: седло → клапан → регулировочная шайба на торце стержня
   * (shim-under-bucket) → стакан → кулачок. Длины s — вдоль оси клапана от седла, мм.
   * Центр распредвала ставится так, что базовая окружность кулачка стоит над донцем стакана
   * ровно на тепловой зазор: кулачок реально давит на стакан.
   */
  const RB = 15.5;                          // базовая окружность кулачка
  const RJ = 11.5;                          // шейка распредвала Ø23
  // Сёдла разведены от оси так, чтобы между тарелками прошла резьба свечи M10.
  // Длина выпускного клапана подобрана так, чтобы оба распредвала лежали на одной высоте (разъём постелей — одна плоскость).
  const VALVE = {
    in: { kind: "in", w: -21, dir: rot(ax, 10.5 * DEG), D: 31, stem: 4.5, len: 92, bucket: 26.5, lash: 0.12, springR: 11, wire: 3.1, coils: 6 },
    ex: { kind: "ex", w: 19.5, dir: rot(ax, -11.5 * DEG), D: 25, stem: 4.5, len: 92, bucket: 26.5, lash: 0.20, springR: 10, wire: 2.9, coils: 6 },
  };
  for (const k of ["in", "ex"]) {
    const v = VALVE[k];
    v.n = { x: -v.dir.y, y: v.dir.x };
    v.seat = P(DECK + roofH(v.w) - 0.6, v.w);
  }
  {
    const I = VALVE.in, E = VALVE.ex;
    const camU = U(I.seat) + dot(I.dir, ax) * (I.len + 2.5 + 3 + RB + I.lash);
    E.len = (camU - U(E.seat)) / dot(E.dir, ax) - 2.5 - 3 - RB - E.lash;
  }
  for (const k of ["in", "ex"]) {
    const v = VALVE[k];
    v.retS = v.len - 8;                     // низ тарелки пружины (сухари — в канавке у торца стержня)
    v.topS = v.len + 2.5 + 3;               // верх стакана: шайба 2.5 мм + донце стакана 3 мм
    v.boreS = v.topS - 6;                   // верх расточки стакана в головке
    v.seatS = v.retS - 34;                  // опорная шайба пружины (установочная высота 34 мм)
    v.camC = add(v.seat, v.dir, v.topS + RB + v.lash);
    v.camU = U(v.camC);
    v.camW = Wc(v.camC);
    v.cosA = dot(v.dir, ax);
  }
  // Цепь 6.35 мм (25H): звёздочка коленвала 15 зубьев, распредвалов 30 (2:1). Делительные радиусы — по шагу,
  // звёздочки распредвалов не касаются друг друга (между вершинами зубьев ≈15 мм).
  const CHAIN_PITCH = 6.35;
  const CAM_TEETH = 30;
  const SPROCKET_R = CHAIN_PITCH / (2 * Math.sin(Math.PI / CAM_TEETH));
  const CRANK_SPR_R = CHAIN_PITCH / (2 * Math.sin(Math.PI / (CAM_TEETH / 2)));
  const PUMP = { x: -38, y: -78, r: 15 };
  const FILTER = { x: -116, y: -6, r: 15 };   // фильтр в приливе картера, слева снизу
  // Головка: полость распредвалов, разъём под крышку постелей, крышка клапанов, колодец свечи.
  const CAM_U = Math.max(VALVE.in.camU, VALVE.ex.camU);
  const FLOOR_U = DECK + 86;                  // дно полости распредвалов (ванночка у кулачков)
  const SPLIT_U = CAM_U + 1;                  // плоскость разъёма головки и крышки клапанов
  const CAP_TOP = CAM_U + RJ + 10;            // верх крышки постелей
  const COVER_TOP = CAM_U + SPROCKET_R + 12;  // верх крышки клапанов
  const PLUG_TIP_U = DECK + ROOF - 0.4;       // торец корпуса свечи заподлицо со сводом камеры
  const PLUG_SEAT_U = PLUG_TIP_U + 19;        // M10×1, длина резьбы 19 мм
  const WELL_R = 10.5;                        // колодец свечи

  /* ───────────── Цвета (палитра 2Т: js/app/main.js, js/engine-core/two-stroke/thermal.js) ───────────── */
  // Свежий заряд по φ = 14.7·топливо/воздух: голубой (бедно) → зелёный (норма) → жёлтый → бурый.
  const MIXTURE_STOPS = [[0.0, [185, 205, 230]], [0.55, [150, 222, 220]], [1.0, [105, 245, 160]], [1.9, [240, 232, 90]], [3.0, [150, 135, 55]]];
  // Выхлоп по температуре, К: дым → тление → оранжевое → бело-жёлтое пламя.
  const EXHAUST_STOPS = [[350, [170, 172, 178]], [650, [118, 112, 110]], [900, [150, 62, 40]], [1200, [240, 105, 35]], [1700, [255, 175, 70]], [2400, [255, 240, 190]]];
  const METAL_BASE = [122, 138, 154];
  const METAL_HEAT = [150, 58, 40];
  const INCANDESCENT = [[760, [90, 8, 0]], [850, [165, 22, 0]], [950, [220, 50, 5]], [1050, [255, 95, 15]], [1200, [255, 155, 45]], [1400, [255, 220, 150]]];
  const GAS_BASE = [40, 51, 70];       // полость с газом — как картер 2Т под частицами
  const P_RED = [255, 72, 58];         // давление выше атмосферного (карта давления 2Т)
  const P_BLUE = [58, 132, 255];       // разрежение

  function lerpRgb(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function stops(list, x) {
    if (x <= list[0][0]) return list[0][1];
    for (let i = 1; i < list.length; i += 1) {
      if (x <= list[i][0]) return lerpRgb(list[i - 1][1], list[i][1], (x - list[i - 1][0]) / (list[i][0] - list[i - 1][0]));
    }
    return list[list.length - 1][1];
  }
  const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  function mixtureRgb(phi) { return stops(MIXTURE_STOPS, phi); }
  function exhaustRgb(T) { return stops(EXHAUST_STOPS, T); }
  /** Металл по температуре, как стенки 2Т: серо-голубой → красно-бурый (условно) → накал выше ≈500 °C. */
  function hotMetal(T) {
    const s0 = clamp((T - 340) / 400, 0, 1);
    let rgb = lerpRgb(METAL_BASE, METAL_HEAT, s0 * s0 * (3 - 2 * s0));
    let glow = 0;
    if (T > INCANDESCENT[0][0]) {
      rgb = lerpRgb(rgb, stops(INCANDESCENT, T), clamp((T - 760) / 120, 0, 1));
      glow = clamp((T - 760) / 400, 0, 1);
    }
    return { rgb, glow };
  }
  /** Литьё/деталь: цвет 2Т по температуре, яркость — как у прежней базовой окраски детали. */
  function metalColor(Tk, base = [150, 158, 170]) {
    const { rgb } = hotMetal(Tk);
    const k = (base[0] + base[1] + base[2]) / (METAL_BASE[0] + METAL_BASE[1] + METAL_BASE[2]);
    return css([Math.min(255, rgb[0] * k), Math.min(255, rgb[1] * k), Math.min(255, rgb[2] * k)]);
  }
  function castColor(Tk, k = 0.8) { return metalColor(Tk, METAL_BASE.map((c) => c * k)); }

  /** Фон полости: тёмный, с картой давления 2Т (красный — выше атмосферного, синий — разрежение). */
  function gasColor(v, pGain, alpha = 1, base = GAS_BASE) {
    // Та же формула, что у карты давления и трубы 2Т: g = p/p_атм − 1.
    const g = v.p / P_AMB.p - 1;
    const a = Math.abs(g) < 0.006 ? 0 : Math.min(0.88, 0.08 + Math.abs(g) * 0.46 * pGain);
    return css(lerpRgb(base, g > 0 ? P_RED : P_BLUE, a), alpha);
  }
  const P_AMB = { p: 101325, rho: 1.2 };

  /* ───────────── Частицы газа: js/fourstroke/fs-particles.js (едут с газом, как у 2Т) ───────────── */
  const FP = root.FourStrokeParticles;
  const PS = FP.create();
  const PAL = { mixtureRgb, exhaustRgb, css };
  const area = (dMm) => (Math.PI / 4) * dMm * dMm * 1e-6;
  /** Геометрия для частиц: ось впуска (золотник → клапан), ось выпуска (клапан → глушитель), цилиндр. */
  function particleGeo(st, crownU, route, hdrLen, mufLen, end, dAt) {
    const V = st.vols;
    const sx1 = CARB_O.x + CARB_L.slideX1 / KPX;
    const sC = CARB_O.x - sx1, sF = sC + BOOT_LEN;
    const inPts = [{ x: sx1, y: CARB_O.y }, CARB_O, F_IN, ...INTAKE_PATH.slice(0, -1).reverse()];
    let inLen = 0;
    for (let i = 1; i < inPts.length; i += 1) inLen += Math.hypot(inPts[i].x - inPts[i - 1].x, inPts[i].y - inPts[i - 1].y);
    const hb = 18.5;
    const exPts = [...EXH_PATH];
    let sE = 0;
    for (let i = 1; i < EXH_PATH.length; i += 1) sE += Math.hypot(EXH_PATH[i].x - EXH_PATH[i - 1].x, EXH_PATH[i].y - EXH_PATH[i - 1].y);
    for (let i = 1; i < route.length; i += 1) exPts.push({ x: route[i].x, y: route[i].y });
    const ca = Math.cos(end.ang), sa = Math.sin(end.ang);
    const mufIn = Math.max(20, mufLen - 4);
    exPts.push({ x: end.x + mufIn * ca, y: end.y + mufIn * sa });
    const nH = V.hdr.length, cellLen = hdrLen / nH;
    const exB = [0, sE];
    for (let i = 1; i < nH; i += 1) exB.push(sE + i * cellLen);
    exB.push(sE + hdrLen, sE + hdrLen + mufIn);
    const dEnd = dAt(hdrLen);
    const u0 = crownU + 1.5;
    const exLinks = st.links.filter((l) => l.exh);
    return {
      intake: {
        key: "in",
        pts: inPts,
        bnd: [0, sC, sF, inLen],
        hw: (q) => (q < sC - 4 ? hb : q < sC + 4 ? lerp(hb, 16, (q - sC + 4) / 8) : portHalf(inLen - q, 32, Math.min(32, 0.887 * VALVE.in.D))),
        vols: [V.r1, V.r2, V.ip],
        A: [area(37), area(38), area(36), area(32)],
      },
      exhaust: {
        key: (st.exhaustKey || "") + "|" + mufLen.toFixed(0),
        pts: exPts,
        bnd: exB,
        hw: (q) => (q < sE ? portHalfExit(q, 28, Math.min(28, 0.9 * VALVE.ex.D), sE - q, dAt(0)) : q < sE + hdrLen ? 0.5 * dAt(q - sE) : lerp(0.5 * dEnd, MUF_R - 6, clamp((q - sE - hdrLen) / 30, 0, 1))),
        vols: [V.ep, ...V.hdr, V.muf],
        A: [area(28), ...exLinks.map((l) => l.A), Math.PI * (MUF_R * 1e-3) ** 2],
      },
      cyl: {
        P, u0, HB,
        h: (w) => Math.max(0.4, DECK + roofH(w) - u0),
        Href: 2 * R - 1.2 + ROOF / 2,
        Vbdc: SPEC.Vc + SPEC.Vd, Vd: SPEC.Vd,
        inW: VALVE.in.w, exW: VALVE.ex.w, inD: VALVE.in.D, exD: VALVE.ex.D,
      },
    };
  }

  function oilColor(Tk, alpha = 1) {
    const t = clamp((Tk - 290) / 110, 0, 1);
    // Отработанное масло темнеет до почти чёрного (сажа, продукты износа).
    const d = OIL_DIRT;
    return `rgba(${lerp(lerp(200, 150, t), 44, d) | 0},${lerp(lerp(150, 95, t), 34, d) | 0},${lerp(lerp(40, 20, t), 20, d) | 0},${alpha})`;
  }

  /* ───────────── Вид ───────────── */
  const view = { s: 1, ox: 0, oy: 0, zoom: 1, panX: 0, panY: 0, w: 1, h: 1 };
  const SCENE = { x0: -560, x1: 200, y0: -270, y1: 330 };

  /**
   * Поле то же, что у 2Т: в мире 2Т 1 мм = 2.2385 пикселя мира (ход 54.5 мм ↔ DEFAULT_STROKE_PX),
   * клетка сетки — 40 пикселей мира ≈ 17.9 мм. Стартовый масштаб — как у 2Т на том же окне
   * (≈ (h − 114) / 446 экранных пикселей на мм), но не крупнее, чем помещается вся сцена.
   */
  const GRID_MM = 40 / 2.2385;
  const FIELD_MM_PER_H = 446;

  /** r = { top, bottom, left, right, mobile } — занятые интерфейсом поля экрана, пиксели. */
  function fitView(w, h, r) {
    view.w = w; view.h = h;
    const top = r.top || 0, bottom = r.bottom || 0, left = r.left || 0, right = r.right || 0;
    const margin = r.mobile ? 8 : 18;
    const availW = Math.max(120, w - left - right - 2 * margin);
    const availH = Math.max(120, h - top - bottom - margin);
    let s0 = Math.min(availW / (SCENE.x1 - SCENE.x0), availH / (SCENE.y1 - SCENE.y0));
    if (!r.mobile) s0 = Math.min(s0, Math.max(0.2, (h - 114) / FIELD_MM_PER_H));
    view.s = s0 * view.zoom;
    const cx = (SCENE.x0 + SCENE.x1) / 2, cy = (SCENE.y0 + SCENE.y1) / 2;
    view.ox = left + margin + availW / 2 - cx * view.s + view.panX;
    view.oy = top + availH / 2 + cy * view.s + view.panY;
  }

  /** Фон 2Т: тёмный градиент и сетка, привязанная к миру (едет и масштабируется со сценой). */
  function drawBackground(ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const w = view.w, h = view.h;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "#121b2a");
    grad.addColorStop(1, "#0b1321");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    const step = GRID_MM * view.s;
    if (!(step > 3)) return;
    ctx.strokeStyle = "rgba(111, 154, 210, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x0 = ((view.ox % step) + step) % step;
    for (let x = x0; x <= w; x += step) {
      const xs = Math.round(x) + 0.5;
      ctx.moveTo(xs, 0);
      ctx.lineTo(xs, h);
    }
    const y0 = ((view.oy % step) + step) % step;
    for (let y = y0; y <= h; y += step) {
      const ys = Math.round(y) + 0.5;
      ctx.moveTo(0, ys);
      ctx.lineTo(w, ys);
    }
    ctx.stroke();
  }

  function worldTransform(ctx) {
    ctx.setTransform(view.s, 0, 0, -view.s, view.ox, view.oy);
  }
  function toScreen(p) { return { x: view.ox + p.x * view.s, y: view.oy - p.y * view.s }; }

  /* ───────────── Примитивы ───────────── */
  function poly(ctx, pts, close = true) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
    if (close) ctx.closePath();
  }
  function circle(ctx, c, r) { ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, TAU); }
  function rectAxis(u0, u1, w0, w1) { return [P(u0, w0), P(u1, w0), P(u1, w1), P(u0, w1)]; }
  function rectDir(base, dir, along0, along1, half) {
    const n = { x: -dir.y, y: dir.x };
    return [add(add(base, dir, along0), n, -half), add(add(base, dir, along1), n, -half), add(add(base, dir, along1), n, half), add(add(base, dir, along0), n, half)];
  }
  /** Толстая трубка по ломаной. */
  function tube(ctx, pts, width, stroke, fill, cap = "round") {
    ctx.lineCap = cap;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width + 3;
    ctx.stroke();
    ctx.strokeStyle = fill;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  /**
   * Канал головки как полоса переменной ширины: у седла — горловина (wThroat), через taper мм — полный
   * диаметр канала, у фланца — плавный переход к сечению присоединённой трубы (wExit), чтобы стык
   * был без ступеньки. pts идут от клапана наружу.
   */
  function portBandPts(pts, wFull, wThroat, taper, wExit = wFull) {
    const L = [], Rr = [];
    const total = pathLen(pts);
    let s = 0;
    for (let i = 0; i < pts.length; i += 1) {
      if (i > 0) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nn = { x: -(b.y - a.y) / d, y: (b.x - a.x) / d };
      const h = portHalfExit(s * PORT_TAPER / taper, wFull, wThroat, total - s, wExit);
      L.push(add(pts[i], nn, h));
      Rr.push(add(pts[i], nn, -h));
    }
    return L.concat(Rr.reverse());
  }
  function bezierPts(p0, p1, p2, p3, n = 16) {
    const out = [];
    for (let i = 0; i <= n; i += 1) {
      const t = i / n, mt = 1 - t;
      out.push({
        x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
        y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
      });
    }
    return out;
  }

  /* Каналы (центральные линии), фланцы, карбюратор, выпуск — в духе 2Т. */
  function pathLen(pts) { let L = 0; for (let i = 1; i < pts.length; i += 1) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return L; }
  const KPX = 2.2385;                       // пикселей мира 2Т на мм (рисунки 2Т переносятся в этом масштабе)
  const WALL = 6;                           // толщина стенки литья, мм (у 2Т 13 px)
  // Фланцы — в осях цилиндра (u вдоль оси, w поперёк), чтобы при любом наклоне стоять на отливке головки.
  // Каналы выходят из головки на одной высоте и сразу уходят вбок — под опорными шайбами пружин и в стороне
  // от колодца свечи остаётся металл.
  const F_IN = P(DECK + 25, -82);           // фланец впуска на головке
  const F_EX = P(DECK + 25, 72);            // фланец выпуска на головке
  const BOOT_LEN = 30;                      // литой патрубок головки до фланца карбюратора
  const CARB_O = { x: F_IN.x - BOOT_LEN, y: F_IN.y }; // выход карбюратора (локальный 0 в пикселях 2Т)
  const PORT_TAPER = 22;                    // длина перехода от горловины клапана к полному сечению канала, мм
  /** Полуширина канала на расстоянии sv от седла. */
  function portHalf(sv, wFull, wThroat) {
    const t = clamp(sv / PORT_TAPER, 0, 1);
    return 0.5 * lerp(wThroat, wFull, t * t * (3 - 2 * t));
  }
  const PORT_EXIT = 26;                     // длина плавного перехода к сечению трубы у фланца, мм
  /** Полуширина канала: горловина у седла, полное сечение, у фланца (toEnd → 0) — сечение трубы. */
  function portHalfExit(sv, wFull, wThroat, toEnd, wExit) {
    const h = portHalf(sv, wFull, wThroat);
    const t = 1 - clamp(toEnd / PORT_EXIT, 0, 1);
    return lerp(h, 0.5 * wExit, t * t * (3 - 2 * t));
  }
  const INTAKE_PATH = (() => {
    const s0 = add(VALVE.in.seat, VALVE.in.dir, 1);
    return bezierPts(s0, add(s0, VALVE.in.dir, 8), { x: F_IN.x + 34, y: F_IN.y }, F_IN, 22);
  })();
  const EXH_PATH = (() => {
    const s0 = add(VALVE.ex.seat, VALVE.ex.dir, 1);
    return bezierPts(s0, add(s0, VALVE.ex.dir, 10), { x: F_EX.x - 28, y: F_EX.y }, F_EX, 18);
  })();
  const CRANK_R = 70;                       // полость картера вокруг коленвала
  const SUMP = { x0: -100, x1: 100, y0: -104, y1: -30 };
  // Раскладка карбюратора в пикселях 2Т (как getCarbLayout у 2Т), ось y — вниз, 0 — ось диффузора.
  const CARB_L = (() => {
    const H = 37 * KPX;                     // FCR-MX37
    const L = -68;                          // корпус кончается на выходе (0)
    const T = -H / 2, B = H / 2;
    const slideX0 = L + 12, slideX1 = slideX0 + 18;
    const bowl = { x0: L - 8, x1: slideX1 + 34, y0: B + 16, y1: B + 74 };
    const tank = { x0: L - 136, x1: L - 52, y0: T - 178, y1: T - 112 }; // как у 2Т: левее раструба
    return {
      L, T, B, H, slideX0, slideX1, needleX: (slideX0 + slideX1) / 2, mouthX: L - 36, pilotX: slideX1 + 12,
      towerTop: T - H * 0.55 - 26, bowl, tank, tap: { x: tank.x0 + 22, y: T - 62, r: 13 },
    };
  })();
  const toWorldCarb = (x, y) => ({ x: CARB_O.x + x / KPX, y: CARB_O.y - y / KPX });
  // Трасса коллектора (как EXHAUST_ROUTE_MM у 2Т): у карбюраторного YZ250F раскладка та же, что у 2Т —
  // впуск сзади (слева), выпуск спереди (справа): колено вниз перед картером, назад под двигателем,
  // к глушителю, который поднимается назад.
  const HDR_ROUTE = [
    { line: 16 },
    { arcTo: -90, r: 46 },
    { lineToY: -138 },
    { arcTo: -180, r: 66 },
    { lineToX: -150 },
    { arcTo: -196, r: 260 },
    { lineToS: Infinity },
  ];
  const MUF_R = 48;
  const routeCache = { key: "", pts: null };
  function headerRoute(lenMm) {
    const key = lenMm.toFixed(0);
    if (routeCache.key === key) return routeCache.pts;
    let x = F_EX.x, y = F_EX.y, ang = 0, s = 0;
    const pts = [{ s, x, y, ang }];
    const step = 4;
    const lineTo = (len) => {
      let rest = Math.max(0, Math.min(len, lenMm - s));
      while (rest > 1e-6) {
        const d = Math.min(step, rest);
        x += Math.cos(ang) * d; y += Math.sin(ang) * d; s += d; rest -= d;
        pts.push({ s, x, y, ang });
      }
    };
    for (const seg of HDR_ROUTE) {
      if (s >= lenMm) break;
      if (seg.line !== undefined) lineTo(seg.line);
      else if (seg.lineToY !== undefined) { const sy = Math.sin(ang); if (Math.abs(sy) > 1e-3) lineTo(Math.max(0, (seg.lineToY - y) / sy)); }
      else if (seg.lineToX !== undefined) { const sx = Math.cos(ang); if (Math.abs(sx) > 1e-3) lineTo(Math.max(0, (seg.lineToX - x) / sx)); }
      else if (seg.lineToS !== undefined) lineTo(lenMm - s);
      else if (seg.arcTo !== undefined) {
        const turn = seg.arcTo * DEG - ang;
        const arcLen = Math.abs(turn) * seg.r;
        const n = Math.max(1, Math.ceil(arcLen / step));
        const dA = turn / n, dL = arcLen / n;
        for (let i = 0; i < n && s < lenMm; i += 1) {
          const mid = ang + 0.5 * dA, chord = 2 * seg.r * Math.sin(0.5 * Math.abs(dA));
          x += Math.cos(mid) * chord; y += Math.sin(mid) * chord; ang += dA; s += dL;
          pts.push({ s, x, y, ang });
        }
      }
    }
    if (s < lenMm) lineTo(lenMm - s);
    routeCache.key = key;
    routeCache.pts = pts;
    return pts;
  }
  /** Полоса вдоль трассы на участке [s0, s1] с радиусом rFn(s), мм. */
  function routeBand(ctx, pts, s0, s1, rFn) {
    const left = [], right = [];
    for (const p of pts) {
      if (p.s < s0 - 1e-6 || p.s > s1 + 1e-6) continue;
      const r = rFn(p.s), nx0 = -Math.sin(p.ang), ny0 = Math.cos(p.ang);
      left.push([p.x + nx0 * r, p.y + ny0 * r]);
      right.push([p.x - nx0 * r, p.y - ny0 * r]);
    }
    ctx.beginPath();
    for (const q of left) ctx.lineTo(q[0], q[1]);
    for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i][0], right[i][1]);
    ctx.closePath();
  }

  /* ───────────── Крепёж и свеча — рисунки 2Т (engine-body-render.js, main.js) ───────────── */
  /** Болт с шестигранной головкой, вид с торца (r — мм). */
  function boltHead(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU + Math.PI / 6;
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
    const g = ctx.createRadialGradient(x - r * 0.4, y + r * 0.4, 0.2, x, y, r);
    g.addColorStop(0, "#dfe6f0");
    g.addColorStop(1, "#6f7c90");
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(18, 24, 34, 0.85)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      ctx.lineTo(x + Math.cos(a) * r * 0.42, y + Math.sin(a) * r * 0.42);
    }
    ctx.closePath();
    ctx.fillStyle = "#2a3242";
    ctx.fill();
  }
  /** Гайка на шпильке, вид сбоку (2Т drawNutSide): base — точка на фланце, dir — наружу от фланца. */
  function nutSide(ctx, base, dir, w = 5.4, h = 4.2) {
    const a = Math.atan2(dir.y, dir.x) - Math.PI / 2;
    ctx.save();
    ctx.translate(base.x, base.y);
    ctx.rotate(a);
    ctx.fillStyle = "#8793a6";
    ctx.fillRect(-w / 2 - 0.7, 0, w + 1.4, 0.8);       // шайба
    const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
    g.addColorStop(0, "#5e6b80"); g.addColorStop(0.3, "#c7d1e0"); g.addColorStop(0.5, "#9ba8bb"); g.addColorStop(0.72, "#d4dce8"); g.addColorStop(1, "#5b677b");
    ctx.beginPath();
    ctx.moveTo(-w / 2, 0.8); ctx.lineTo(w / 2, 0.8); ctx.lineTo(w / 2, 0.8 + h - 0.5); ctx.lineTo(w / 2 - 0.5, 0.8 + h);
    ctx.lineTo(-w / 2 + 0.5, 0.8 + h); ctx.lineTo(-w / 2, 0.8 + h - 0.5); ctx.closePath();
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 26, 36, 0.8)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    ctx.fillStyle = "#9aa6b8";
    ctx.fillRect(-w * 0.22, 0.8 + h, w * 0.44, 1.5);  // конец шпильки
    ctx.restore();
  }
  /**
   * Фланец в разрезе: две «щеки» снаружи от проходного сечения (gap — его полуширина) со шпильками
   * и гайками. Поперёк газа ничего нет — канал переходит в трубу без шва, как у 2Т.
   */
  function flange(ctx, c, dir, halfW, T, gap = 0) {
    const n = { x: -dir.y, y: dir.x };
    const t = 4.5;
    for (const k of [-1, 1]) {
      poly(ctx, [add(add(c, n, k * halfW), dir, -t / 2), add(add(c, n, k * halfW), dir, t / 2), add(add(c, n, k * gap), dir, t / 2), add(add(c, n, k * gap), dir, -t / 2)]);
      ctx.fillStyle = castColor(T, 0.9);
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    for (const k of [-1, 1]) nutSide(ctx, add(add(c, n, k * (halfW - 4)), dir, t / 2), dir);
  }
  /**
   * Свеча зажигания (иридиевая, M10×1, длина резьбы 19 мм, шестигранник 16 мм) в колодце головки,
   * сверху — наконечник катушки-«карандаша». t — вдоль оси от торца корпуса (свод камеры) вверх, мм.
   */
  function sparkPlug(ctx, flash, Thead, carbon = 0) {
    const Q = (t, w) => P(PLUG_TIP_U + t, w);
    const quad = (t0, t1, w0, w1, w2 = w1, w3 = w0) => poly(ctx, [Q(t0, -w0), Q(t1, -w1), Q(t1, w2), Q(t0, w3)]);
    const steel = metalColor(0.5 * Thead + 0.5 * 300, [176, 182, 192]);
    const edge = "rgba(16, 20, 28, 0.9)";
    // резьбовая часть корпуса
    quad(0, 19, 5, 5);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.3;
    ctx.stroke();
    ctx.beginPath();
    for (let t = 0.6; t < 18.8; t += 1) {
      const a = Q(t, -5), b = Q(t + 0.5, 5);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.strokeStyle = "rgba(40, 46, 58, 0.75)";
    ctx.lineWidth = 0.32;
    ctx.stroke();
    // уплотнительное кольцо, буртик корпуса, шестигранник
    quad(19, 20.6, 7.6, 7.6);
    ctx.fillStyle = "#b98a5a";
    ctx.fill();
    quad(20.6, 23.4, 7, 7);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.stroke();
    quad(23.4, 32.6, 9.2, 9.2);
    ctx.fillStyle = "#9aa4b4";
    ctx.fill();
    ctx.stroke();
    quad(23.4, 32.6, 4.6, 4.6);
    ctx.fillStyle = "#c6ceda";
    ctx.fill();
    quad(32.6, 34.6, 7.2, 5.6);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.stroke();
    // керамический изолятор с рёбрами
    quad(34.6, 61, 5.2, 4.6);
    ctx.fillStyle = "#eef1f5";
    ctx.fill();
    ctx.strokeStyle = "rgba(120, 128, 140, 0.8)";
    ctx.stroke();
    for (let i = 0; i < 5; i += 1) {
      const t = 43 + i * 3.4;
      quad(t, t + 1.6, 5.6, 5.6);
      ctx.fillStyle = "#f7f9fb";
      ctx.fill();
      ctx.stroke();
    }
    quad(34.6, 61, 1.2, 1.2);
    ctx.fillStyle = "rgba(170, 180, 196, 0.35)";
    ctx.fill();
    // контактный стержень и гайка
    quad(61, 66.5, 2.2, 2.2);
    ctx.fillStyle = "#c9ced8";
    ctx.fill();
    quad(66.5, 70, 3.6, 3.2);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.stroke();
    // электроды: центральный (иридий Ø0.6) и боковой (Г-образный, зазор 0.9 мм)
    quad(-1.6, 0, 0.32, 0.32);
    ctx.fillStyle = "#e9e3d2";
    ctx.fill();
    quad(-0.4, 0, 1.6, 1.6);
    ctx.fillStyle = "#d8dde6";
    ctx.fill();
    poly(ctx, [Q(0, 3.4), Q(-2.5, 3.4), Q(-2.5, -1.3), Q(-3.4, -1.3), Q(-3.4, 4.7), Q(0, 4.7)]);
    ctx.fillStyle = metalColor(Thead + 150, [150, 140, 128]);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.2;
    ctx.stroke();
    if (carbon > 0.08) {
      // нагар: бархатисто-чёрный налёт на электродах и юбке изолятора
      const k = clamp(carbon, 0, 1);
      for (const [t, w, r] of [[-0.2, 0, 2.6], [-2.6, 1.2, 1.4], [-1.2, -2.2, 1.2], [0.6, 2.4, 1.3]]) {
        circle(ctx, Q(t, w), r * (0.4 + 0.8 * k));
        ctx.fillStyle = `rgba(16, 14, 14, ${0.35 + 0.55 * k})`;
        ctx.fill();
      }
      if (carbon >= 1) flash *= 0;   // залитая свеча не искрит
    }
    if (flash > 0.05) {
      const a = Q(-1.6, 0), b = Q(-2.5, 0);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const g = ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, 2 + 7 * flash);
      g.addColorStop(0, `rgba(210, 225, 255, ${0.95 * flash})`);
      g.addColorStop(1, "rgba(120, 160, 255, 0)");
      ctx.fillStyle = g;
      circle(ctx, a, 2 + 7 * flash);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      const m = Q(-2.05, 0.35 * Math.sin(performance.now() * 0.07));
      ctx.lineTo(m.x, m.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = `rgba(235, 240, 255, ${flash})`;
      ctx.lineWidth = 0.35;
      ctx.stroke();
      ctx.restore();
    }
    // наконечник катушки: резиновый колпачок на контакт, корпус катушки в колодце, разъём над крышкой
    const tTop = COVER_TOP - PLUG_TIP_U;
    quad(57, 76, 6.6, 8);
    ctx.fillStyle = "#2a2f38";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.4;
    ctx.stroke();
    quad(76, tTop + 4, 8, 8);
    ctx.fillStyle = "#353b47";
    ctx.fill();
    ctx.stroke();
    quad(tTop + 4, tTop + 15, 13, 13);
    ctx.fillStyle = "#2b3039";
    ctx.fill();
    ctx.stroke();
    poly(ctx, [Q(tTop + 8, -13), Q(tTop + 13, -13), Q(tTop + 13, -21), Q(tTop + 8, -21)]);
    ctx.fillStyle = "#3a404c";
    ctx.fill();
    ctx.stroke();
  }

  /* ───────────── Рёбра охлаждения — как у 2Т (engine-body-render.js) ───────────── */
  const CYL_WALL = 7;                       // стенка цилиндра (воздушное охлаждение, как у 2Т)
  // Стык цилиндр — головка: у цилиндра сверху и у головки снизу — одинаковые привалочные фланцы,
  // между ними прокладка. Головку стягивают 4 длинные шпильки из картера (в разрезе видны две — за
  // плоскостью сечения): между рёбрами цилиндра они видны, в головке показаны штрихом, гайки — на дне
  // полости распредвалов (как у YZ250F: доступ к ним — после снятия распредвалов).
  const FLANGE_W = HB + 30;                 // полуширина привалочных фланцев
  const FLANGE_H = 9;                       // высота фланца цилиндра и фланца головки
  const STUD_W = HB + 24;                   // ось шпилек
  const STUD_R = 4.5;                       // M9
  const BASE_U0 = 38, BASE_U1 = 50;         // нижний фланец цилиндра на картере
  const HEAD_POLY_W = [[DECK, FLANGE_W], [DECK + FLANGE_H, FLANGE_W], [DECK + FLANGE_H + 4, HB + 19], [DECK + 50, HB + 24], [FLOOR_U, HB + 36], [SPLIT_U, HB + 44]];
  /** Полуширина головки на высоте u (по контуру отливки). */
  function headHalfW(u) {
    const t = HEAD_POLY_W;
    for (let i = 1; i < t.length; i += 1) if (u <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (u - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
    return 0;
  }
  const PORT_U = { in: (F_IN.x * ax.x + F_IN.y * ax.y), ex: (F_EX.x * ax.x + F_EX.y * ax.y) };
  /** Рёбра в осях цилиндра: u — вдоль оси, w — поперёк (корень wr, кромка wt). */
  function buildFins(th) {
    const fins = [];
    const finRoot = 2.3, finTip = 1.2;
    // цилиндр: в обе стороны, сверху длиннее (горячее)
    const u0 = 74, u1 = DECK - FLANGE_H - 3.5;
    for (let u = u1; u >= u0; u -= 4.5) {
      const t = (u1 - u) / (u1 - u0);
      const len = 23 - 4 * t;               // кромки рёбер закрывают шпильки
      for (const sd of [-1, 1]) {
        if (sd < 0 && Math.abs(u - (DECK - 30)) < 15) continue; // место под натяжитель цепи
        const wr = sd * (HB + CYL_WALL - 0.5);
        fins.push({ u, wr, wt: wr + sd * len, T: th.liner, root: finRoot, tip: finTip });
      }
    }
    // головка: по бокам, в обход впускного и выпускного каналов
    for (let u = DECK + FLANGE_H + 6; u <= SPLIT_U - 5; u += 4) {
      const hw = headHalfW(u) - 1.5;
      for (const sd of [-1, 1]) {
        const pu = sd < 0 ? PORT_U.in : PORT_U.ex;
        if (Math.abs(u - pu) < 26) continue;
        fins.push({ u, wr: sd * hw, wt: sd * (hw + 18), T: th.head, root: finRoot, tip: finTip });
      }
    }
    return fins;
  }
  function finPath(ctx, f) {
    const s0 = Math.sign(f.wt - f.wr) || 1;
    const rt = f.tip * 0.5, rr = f.root * 0.5;
    const L = (w, u) => P(u, w);
    const pts = [];
    ctx.beginPath();
    const mv = (w, u) => { const q = L(w, u); ctx.lineTo(q.x, q.y); };
    mv(f.wr, f.u - rr - 0.7);
    mv(f.wr + s0 * 2.2, f.u - rr);
    mv(f.wt - s0 * rt, f.u - rt);
    mv(f.wt, f.u);
    mv(f.wt - s0 * rt, f.u + rt);
    mv(f.wr + s0 * 2.2, f.u + rr);
    mv(f.wr, f.u + rr + 0.7);
    ctx.closePath();
    void pts;
  }
  function drawFin(ctx, f) {
    finPath(ctx, f);
    ctx.fillStyle = castColor(f.T, 0.86);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.55)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    // блик сверху, тень снизу — литьё освещено сверху (как у 2Т)
    const a = P(f.u + f.tip * 0.5, f.wr), b = P(f.u + f.tip * 0.5, f.wt);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)"; ctx.lineWidth = 0.45; ctx.stroke();
    const c = P(f.u - f.tip * 0.5, f.wr), d = P(f.u - f.tip * 0.5, f.wt);
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.22)"; ctx.stroke();
  }

  /* ───────────── Карбюратор FCR-MX37 с баком — рисунок 2Т (carburetor.js drawCarburetor) ───────────── */
  const carbAnim = { air: 0, line: 0 };
  function drawFCR(ctx, st, dtR, ts) {
    const Lr = CARB_L;
    const { L, T, B, H, slideX0, slideX1, needleX, bowl, tank, tap } = Lr;
    const CB = FS.CARB;
    const cb = st.carb;
    const metal = "#6b7685", metalDark = "#4b5563", edge = "#9aa8ba", fuelCol = "#e0b341", fuelColDark = "#a9822a";
    const tsx = Math.max(0.01, ts);
    carbAnim.line = (carbAnim.line + cb.inflow * 6000 * dtR * tsx) % 14;
    const R = CB.geo.boreM * 500;
    const outMm = -slideX1 / KPX;                 // корпус кончается на выходе (локальный 0)
    const anc = carbSectionAnchors("fcr", R, outMm);
    const toPx = (p) => ({ x: slideX1 + p.x * KPX, y: p.y * KPX });

    ctx.save();
    ctx.translate(CARB_O.x, CARB_O.y);
    ctx.scale(1 / KPX, -1 / KPX);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const inl = toPx(anc.hoseInlet);
    const inletX = inl.x, inletY = inl.y;
    const flowing = cb.inflow > 1e-6;
    const hose = (pts, filled) => {
      ctx.strokeStyle = "#202836"; ctx.lineWidth = 7; ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke();
      if (!filled) return;
      ctx.strokeStyle = fuelCol; ctx.lineWidth = 3;
      if (flowing) { ctx.setLineDash([6, 8]); ctx.lineDashOffset = -carbAnim.line; }
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke();
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
    };
    hose([[tap.x, tap.y], [tap.x, inletY], [inletX, inletY]], true);

    // ── Бак ──
    ctx.fillStyle = "#2a3444"; ctx.strokeStyle = edge; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.rect(tank.x0, tank.y0, tank.x1 - tank.x0, tank.y1 - tank.y0); ctx.fill(); ctx.stroke();
    ctx.fillStyle = fuelCol; ctx.globalAlpha = 0.75;
    const tankFuelTop = tank.y0 + (tank.y1 - tank.y0) * 0.3;
    ctx.fillRect(tank.x0 + 2, tankFuelTop, tank.x1 - tank.x0 - 4, tank.y1 - tankFuelTop - 2);
    ctx.globalAlpha = 1;
    hose([[tap.x, tank.y1], [tap.x, tap.y]], true);
    // ── Краник ──
    ctx.beginPath(); ctx.arc(tap.x, tap.y, tap.r, 0, TAU); ctx.fillStyle = "#1a212c"; ctx.fill();
    ctx.strokeStyle = cb.tapOpen ? "#5fd28a" : "#e0605a"; ctx.lineWidth = 3; ctx.stroke();
    const la = cb.tapOpen ? Math.PI / 2 : 0;
    ctx.strokeStyle = "#e6ecf5"; ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(tap.x - Math.cos(la) * (tap.r + 7), tap.y - Math.sin(la) * (tap.r + 7));
    ctx.lineTo(tap.x + Math.cos(la) * (tap.r + 7), tap.y + Math.sin(la) * (tap.r + 7));
    ctx.stroke();

    // ── Сам карбюратор FCR-MX37: подробный разрез в мм (carb-section.js) ──
    const tune = FS.carbTune(st);
    ctx.save();
    ctx.translate(slideX1, 0);
    ctx.scale(KPX, KPX);
    drawCarbSection(ctx, {
      kind: "fcr",
      key: "4t",
      geo: CB.geo,
      tune,
      st: cb,
      lift: FS.slideLift(st),
      air: st.flowVis.throttle || 0,
      dt: dtR * tsx,
      levelMm: FS.bowlLevel(st) * 1000,
      closeMm: floatCloseLevel(CB.geo, tune) * 1000,
      choke: Boolean(st.inputs.fastIdle),
      hotStart: Boolean(st.inputs.hotStart),
      stackMm: STACK,
      outMm
    });
    ctx.restore();
    anim.stackMouth = toWorldCarb(slideX1 + (anc.mouth.x - STACK) * KPX, 0);
    const knobPx = toPx({ x: anc.chokeKnob.x, y: anc.chokeKnob.y - (st.inputs.fastIdle ? 4 : 0) });
    const hotPx = toPx({ x: anc.hotKnob.x, y: anc.hotKnob.y - (st.inputs.hotStart ? 3.5 : 0) });
    ctx.restore();
    anim.knobCap = toWorldCarb(knobPx.x, knobPx.y);
    anim.hotCap = toWorldCarb(hotPx.x, hotPx.y);
    anim.tap = toWorldCarb(tap.x, tap.y);
  }

  /* ───────────── Кулачок ───────────── */
  /**
   * Профиль кулачка — огибающая плоскости толкателя. Ход стакана h(δ) = RB + подъём(θ + 2δ),
   * точка контакта в системе кулачка: R(−δ)·[h·f − h′·f⊥] (f — от вала к стакану). Поэтому
   * в любой момент кулачок касается донца стакана ровно в той точке, где стакан стоит.
   */
  function camProfile(st, vt, V) {
    const shift = FS.camShift(st, vt.kind);
    const wear = st.wear.parts.cams.wear;
    const f = { x: -V.dir.x, y: -V.dir.y };
    const fp = { x: -f.y, y: f.x };
    const thc = FS.camAngle(st);
    const h = (d) => RB + FS.camLift(vt, thc + 2 * d, shift, wear) * 1000;
    const pts = [];
    const N = 120, e = 0.004;
    for (let k = 0; k < N; k += 1) {
      const d = (k / N) * TAU;
      const hv = h(d), hd = (h(d + e) - h(d - e)) / (2 * e);
      const q = { x: hv * f.x - hd * fp.x, y: hv * f.y - hd * fp.y };
      const r = rot(q, -d);
      pts.push({ x: V.camC.x + r.x, y: V.camC.y + r.y });
    }
    return { pts, shift };
  }
  function drawCam(ctx, st, vt, V) {
    const { pts, shift } = camProfile(st, vt, V);
    poly(ctx, pts);
    const g = ctx.createLinearGradient(V.camC.x - 20, V.camC.y + 20, V.camC.x + 20, V.camC.y - 20);
    // задранный без масла распредвал — побежалость (синева) и тёмные риски
    const cw = st.wear.parts.cams.broken ? 1 : clamp((st.wear.parts.cams.wear - 0.5) * 2, 0, 1);
    g.addColorStop(0, css(lerpRgb([195, 203, 216], [120, 110, 150], cw)));
    g.addColorStop(1, css(lerpRgb([124, 134, 152], [70, 60, 90], cw)));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.9)";
    ctx.lineWidth = 0.45;
    ctx.stroke();
    // масляная плёнка на рабочей поверхности
    ctx.strokeStyle = oilColor(st.thermal.oil, 0.25 + 0.5 * clamp(st.oil.supply.cams, 0, 1));
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // полый распредвал и масляное отверстие на тыльной стороне кулачка
    // шейка в постели — за кулачком (скрытый контур)
    circle(ctx, V.camC, RJ + 0.9);
    ctx.setLineDash([1.4, 1.2]);
    ctx.strokeStyle = "rgba(30, 36, 48, 0.75)";
    ctx.lineWidth = 0.45;
    ctx.stroke();
    ctx.setLineDash([]);
    circle(ctx, V.camC, 5.5);
    ctx.fillStyle = "#2a2f39";
    ctx.fill();
    const a = FS.camAngle(st) / 2 - shift / 2 + Math.atan2(V.dir.y, V.dir.x);
    const hole = { x: V.camC.x + 10 * Math.cos(a), y: V.camC.y + 10 * Math.sin(a) };
    circle(ctx, hole, 1.1);
    ctx.fillStyle = "#2a2f39";
    ctx.fill();
  }

  /* ───────────── Постели распредвалов и крышка постелей ───────────── */
  function axisPoly(list) { return list.map(([u, w]) => P(u, w)); }
  function drawCamBearings(ctx, st) {
    const th = st.thermal;
    const I = VALVE.in, E = VALVE.ex;
    // нижние полупостели в головке — стойки от дна полости, с перемычкой к боковой стенке
    for (const V of [I, E]) {
      const sd = V === I ? -1 : 1;
      const wo = sd * (HB + 34);
      const wIn = V.camW - sd * (RJ + 8), wOut = V.camW + sd * (RJ + 8);
      poly(ctx, axisPoly([[FLOOR_U, wIn], [V.camU, wIn], [V.camU, wo], [V.camU - RJ - 7, wo], [V.camU - RJ - 7, wOut], [FLOOR_U, V.camW + sd * (V === I ? RJ + 4.5 : RJ - 2.5)]]));
      ctx.fillStyle = castColor(th.head, 0.7);
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.75)";
      ctx.lineWidth = 0.45;
      ctx.stroke();
    }
    // крышка постелей — одна отливка на оба вала, с отверстием под колодец свечи
    const w0 = I.camW - RJ - 8, w1 = E.camW + RJ + 8;
    poly(ctx, axisPoly([[I.camU, w0], [CAP_TOP - 4, w0], [CAP_TOP, w0 + 4], [CAP_TOP, w1 - 4], [CAP_TOP - 4, w1], [E.camU, w1], [E.camU, E.camW - RJ - 8], [CAP_TOP - 8, E.camW - RJ - 12], [CAP_TOP - 8, I.camW + RJ + 12], [I.camU, I.camW + RJ + 8]]));
    ctx.fillStyle = castColor(0.6 * th.head + 0.4 * th.oil, 0.78);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // шейки в постелях: масляный клин в зазоре, вал
    for (const [V, key] of [[I, "camIn"], [E, "camEx"]]) {
      const net = st.oilNet;
      const q = net ? net.out[key] || 0 : 0;
      circle(ctx, V.camC, RJ + 0.9);
      ctx.fillStyle = "#151920";
      ctx.fill();
      circle(ctx, V.camC, RJ + 0.9);
      ctx.fillStyle = oilColor(th.oil, clamp(0.15 + q / 0.25e-6, 0.15, 0.95));
      ctx.fill();
      circle(ctx, V.camC, RJ);
      ctx.fillStyle = "#8d97a8";
      ctx.fill();
      // линия разъёма постели и болты крышки
      for (const sd of [-1, 1]) {
        const wb = V.camW + sd * (RJ + 4.2);
        const a = P(V.camU - RJ - 5, wb), b = P(CAP_TOP, wb);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = "rgba(30, 34, 42, 0.8)";
        ctx.lineWidth = 3.2;
        ctx.stroke();
        ctx.strokeStyle = "rgba(150, 158, 172, 0.55)";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        poly(ctx, rectAxis(CAP_TOP, CAP_TOP + 3.6, wb - 3.8, wb + 3.8));
        ctx.fillStyle = "#aab3c2";
        ctx.fill();
        ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
        ctx.lineWidth = 0.35;
        ctx.stroke();
      }
      const l0 = P(V.camU, V.camW - RJ - 8), l1 = P(V.camU, V.camW + RJ + 8);
      ctx.beginPath();
      ctx.moveTo(l0.x, l0.y);
      ctx.lineTo(l1.x, l1.y);
      ctx.strokeStyle = "rgba(14, 19, 28, 0.7)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
  }

  /* ───────────── Направляющие, сёдла, маслосъёмные колпачки (в головке) ───────────── */
  function drawValveSeatsGuides(ctx, st) {
    for (const k of ["in", "ex"]) {
      const V = VALVE[k];
      const d = V.dir, n = V.n;
      // сёдла (запрессованные кольца) — не залезают в резьбовое отверстие свечи
      ctx.save();
      ctx.beginPath();
      for (const q of [[-400, -400], [400, -400], [400, 400], [-400, 400]]) ctx.lineTo(q[0], q[1]);
      ctx.closePath();
      rectAxis(PLUG_TIP_U - 3, PLUG_SEAT_U, -5.6, 5.6).forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.clip("evenodd");
      for (const sd of [-1, 1]) {
        const r0 = V.D / 2 - 1.6, r1 = V.D / 2 + 2.6;
        poly(ctx, [add(add(V.seat, n, sd * r0), d, 0.6), add(add(V.seat, n, sd * r1), d, -0.4), add(add(V.seat, n, sd * r1), d, 4.2), add(add(V.seat, n, sd * (r0 + 1.6)), d, 4.2)]);
        ctx.fillStyle = "#8c8f98";
        ctx.fill();
        ctx.strokeStyle = "rgba(14, 19, 28, 0.8)";
        ctx.lineWidth = 0.3;
        ctx.stroke();
      }
      ctx.restore();
      // направляющая втулка (бронза), выступает в канал
      poly(ctx, rectDir(V.seat, d, 25, V.seatS + 5, 5.1));
      ctx.fillStyle = "#9a7e52";
      ctx.fill();
      ctx.strokeStyle = "rgba(40, 30, 16, 0.8)";
      ctx.lineWidth = 0.3;
      ctx.stroke();
      // маслосъёмный колпачок с браслетной пружинкой
      poly(ctx, rectDir(V.seat, d, V.seatS + 5, V.seatS + 10.5, 5.8));
      ctx.fillStyle = "#24382c";
      ctx.fill();
      poly(ctx, rectDir(V.seat, d, V.seatS + 8, V.seatS + 9.3, 6.1));
      ctx.fillStyle = "#9aa3b2";
      ctx.fill();
      // опорная шайба пружины
      poly(ctx, rectDir(V.seat, d, V.seatS - 1, V.seatS, V.springR + 1.6));
      ctx.fillStyle = "#a9b1bf";
      ctx.fill();
    }
  }

  /* ───────────── Клапан, пружина, тарелка с сухарями, шайба, стакан ───────────── */
  function drawValve(ctx, st, vt, V, temp) {
    const y = Math.max(0, vt.y * 1000);
    const d = V.dir;
    const n = V.n;
    const tilt = vt.bent > 0.05 ? Math.min(0.12, vt.bent * 0.05) : 0;
    const dd = rot(d, tilt);
    const face = add(V.seat, d, -y);
    const S = (s, r) => add(add(face, dd, s), n, r);   // точка подвижной группы
    const F = (s, r) => add(add(V.seat, d, s), n, r);  // точка неподвижной (головка)
    const edge = "rgba(16, 20, 28, 0.9)";
    // пружина: задние витки — до стержня, передние — после
    const sA = V.seatS, sB = V.retS - y;
    const nT = V.coils + 1.5, N = 220;
    const spKey = vt.kind === "in" ? "springsIn" : "springsEx";
    const spBroken = st.wear.parts[spKey].broken;
    const wireK = st.settings.springs === "heavy" ? 1.2 : st.settings.springs === "weak" ? 0.85 : 1;
    const coil = (front) => {
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= N; i += 1) {
        const t = i / N, a = t * nT * TAU;
        if (spBroken && t > 0.42 && t < 0.5) { pen = false; continue; }   // лопнувший виток
        const isFront = Math.sin(a) > 0;
        const s = lerp(sA + V.wire / 2, sB - V.wire / 2, t);
        const q = F(s, Math.cos(a) * (V.springR - V.wire / 2));
        if (isFront === front) {
          if (!pen) { ctx.moveTo(q.x, q.y); pen = true; } else ctx.lineTo(q.x, q.y);
        } else pen = false;
      }
    };
    const spW = st.wear.parts[vt.kind === "in" ? "springsIn" : "springsEx"].wear;
    const springCol = spW > 0.7 ? "#b98a6a" : "#8fb4d4";
    ctx.lineCap = "round";
    coil(false);
    ctx.strokeStyle = "#4f6378";
    ctx.lineWidth = V.wire * wireK;
    ctx.stroke();
    // клапан: тарелка с фаской 45°, галтель, стержень
    const r = V.stem / 2;
    const prof = [[0, V.D / 2 - 0.5], [0.9, V.D / 2], [2.2, V.D / 2 - 1.3], [5, r + 6], [9, r + 2], [14, r + 0.25], [V.len - 4.5, r + 0.25], [V.len - 4.5, r - 0.5], [V.len - 3, r - 0.5], [V.len - 3, r], [V.len, r]];
    const pts = prof.map(([s, rr]) => S(s, rr));
    for (let i = prof.length - 1; i >= 0; i -= 1) pts.push(S(prof[i][0], -prof[i][1]));
    poly(ctx, pts);
    const vg = ctx.createLinearGradient(S(0, -V.D / 2).x, S(0, -V.D / 2).y, S(0, V.D / 2).x, S(0, V.D / 2).y);
    vg.addColorStop(0, metalColor(temp, [150, 152, 164]));
    vg.addColorStop(0.5, metalColor(temp, [205, 207, 216]));
    vg.addColorStop(1, metalColor(temp, [140, 142, 154]));
    ctx.fillStyle = vg;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.35;
    ctx.stroke();
    if (vt.burnt > 0.03) {
      // прогар: выгоревший сектор кромки тарелки
      const b = clamp(vt.burnt * 2, 0.2, 1);
      poly(ctx, [S(-0.1, V.D / 2 - 0.2), S(-0.1, V.D / 2 - 2 - 6 * b), S(1.2 + b, V.D / 2 - 1 - 3 * b), S(2.4, V.D / 2 - 0.8)]);
      ctx.fillStyle = "rgb(20, 16, 16)";
      ctx.fill();
      ctx.strokeStyle = "rgba(230, 140, 70, 0.8)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
    coil(true);
    ctx.strokeStyle = spBroken ? "#b07a60" : st.settings.springs === "heavy" ? "#d4a85f" : springCol;
    ctx.lineWidth = V.wire * wireK;
    ctx.stroke();
    ctx.lineWidth = V.wire * wireK * 0.35;
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.stroke();
    // тарелка пружины (конус) и сухари
    const rs = V.retS;
    poly(ctx, [S(rs, -(V.springR + 1.2)), S(rs + 1.8, -(V.springR + 1.2)), S(V.len - 1.6, -(r + 3.4)), S(V.len - 1.6, r + 3.4), S(rs + 1.8, V.springR + 1.2), S(rs, V.springR + 1.2), S(rs, r + 2.2), S(rs, -(r + 2.2))]);
    ctx.fillStyle = "#aeb7c6";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.3;
    ctx.stroke();
    for (const sd of [-1, 1]) {
      poly(ctx, [S(rs + 0.5, sd * (r + 0.1)), S(rs + 0.5, sd * (r + 1.6)), S(V.len - 1.8, sd * (r + 2.9)), S(V.len - 1.8, sd * (r - 0.4))]);
      ctx.fillStyle = "#6c7586";
      ctx.fill();
    }
    // регулировочная шайба на торце стержня
    poly(ctx, [S(V.len, -3.8), S(V.len + 2.5, -3.8), S(V.len + 2.5, 3.8), S(V.len, 3.8)]);
    ctx.fillStyle = "#d8c27a";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.stroke();
    // стакан: донце и юбка (в разрезе), внутри видны тарелка и верх пружины
    const top = V.topS, hb = V.bucket / 2;
    poly(ctx, [S(top - 3, -hb), S(top, -hb), S(top, hb), S(top - 3, hb)]);
    const bg = ctx.createLinearGradient(S(top, -hb).x, S(top, -hb).y, S(top, hb).x, S(top, hb).y);
    bg.addColorStop(0, "#9aa4b4");
    bg.addColorStop(0.5, "#dfe4ec");
    bg.addColorStop(1, "#8f99aa");
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.stroke();
    for (const sd of [-1, 1]) {
      poly(ctx, [S(top - 20, sd * (hb - 1.3)), S(top - 3, sd * (hb - 1.3)), S(top - 3, sd * hb), S(top - 20, sd * hb)]);
      ctx.fillStyle = "#b8c0cd";
      ctx.fill();
      ctx.stroke();
    }
    // масло на донце стакана — пятно контакта
    poly(ctx, [S(top, -hb + 1.5), S(top + 0.5, -hb + 1.5), S(top + 0.5, hb - 1.5), S(top, hb - 1.5)]);
    ctx.fillStyle = oilColor(st.thermal.oil, 0.25 + 0.6 * clamp(st.oil.supply.cams, 0, 1));
    ctx.fill();
    if (vt.separated) {
      // клапан «завис»: стакан оторвался от кулачка
      poly(ctx, [S(top, -hb), S(top + 1.2, -hb), S(top + 1.2, hb), S(top, hb)]);
      ctx.fillStyle = "rgba(255, 80, 60, 0.85)";
      ctx.fill();
    }
  }

  /* ───────────── Кривошипно-шатунный механизм ───────────── */
  const PIN_R = 13;           // шатунная шейка Ø26 (запрессованный палец составного вала)
  const BE_BORE = 16.4;       // расточка нижней головки (роликовый подшипник Ø3.3)
  const BE_OUT = 21.5;
  const SE_OUT = 11.6;        // верхняя головка
  const GPIN_R = 8;           // поршневой палец Ø16
  const WEB_R = 57;
  /** Щека составного коленвала: полный диск с противовесом (вставки тяжёлого сплава) и сверлением к шейке. */
  function drawCrankWeb(ctx, st, phi) {
    const a = Math.atan2(ax.y, ax.x) + phi;
    const ca = Math.cos(a), sa = Math.sin(a);
    const L = (x, y) => ({ x: x * ca - y * sa, y: x * sa + y * ca });
    circle(ctx, { x: 0, y: 0 }, WEB_R);
    const g = ctx.createRadialGradient(-15, 20, 5, 0, 0, WEB_R);
    g.addColorStop(0, "#a3acba");
    g.addColorStop(1, "#6f7889");
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.95)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // проточка обода и противовес: облегчение со стороны шейки, вставки — напротив
    ctx.beginPath();
    ctx.arc(0, 0, WEB_R - 3, 0, TAU);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    ctx.beginPath();
    const c0 = L(R, 0);
    ctx.arc(0, 0, WEB_R - 6, a - 0.95, a + 0.95);
    ctx.arc(c0.x, c0.y, PIN_R + 7, a + 1.25, a - 1.25, true);
    ctx.closePath();
    ctx.fillStyle = "rgba(40, 46, 58, 0.35)";
    ctx.fill();
    for (const k of [-1, 0, 1]) {
      const p = L(-38 * Math.cos(k * 0.55), 38 * Math.sin(k * 0.55));
      circle(ctx, p, 7.2);
      ctx.fillStyle = "#4b5161";
      ctx.fill();
      ctx.strokeStyle = "rgba(20, 24, 32, 0.8)";
      ctx.lineWidth = 0.4;
      ctx.stroke();
    }
    // коренная шейка (вал уходит в подшипник за щекой)
    circle(ctx, { x: 0, y: 0 }, 12);
    ctx.fillStyle = "#c3cad6";
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.8)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    return { a, L };
  }

  /** Шатун: двутавр, верхняя головка с масляным отверстием, нижняя — с роликами в сепараторе. */
  function drawRod(ctx, st, pin, pistonPin, phi) {
    const rd0 = { x: pistonPin.x - pin.x, y: pistonPin.y - pin.y };
    const rl = Math.hypot(rd0.x, rd0.y);
    const rd = { x: rd0.x / rl, y: rd0.y / rl };
    const rn = { x: -rd.y, y: rd.x };
    const at = (s, w) => add(add(pin, rd, s), rn, w);
    const steel = "#97a0b0";
    const beam = [at(BE_OUT - 3, -9.5), at(BE_OUT + 8, -7.2), at(rl - SE_OUT - 6, -5.6), at(rl - SE_OUT + 1, -7.4),
      at(rl - SE_OUT + 1, 7.4), at(rl - SE_OUT - 6, 5.6), at(BE_OUT + 8, 7.2), at(BE_OUT - 3, 9.5)];
    poly(ctx, beam);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.9)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // полка двутавра (углубление между рёбрами)
    poly(ctx, [at(BE_OUT + 4, -4.2), at(rl - SE_OUT - 4, -3.0), at(rl - SE_OUT - 4, 3.0), at(BE_OUT + 4, 4.2)]);
    ctx.fillStyle = "#6c7586";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    // нижняя головка
    circle(ctx, pin, BE_OUT);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.9)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    circle(ctx, pin, BE_BORE);
    ctx.fillStyle = "#1d222b";
    ctx.fill();
    // масло в подшипнике — по обеспеченности смазкой
    circle(ctx, pin, BE_BORE);
    ctx.fillStyle = oilColor(st.thermal.oil, 0.25 + 0.6 * clamp(st.oil.supply.bigEnd, 0, 1));
    ctx.fill();
    // ролики: сепаратор катится со средней скоростью шейки и головки
    const rodAng = Math.atan2(rd.y, rd.x);
    const cage = 0.5 * (phi + rodAng) * 1;
    const nR = 14, rr = (BE_BORE - PIN_R) / 2 - 0.08, rc = (BE_BORE + PIN_R) / 2;
    for (let i = 0; i < nR; i += 1) {
      const a = cage + (i / nR) * TAU;
      const p = { x: pin.x + rc * Math.cos(a), y: pin.y + rc * Math.sin(a) };
      circle(ctx, p, rr);
      ctx.fillStyle = "#d6dce6";
      ctx.fill();
      ctx.strokeStyle = "rgba(30, 34, 42, 0.8)";
      ctx.lineWidth = 0.25;
      ctx.stroke();
    }
    const beW = st.wear.parts.bigEnd.wear;
    if (beW > 0.5) {
      circle(ctx, pin, BE_BORE);
      ctx.strokeStyle = `rgba(255, 90, 60, ${(beW - 0.5) * 2})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    // верхняя головка с масляным отверстием сверху
    circle(ctx, pistonPin, SE_OUT);
    ctx.fillStyle = steel;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.9)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    poly(ctx, [add(add(pistonPin, rd, GPIN_R - 0.2), rn, -0.9), add(add(pistonPin, rd, SE_OUT + 0.2), rn, -1.3), add(add(pistonPin, rd, SE_OUT + 0.2), rn, 1.3), add(add(pistonPin, rd, GPIN_R - 0.2), rn, 0.9)]);
    ctx.fillStyle = "#1d222b";
    ctx.fill();
  }

  /** Шатунная шейка с выходом сверления и поршневой палец (полый). */
  function drawPins(ctx, st, pin, pistonPin, webA) {
    circle(ctx, pin, PIN_R);
    ctx.fillStyle = "#c9d0db";
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.8)";
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // радиальное отверстие смазки в шейке, смотрит наружу от оси вала
    const o = { x: pin.x + (PIN_R - 2) * Math.cos(webA), y: pin.y + (PIN_R - 2) * Math.sin(webA) };
    circle(ctx, o, 1.5);
    ctx.fillStyle = oilColor(st.thermal.oil, 0.95);
    ctx.fill();
    circle(ctx, pistonPin, GPIN_R);
    ctx.fillStyle = "#c9d0db";
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.8)";
    ctx.stroke();
    circle(ctx, pistonPin, GPIN_R - 3);
    ctx.fillStyle = "#3a404c";
    ctx.fill();
  }

  /* ───────────── Поршень ───────────── */
  /*
   * Кованый поршень YZ250F Ø77 в разрезе по оси цилиндра (плоскость разреза ⟂ пальцу):
   * купол под шатровую камеру с выборками под тарелки клапанов, тонкое днище (~5 мм),
   * кольцевой пояс — верхнее компрессионное 0.8 мм, второе 1.0 мм, маслосъёмное 2.0 мм
   * (два диска с расширителем, дренаж внутрь), короткая юбка-«слиппер» с антифрикционным покрытием.
   * Внутри поршень полый: за плоскостью разреза видна мостиковая коробка — стенка, связывающая
   * бобышку пальца с юбками, рёбра от бобышки к днищу; спереди — верхняя головка шатуна.
   */
  const PST = {
    topLand: 4.0,                     // высота огневого пояса
    crownT: 5.2,                      // толщина днища по оси
    beltIn: HB - 5.6,                 // внутренняя стенка кольцевого пояса
    beltBot: 16.6,                    // низ кольцевого пояса от днища
    skirtT: 2.3,                      // толщина юбки
    skirtBelowPin: 19,                // юбка уходит ниже оси пальца
    bossR: GPIN_R + 5.5,              // бобышка пальца
  };
  function crownSurf(w, crownU) {
    let h = crownU + DOME * roofH(w);
    for (const V of [VALVE.in, VALVE.ex]) {
      const dw = Math.abs(w - V.w) - (V.D / 2 - 1.5);
      if (dw < 1.2) h -= 1.2 * (dw <= 0 ? 1 : 1 - dw / 1.2);
    }
    return h;
  }
  /** Нижняя поверхность днища: повторяет купол, у стенок — галтель в кольцевой пояс. */
  function crownUnder(w, crownU) {
    const f = Math.max(0, (Math.abs(w) - (PST.beltIn - 7)) / 7);
    return crownU - PST.crownT + 0.3 * roofH(w) - 3.2 * f * f;
  }
  function pistonDims(crownU, uPin) {
    const R0 = HBc - 0.3;              // кольцевой пояс
    const RS = HBc - 0.45;             // юбка (бочкообразная, зазор в зеркале)
    const skirtU = uPin - PST.skirtBelowPin;
    const skIn = RS - PST.skirtT;
    const beltU = crownU - PST.beltBot;
    return { R0, RS, skirtU, skIn, beltU };
  }
  /** Задний план: внутренняя стенка коробки и бобышка (за плоскостью разреза) — рисуется до шатуна. */
  function drawPistonBack(ctx, st, crownU, uPin) {
    const th = st.thermal;
    const { skirtU, skIn, beltU } = pistonDims(crownU, uPin);
    const bi = PST.beltIn;
    const bR = PST.bossR;
    // контур стенки: низ днища, внутренние стенки пояса и юбки, нижняя кромка — арка над бобышкой
    const pts = [];
    for (let i = 0; i <= 24; i += 1) {
      const w = lerp(-bi, bi, i / 24);
      pts.push(P(crownUnder(w, crownU), w));
    }
    pts.push(P(beltU - 1, bi), P(beltU - 2, skIn), P(skirtU + 4, skIn));
    // нижняя кромка: от юбки поднимается к бобышке и огибает её снизу
    const edge = [];
    for (let i = 0; i <= 10; i += 1) {
      const t = i / 10;
      const w = lerp(skIn, bR + 1.5, t);
      edge.push([skirtU + 4 + (uPin - 4 - (skirtU + 4)) * Math.sin(t * Math.PI / 2), w]);
    }
    for (const [u, w] of edge) pts.push(P(u, w));
    for (let i = 1; i < 12; i += 1) {
      const a = -0.25 * Math.PI - (i / 12) * 0.5 * Math.PI;  // низ бобышки
      pts.push(P(uPin + bR * Math.sin(a) * 1.02, bR * Math.cos(a) * 1.25));
    }
    for (let i = edge.length - 1; i >= 0; i -= 1) pts.push(P(edge[i][0], -edge[i][1]));
    pts.push(P(skirtU + 4, -skIn), P(beltU - 2, -skIn), P(beltU - 1, -bi));
    poly(ctx, pts);
    const g = ctx.createLinearGradient(P(crownU, -HB).x, P(crownU, -HB).y, P(crownU, HB).x, P(crownU, HB).y);
    g.addColorStop(0, metalColor(th.crown, [78, 84, 96]));
    g.addColorStop(0.5, metalColor(th.crown, [112, 118, 130]));
    g.addColorStop(1, metalColor(th.crown, [74, 80, 92]));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.7)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    // рёбра жёсткости от бобышки к днищу
    for (const sd of [-1, 1]) {
      const w0 = sd * (GPIN_R + 2.5), w1 = sd * (GPIN_R + 5.5);
      poly(ctx, [P(uPin + bR - 3, w0), P(crownUnder(w0 * 1.1, crownU) + 0.2, w0 * 1.1),
        P(crownUnder(w1 * 1.25, crownU) + 0.2, w1 * 1.25), P(uPin + 5, w1 + sd * 0.8)]);
      ctx.fillStyle = metalColor(th.crown, [124, 130, 142]);
      ctx.fill();
      ctx.strokeStyle = "rgba(20, 24, 32, 0.45)";
      ctx.lineWidth = 0.3;
      ctx.stroke();
    }
    // бобышка пальца с расточкой и канавкой стопорного кольца
    circle(ctx, P(uPin, 0), bR);
    const bg = ctx.createRadialGradient(P(uPin + 4, -4).x, P(uPin + 4, -4).y, 2, P(uPin, 0).x, P(uPin, 0).y, bR);
    bg.addColorStop(0, metalColor(th.crown, [176, 182, 194]));
    bg.addColorStop(1, metalColor(th.crown, [118, 124, 136]));
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.6)";
    ctx.lineWidth = 0.35;
    ctx.stroke();
    circle(ctx, P(uPin, 0), GPIN_R + 1.4);
    ctx.strokeStyle = "rgba(20, 24, 32, 0.55)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // смазочное отверстие сверху бобышки (масло с днища стекает на палец)
    poly(ctx, rectAxis(uPin + GPIN_R + 0.5, uPin + bR + 0.2, -0.7, 0.7));
    ctx.fillStyle = oilColor(th.oil, 0.3 + 0.6 * clamp(st.oil.supply.piston, 0, 1));
    ctx.fill();
  }
  /** Сечение: днище, кольцевой пояс с кольцами и юбки — поверх шатуна. */
  /** Трещины днища от детонации и прогар (дыра с оплавленной кромкой). */
  function drawPistonDamage(ctx, st, crownU) {
    const rg = st.wear.parts.rings;
    const holed = rg.broken && rg.cause.includes("днище");
    const dmg = holed ? 1 : rg.damage;
    if (dmg > 0.12) {
      const n = Math.round(2 + 6 * dmg);
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        let w = ((i * 41) % 29) / 29 * (HBc * 1.4) - HBc * 0.7;
        let u = crownSurf(w, crownU) - 0.2;
        ctx.moveTo(P(u, w).x, P(u, w).y);
        const steps = 2 + Math.round(3 * dmg);
        for (let k = 0; k < steps; k += 1) {
          w += (((i + k) * 17) % 7 - 3) * 0.6;
          u -= 1 + ((i * 3 + k) % 3) * 0.7 * dmg;
          const q = P(u, w);
          ctx.lineTo(q.x, q.y);
        }
      }
      ctx.strokeStyle = `rgba(30, 22, 20, ${0.45 + 0.4 * dmg})`;
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
    if (holed) {
      const c = P(crownSurf(-6, crownU) - 2.4, -6);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(Math.atan2(nx.y, nx.x));
      ctx.beginPath();
      for (let i = 0; i <= 14; i += 1) {
        const a = (i / 14) * TAU, r = 1 + 0.3 * ((i * 5) % 3);
        ctx.lineTo(Math.cos(a) * 7 * r * 0.75, Math.sin(a) * 2.6 * r);
      }
      ctx.closePath();
      ctx.fillStyle = "rgb(14, 14, 18)";
      ctx.fill();
      ctx.strokeStyle = "rgba(230, 160, 90, 0.85)";
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawPiston(ctx, st, crownU, uPin) {
    const th = st.thermal;
    const { R0, RS, skirtU, skIn, beltU } = pistonDims(crownU, uPin);
    const bi = PST.beltIn;
    const outer = [];
    for (let i = 0; i <= 30; i += 1) {
      const w = lerp(-R0, R0, i / 30);
      outer.push(P(crownSurf(w, crownU), w));
    }
    const under = [];
    for (let i = 24; i >= 0; i -= 1) {
      const w = lerp(-bi, bi, i / 24);
      under.push(P(crownUnder(w, crownU), w));
    }
    // П-образное сечение: купол → правая стенка (пояс, юбка) → низ днища → левая стенка
    const body = outer.concat([
      P(beltU, R0), P(beltU - 0.8, RS), P(skirtU + 2.5, RS), P(skirtU, RS - 1.2), P(skirtU, skIn),
      P(beltU - 2, skIn), P(beltU - 1, bi),
    ], under, [
      P(beltU - 1, -bi), P(beltU - 2, -skIn), P(skirtU, -skIn), P(skirtU, -(RS - 1.2)), P(skirtU + 2.5, -RS),
      P(beltU - 0.8, -RS), P(beltU, -R0),
    ]);
    poly(ctx, body);
    const pg = ctx.createLinearGradient(P(crownU, -HB).x, P(crownU, -HB).y, P(crownU, HB).x, P(crownU, HB).y);
    pg.addColorStop(0, metalColor(th.crown, [158, 164, 176]));
    pg.addColorStop(0.45, metalColor(th.crown, [212, 216, 226]));
    pg.addColorStop(1, metalColor(th.crown, [150, 156, 168]));
    ctx.fillStyle = pg;
    ctx.fill();
    ctx.strokeStyle = "rgba(20, 24, 32, 0.9)";
    ctx.lineWidth = 0.45;
    ctx.stroke();
    // антифрикционное покрытие юбки (тёмная полоса по наружной поверхности)
    for (const sd of [-1, 1]) {
      poly(ctx, rectAxis(skirtU + 2.5, beltU - 1.4, sd * (RS - 0.55), sd * RS));
      ctx.fillStyle = "rgba(44, 48, 56, 0.85)";
      ctx.fill();
    }
    // плёнка масла от форсунки на нижней стороне днища
    poly(ctx, under, false);
    ctx.strokeStyle = oilColor(th.oil, 0.15 + 0.7 * clamp(st.oil.supply.piston, 0, 1));
    ctx.lineWidth = 0.6;
    ctx.stroke();
    // нагар на днище
    poly(ctx, outer, false);
    ctx.strokeStyle = `rgba(40, 32, 26, ${0.25 + 0.4 * clamp((th.crown - 450) / 200, 0, 1)})`;
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // канавки и кольца
    const ringW = st.wear.parts.rings.wear;
    const t0 = crownU - PST.topLand;
    const grooves = [[t0, 0.8, "top"], [t0 - 4.0, 1.0, "2nd"], [crownU - 13.6, 2.0, "oil"]];
    for (const [u0, hgt, kind] of grooves) {
      for (const sd of [-1, 1]) {
        poly(ctx, rectAxis(u0 - hgt - 0.05, u0 + 0.05, sd * (HBc - 3.4), sd * (HBc - 0.3)));
        ctx.fillStyle = "#14181f";
        ctx.fill();
        if (kind === "oil") {
          for (const uu of [u0 - 0.3, u0 - hgt + 0.3]) {
            poly(ctx, rectAxis(uu - 0.25, uu + 0.25, sd * (HBc - 2.6), sd * (HBc - 0.02)));
            ctx.fillStyle = "#9aa3b2";
            ctx.fill();
          }
          // расширитель
          ctx.beginPath();
          for (let k = 0; k <= 6; k += 1) {
            const q = P(u0 - hgt / 2 + (k % 2 ? 0.4 : -0.4), sd * (HBc - 3.1 + k * 0.4));
            if (k === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
          }
          ctx.strokeStyle = "#c08a5a";
          ctx.lineWidth = 0.35;
          ctx.stroke();
          // дренажное отверстие сквозь стенку пояса внутрь поршня
          poly(ctx, rectAxis(u0 - hgt / 2 - 0.45, u0 - hgt / 2 + 0.45, sd * (HBc - 3.4), sd * (bi - 0.1)));
          ctx.fillStyle = "#14181f";
          ctx.fill();
        } else {
          // компрессионные: верхнее — прямоугольное с бочкой, второе — конусное (скребковая кромка снизу)
          const q = kind === "top"
            ? rectAxis(u0 - hgt + 0.06, u0 - 0.06, sd * (HBc - 3.1), sd * (HBc - 0.02))
            : [P(u0 - 0.06, sd * (HBc - 3.1)), P(u0 - 0.06, sd * (HBc - 0.35)), P(u0 - hgt + 0.06, sd * (HBc - 0.02)), P(u0 - hgt + 0.06, sd * (HBc - 3.1))];
          poly(ctx, q);
          ctx.fillStyle = kind === "top" ? (ringW > 0.6 ? "#8a6a50" : "#59606e") : "#3c424e";
          ctx.fill();
        }
      }
    }
    // масляный клин между юбкой и зеркалом
    for (const sd of [-1, 1]) {
      poly(ctx, rectAxis(skirtU + 2.5, beltU - 0.8, sd * RS, sd * HBc));
      ctx.fillStyle = oilColor(th.oil, 0.25 + 0.6 * clamp(st.oil.supply.piston, 0, 1));
      ctx.fill();
    }
  }

  /* ───────────── Цепь ГРМ ───────────── */
  function beltPath(circles) {
    // Огибающая выпуклой цепочки окружностей (обход против часовой стрелки).
    const n = circles.length;
    const tangents = [];
    for (let i = 0; i < n; i += 1) {
      const a = circles[i], b = circles[(i + 1) % n];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const off = Math.asin((a.r - b.r) / d);
      const na = ang - Math.PI / 2 - off; // внешняя касательная справа по ходу (для обхода CCW)
      tangents.push({
        p0: { x: a.x + a.r * Math.cos(na), y: a.y + a.r * Math.sin(na) },
        p1: { x: b.x + b.r * Math.cos(na), y: b.y + b.r * Math.sin(na) },
        a0: na, a1: na,
      });
    }
    const pts = [];
    for (let i = 0; i < n; i += 1) {
      const t = tangents[i];
      pts.push(t.p0, t.p1);
      const c = circles[(i + 1) % n];
      const t2 = tangents[(i + 1) % n];
      let a0 = t.a1, a1 = t2.a0;
      while (a1 < a0) a1 += TAU;
      const steps = Math.max(2, Math.ceil(((a1 - a0) * c.r) / 4));
      for (let k = 1; k < steps; k += 1) {
        const a = lerp(a0, a1, k / steps);
        pts.push({ x: c.x + c.r * Math.cos(a), y: c.y + c.r * Math.sin(a) });
      }
    }
    pts.push(pts[0]);
    const cum = [0];
    for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return { pts, cum, len: cum[cum.length - 1] };
  }
  function pointAt(path, s) {
    s = ((s % path.len) + path.len) % path.len;
    let lo = 0, hi = path.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path.cum[m] <= s) lo = m; else hi = m; }
    const t = (s - path.cum[lo]) / Math.max(1e-9, path.cum[hi] - path.cum[lo]);
    const a = path.pts[lo], b = path.pts[hi];
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), dx: b.x - a.x, dy: b.y - a.y };
  }
  let chainCache = null;
  const EDIT = { handles: [], hitR: 6 };   // точки режима сборки (последний кадр)
  let PART_R = 0.9;   // радиус частицы газа, мм (ползунок «Размер частиц» во вкладке «Физика»)
  function getChain(st) {
    const stretch = st.wear.parts.chain.wear;
    const key = stretch.toFixed(3);
    if (chainCache && chainCache.key === key) return chainCache.path;
    // Обход CCW: коленвал → ветвь со стороны выпуска вверх (прямая, внутри контура цилиндра) → выпуск →
    // впуск → ветвь со стороны впуска вниз, её поджимает башмак пружинного натяжителя.
    const circles = [
      { x: 0, y: 0, r: CRANK_SPR_R },
      { x: VALVE.ex.camC.x, y: VALVE.ex.camC.y, r: SPROCKET_R },
      { x: VALVE.in.camC.x, y: VALVE.in.camC.y, r: SPROCKET_R },
    ];
    const path = beltPath(circles);
    chainCache = { key, path, stretch };
    return path;
  }

  /*
   * Пружинный натяжитель цепи ГРМ (как у YZ250F — в задней стенке цилиндра под карбюратором):
   * корпус ввёрнут снаружи и держится фланцем на двух болтах, внутри — пружина и плунжер с
   * храповиком (обратно не уходит). Плунжер давит на башмак; по мере вытяжки цепи выдвигается.
   */
  const TEN_U = DECK - 30;
  function drawChainTensioner(ctx, st) {
    const runW = chainCache.runW;
    if (!runW) return;
    const stretch = chainCache.stretch || 0;
    const wShoe = runW(TEN_U) - 7.6;                 // наружная поверхность башмака
    const wOut = -(HB + CYL_WALL + 30);              // фланец корпуса — за кромкой рёбер
    const ext = st.chain ? st.chain.ext : 2.5 + 8 * stretch;   // вылет плунжера из корпуса
    const hw = 6;                                    // радиус корпуса
    const bodyIn = wShoe - ext;
    const edge = "rgba(14, 19, 28, 0.9)";
    // корпус
    poly(ctx, rectAxis(TEN_U - hw, TEN_U + hw, bodyIn, wOut));
    ctx.fillStyle = castColor(st.thermal.liner, 1.05);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // полость корпуса (разрез): пружина и плунжер
    const cavIn = bodyIn + 1.2, cavOut = wOut + 3;
    poly(ctx, rectAxis(TEN_U - hw + 1.1, TEN_U + hw - 1.1, cavIn, cavOut));
    ctx.fillStyle = "#1b2029";
    ctx.fill();
    // плунжер: от башмака внутрь корпуса
    const plTip = wShoe - 0.2;
    const plEnd = bodyIn - 9;
    poly(ctx, rectAxis(TEN_U - 3, TEN_U + 3, plTip, plEnd));
    ctx.fillStyle = "#c9d0db";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.35;
    ctx.stroke();
    // храповые зубцы на плунжере
    ctx.beginPath();
    for (let w = bodyIn - 1; w > plEnd + 1; w -= 1.4) {
      const q0 = P(TEN_U + 3, w), q1 = P(TEN_U + 1.8, w - 0.7);
      ctx.moveTo(q0.x, q0.y); ctx.lineTo(q1.x, q1.y);
    }
    ctx.strokeStyle = "rgba(60, 66, 78, 0.9)";
    ctx.lineWidth = 0.3;
    ctx.stroke();
    if (st.settings.tensioner === "manual") {
      // Ручной натяжитель: винт с контргайкой давит на плунжер напрямую, пружины нет.
      poly(ctx, rectAxis(TEN_U - 2.2, TEN_U + 2.2, plEnd, wOut - 9));
      ctx.fillStyle = "#b9c1cd";
      ctx.fill();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 0.3;
      ctx.stroke();
      ctx.beginPath();
      for (let w = plEnd - 0.5; w > wOut - 8; w -= 0.9) {
        const q0 = P(TEN_U - 2.2, w), q1 = P(TEN_U + 2.2, w - 0.45);
        ctx.moveTo(q0.x, q0.y); ctx.lineTo(q1.x, q1.y);
      }
      ctx.strokeStyle = "rgba(60, 66, 78, 0.8)";
      ctx.lineWidth = 0.25;
      ctx.stroke();
      // контргайка и головка винта снаружи
      poly(ctx, rectAxis(TEN_U - 5, TEN_U + 5, wOut - 4, wOut - 7.5));
      ctx.fillStyle = "#8f98a8";
      ctx.fill();
      ctx.stroke();
      poly(ctx, rectAxis(TEN_U - 1.4, TEN_U + 1.4, wOut - 7.5, wOut - 9.5));
      ctx.fillStyle = "#2a2f39";
      ctx.fill();
      return;
    }
    // пружина между плунжером и пробкой — сжимается тем меньше, чем больше вылет
    ctx.beginPath();
    const turns = 7;
    for (let i = 0; i <= turns * 2; i += 1) {
      const w = lerp(plEnd, cavOut, i / (turns * 2));
      const q = P(TEN_U + (i % 2 ? 3.4 : -3.4), w);
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    }
    ctx.strokeStyle = "#b8c2cf";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // фланец с двумя болтами и пробка
    poly(ctx, rectAxis(TEN_U - 13, TEN_U + 13, wOut + 3, wOut - 0.6));
    ctx.fillStyle = castColor(st.thermal.liner, 1.1);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    for (const sd of [-1, 1]) {
      const b = P(TEN_U + sd * 9.5, wOut - 0.6);
      boltHead(ctx, b.x, b.y, 2.4);
    }
    poly(ctx, rectAxis(TEN_U - 3.5, TEN_U + 3.5, wOut - 0.6, wOut - 4));
    ctx.fillStyle = "#8f98a8";
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.4;
    ctx.stroke();
  }

  function drawChainAndSprockets(ctx, st) {
    const path = getChain(st);
    const th = st.th;
    const thCam = FS.camAngle(st);
    const chainBroken = st.wear.parts.chain.broken;
    // звёздочки распредвалов (позади головки)
    for (const k of ["in", "ex"]) {
      const V = VALVE[k];
      const shift = FS.camShift(st, k);
      circle(ctx, V.camC, SPROCKET_R + 2.5);
      ctx.fillStyle = "rgba(60,68,84,0.55)";
      ctx.fill();
      const teeth = CAM_TEETH;
      const a0 = thCam / 2 - shift / 2;
      ctx.beginPath();
      for (let i = 0; i < teeth; i += 1) {
        const a = a0 + (i / teeth) * TAU;
        ctx.moveTo(V.camC.x + (SPROCKET_R - 1) * Math.cos(a), V.camC.y + (SPROCKET_R - 1) * Math.sin(a));
        ctx.lineTo(V.camC.x + (SPROCKET_R + 2.5) * Math.cos(a), V.camC.y + (SPROCKET_R + 2.5) * Math.sin(a));
      }
      ctx.strokeStyle = "rgba(150,160,180,0.6)";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // метка ГРМ на звёздочке
      const m = { x: V.camC.x + (SPROCKET_R - 6) * Math.cos(a0 + Math.PI / 2), y: V.camC.y + (SPROCKET_R - 6) * Math.sin(a0 + Math.PI / 2) };
      circle(ctx, m, 2);
      ctx.fillStyle = k === "in" ? "#7fd0ff" : "#ffb070";
      ctx.fill();
    }
    // башмак натяжителя — снаружи ветви со стороны впуска, качается на оси у картера
    const leftRun = path.pts.filter((q) => Wc(q) < -5 && U(q) > -10 && U(q) < CAM_U).sort((p1, p2) => U(p1) - U(p2));
    const runW = (u) => {
      for (let i = 1; i < leftRun.length; i += 1) {
        const p0 = leftRun[i - 1], p1 = leftRun[i];
        if (U(p1) >= u) return lerp(Wc(p0), Wc(p1), (u - U(p0)) / Math.max(1e-6, U(p1) - U(p0)));
      }
      return leftRun.length ? Wc(leftRun[leftRun.length - 1]) : -HB;
    };
    chainCache.runW = runW;
    {
      const B0 = 46, B1 = DECK + 34;
      const pts = [];
      for (let i = 0; i <= 12; i += 1) {
        const u = lerp(B0, B1, i / 12);
        pts.push([u, runW(u) - 3.4]);
      }
      const outer = pts.map(([u, w]) => P(u, w - 4.2));
      const inner = pts.map(([u, w]) => P(u, w)).reverse();
      poly(ctx, outer.concat(inner));
      ctx.fillStyle = st.wear.parts.tensioner.wear > 0.7 ? "rgb(150,104,80)" : "rgb(86,80,74)";   // пластик по стальной основе
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
      ctx.lineWidth = 0.4;
      ctx.stroke();
      // ось качания башмака
      const piv = P(B0 + 3, runW(B0 + 3) - 5.5);
      circle(ctx, piv, 3);
      ctx.fillStyle = "#9aa3b2";
      ctx.fill();
      ctx.stroke();
    }
    // звенья
    const pitch = CHAIN_PITCH;
    const off = (th * CRANK_SPR_R) % (pitch * 2);
    ctx.lineCap = "butt";
    if (chainBroken) {
      // Оборванная цепь: свисает со звёздочки коленвала и лежит грудой на дне картера.
      const pile = [];
      for (let i = 0; i < 46; i += 1) {
        const t = i / 45;
        const x = lerp(-6, 40, t) + 9 * Math.sin(i * 1.7) * t;
        const y = lerp(-CRANK_SPR_R, -92, Math.min(1, t * 1.6)) + (t > 0.6 ? 3 * Math.sin(i * 2.3) : 0);
        pile.push({ x, y });
      }
      for (let i = 1; i < pile.length; i += 1) {
        const a = pile[i - 1], b = pile[i];
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = i & 1 ? "#9aa3b4" : "#6f7889";
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
    }
    // Провисшая цепь хлещет: свободная ветвь (со стороны выпуска) выгибается.
    const ch = st.chain;
    const sagAmp = chainBroken ? 0 : clamp((ch.slack || 0) * 1.6, 0, 7) * (Math.abs(st.omega) > 30 ? 0.6 + 0.4 * Math.sin(st.th * 1.5) : 1);
    for (let s = chainBroken ? path.len : -off; s < path.len; s += pitch) {
      const p = pointAt(path, s);
      if (sagAmp > 0.05) {
        const wq = Wc(p), uq = U(p);
        if (wq > 4 && uq > 20 && uq < CAM_U - 25) {
          const t = clamp((uq - 20) / (CAM_U - 45), 0, 1);
          const o = sagAmp * Math.sin(Math.PI * t);
          p.x += nx.x * o; p.y += nx.y * o;
        }
      }
      const d = Math.hypot(p.dx, p.dy) || 1;
      const ux = p.dx / d, uy = p.dy / d;
      ctx.beginPath();
      ctx.moveTo(p.x - ux * 2.6, p.y - uy * 2.6);
      ctx.lineTo(p.x + ux * 2.6, p.y + uy * 2.6);
      ctx.strokeStyle = (Math.round((s + off) / pitch) & 1) ? "#9aa3b4" : "#6f7889";
      ctx.lineWidth = 3.2;
      ctx.stroke();
    }
    drawChainTensioner(ctx, st);
    // ведущая звёздочка коленвала
    circle(ctx, { x: 0, y: 0 }, CRANK_SPR_R);
    ctx.fillStyle = "rgba(90,98,114,0.9)";
    ctx.fill();
  }

  /* ───────────── Масляный насос ───────────── */
  function lobed(ctx, c, rBase, amp, lobes, ang) {
    ctx.beginPath();
    for (let i = 0; i <= 64; i += 1) {
      const a = (i / 64) * TAU;
      const r = rBase + amp * Math.cos(lobes * (a - ang));
      const x = c.x + r * Math.cos(a), y = c.y + r * Math.sin(a);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
  function drawPump(ctx, st) {
    const a = st.oil.pumpAngle;
    const c = PUMP;
    circle(ctx, c, c.r + 4);
    ctx.fillStyle = "#3a414f";
    ctx.fill();
    const ecc = 2.2;
    const co = { x: c.x + ecc * Math.cos(a), y: c.y + ecc * Math.sin(a) };
    lobed(ctx, c, c.r - 1.5, 1.6, 5, (a * 4) / 5);
    ctx.fillStyle = oilColor(st.thermal.oil, 0.9);
    ctx.fill();
    ctx.strokeStyle = "#a8b0be";
    ctx.lineWidth = 1;
    ctx.stroke();
    lobed(ctx, co, c.r - 6.2, 1.9, 4, a);
    ctx.fillStyle = "#9aa3b2";
    ctx.fill();
    circle(ctx, co, 2.4);
    ctx.fillStyle = "#3d4454";
    ctx.fill();
  }

  /* ───────────── Масляные каналы (сеть — js/fourstroke/fs-oil.js) ───────────── */
  // Маслоприёмник с сеткой в поддоне → насос → фильтр в приливе картера → магистраль в стенке картера.
  // От магистрали: подача в торец коленвала (канал в крышке) → сверление в щеке → шатунный подшипник;
  // форсунка охлаждения поршня; стояк в стенке цилиндра → головка → постель впускного вала →
  // галерея в крышке постелей (форсунки на кулачки) → постель выпускного вала.
  const arcPts = (r, a0, a1, n) => {
    const o = [];
    for (let i = 0; i <= n; i += 1) { const a = (a0 + ((a1 - a0) * i) / n) * DEG; o.push({ x: r * Math.cos(a), y: r * Math.sin(a) }); }
    return o;
  };
  const OIL_A = { x: 73 * Math.cos(163 * DEG), y: 73 * Math.sin(163 * DEG) };
  const OIL_J = { x: 73 * Math.cos(125 * DEG), y: 73 * Math.sin(125 * DEG) };
  const PICKUP = { x: 12, y: -94 };
  const JET = P(57, -(HB - 1.5));
  // Подача в головку и слив — зеркально: стояк по стороне впуска, слив по стороне выпуска.
  // В цилиндре оба идут в приливах стенки (w = ∓(HB+8.5)), на верхнем фланце цилиндра уходят наружу
  // на ось OIL_HW и дальше прямо вверх (вниз) сквозь головку — мимо расточек стаканов и гаек шпилек.
  // Через газовые каналы головки они проходят за плоскостью разреза (рисуются полупрозрачно).
  const OIL_HW = HB + 15.5;
  const BOSS_W = HB + 8.5;
  const JOG_U = DECK - FLANGE_H / 2;
  const OIL_SEGS = [
    { id: "p2f", d: 6, keep: true, pts: [{ x: PUMP.x - 8, y: PUMP.y }, { x: -100, y: -78 }, { x: -100, y: -40 }, { x: FILTER.x, y: -28 }, { x: FILTER.x, y: FILTER.y - FILTER.r + 1 }] },
    { id: "filter", parent: "p2f", d: 38.5, len: 30, keep: true },
    { id: "gal1", parent: "filter", d: 6, pts: [{ x: FILTER.x, y: FILTER.y + FILTER.r - 1 }, { x: -110, y: 22 }, { x: -88, y: 24 }, OIL_A] },
    { id: "crankFeed", parent: "gal1", d: 5, front: true, pts: [OIL_A, { x: -52, y: 13 }, { x: -16, y: 2 }, { x: 0, y: 0 }], cons: { key: "mains", share: 0.18 } },
    { id: "crankDrill", parent: "crankFeed", d: 4, len: R, spin: true, cons: { key: "bigEnd", share: 0.45 } },
    { id: "gal2", parent: "gal1", d: 6, pts: arcPts(73, 163, 125, 14) },
    { id: "jet", parent: "gal2", d: 3, pts: [OIL_J, JET], cons: { key: "jet", share: 0.12 } },
    { id: "riser", parent: "gal2", d: 4.5, elev: true, pts: [OIL_J, P(64, -BOSS_W), P(JOG_U, -BOSS_W), P(JOG_U, -OIL_HW), P(FLOOR_U, -OIL_HW)] },
    { id: "headIn", parent: "riser", d: 4, elev: true, head: true, pts: [P(FLOOR_U, -OIL_HW), P(VALVE.in.camU, -OIL_HW), P(VALVE.in.camU, VALVE.in.camW - RJ + 0.5)], cons: { key: "camIn", share: 0.08, head: true } },
    { id: "cap", parent: "headIn", d: 4, elev: true, head: true, pts: [P(VALVE.in.camU + RJ - 0.5, VALVE.in.camW), P(CAP_TOP - 4.5, VALVE.in.camW), P(CAP_TOP - 4.5, VALVE.ex.camW)], cons: { key: "lobes", share: 0.09, head: true } },
    { id: "capEx", parent: "cap", d: 4, elev: true, head: true, pts: [P(CAP_TOP - 4.5, VALVE.ex.camW), P(VALVE.ex.camU + RJ - 0.5, VALVE.ex.camW)], cons: { key: "camEx", share: 0.08, head: true } },
  ];
  for (const sg of OIL_SEGS) {
    if (!sg.pts) continue;
    sg.cum = [0];
    for (let i = 1; i < sg.pts.length; i += 1) sg.cum.push(sg.cum[i - 1] + Math.hypot(sg.pts[i].x - sg.pts[i - 1].x, sg.pts[i].y - sg.pts[i - 1].y));
    sg.L = sg.cum[sg.cum.length - 1];
  }
  const OIL_DEF = OIL_SEGS.map((sg) => ({
    id: sg.id, parent: sg.parent, d: sg.d / 1000, len: (sg.len || sg.L) / 1000,
    elev: Boolean(sg.elev), keep: Boolean(sg.keep), spin: Boolean(sg.spin), cons: sg.cons,
  }));
  // Описание сети каналов — данные для физики: сеть строит сама физика (fs-physics.js, update),
  // с первого тика и без отрисовки — иначе масло зависело бы от того, был ли уже кадр.
  root.FourStrokeOilDef = OIL_DEF;
  const OIL_BY = {};
  for (const sg of OIL_SEGS) OIL_BY[sg.id] = sg;
  function ensureOilNet(st) {
    if (!st.oilNet && root.FourStrokeOil) st.oilNet = root.FourStrokeOil.create(OIL_DEF, st.oil);
    return st.oilNet;
  }

  function strokePts(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }
  /** Начальный участок ломаной длиной Lp. */
  function headOf(pts, cum, Lp) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i += 1) {
      if (cum[i] <= Lp) { out.push(pts[i]); continue; }
      const t = (Lp - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
      out.push({ x: lerp(pts[i - 1].x, pts[i].x, t), y: lerp(pts[i - 1].y, pts[i].y, t) });
      break;
    }
    return out;
  }
  const oilVis = { phase: {}, drops: [], carry: {}, drain: null, wave: 0 };
  /**
   * Канал: расточка в литье (тёмная, с воздухом), масло заполняет её от входа на долю f, по маслу
   * бегут светлые штрихи со скоростью потока v = Q/A (реальной, с учётом скорости времени).
   */
  function drawOilChannel(ctx, st, sg, pts, cum, L, dtVis, alpha = 1) {
    const net = st.oilNet;
    const ns = net ? net.byId[sg.id] : null;
    const f = ns ? ns.f : 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(8, 10, 14, 0.9)";
    ctx.lineWidth = sg.d + 1.3;
    strokePts(ctx, pts);
    ctx.strokeStyle = "#1b2029";
    ctx.lineWidth = sg.d;
    strokePts(ctx, pts);
    if (f > 0.003) {
      const sub = f >= 0.999 ? pts : headOf(pts, cum, f * L);
      const subCum = f >= 0.999 ? cum : null;
      ctx.strokeStyle = oilColor(st.thermal.oil, 0.96);
      ctx.lineWidth = sg.d - 0.5;
      strokePts(ctx, sub);
      const v = ns ? (ns.Qin / ns.A) * 1000 : 0; // мм/с
      const ph = (oilVis.phase[sg.id] || 0) + v * dtVis;
      oilVis.phase[sg.id] = ph % 1e6;
      const step = v * dtVis;
      if (v > 0.2) {
        // штрихи сливаются в сплошной поток, когда за кадр уходят дальше шага рисунка
        const a = clamp(1.25 - step / 9, 0.12, 0.7);
        ctx.setLineDash([2.4, 4.6]);
        ctx.lineDashOffset = -ph;
        ctx.strokeStyle = `rgba(255, 236, 170, ${a})`;
        ctx.lineWidth = Math.max(0.6, sg.d * 0.36);
        strokePts(ctx, sub);
        ctx.setLineDash([]);
      }
      if (st.oil.aer > 0.05) {
        // пена: пузырьки воздуха
        ctx.fillStyle = "rgba(240, 232, 210, 0.8)";
        const n = Math.floor(st.oil.aer * 10);
        const Ls = f * L;
        for (let i = 0; i < n; i += 1) {
          const s = (((ph * 0.9 + i * 13.7) % Ls) + Ls) % Ls;
          const q = headOf(pts, subCum || cum, s);
          const e = q[q.length - 1];
          circle(ctx, e, Math.min(1.1, sg.d * 0.18));
          ctx.fill();
        }
      }
      if (f < 0.999) {
        // мениск на фронте
        const e = sub[sub.length - 1];
        circle(ctx, e, (sg.d - 0.5) / 2);
        ctx.fillStyle = "rgba(255, 238, 190, 0.55)";
        ctx.fill();
      }
    }
    ctx.restore();
  }
  function drawOilSeg(ctx, st, id, dtVis, alpha) {
    const sg = OIL_BY[id];
    drawOilChannel(ctx, st, sg, sg.pts, sg.cum, sg.L, dtVis, alpha);
  }
  /**
   * Стояк и слив за газовыми каналами головки: в 3D они обходят каналы сбоку, в разрезе — «за» ними.
   * Поверх газа каналов рисуется полупрозрачная копия масляного канала с пунктирными стенками.
   */
  function drawOilBehindPorts(ctx, st, portPolys) {
    ctx.save();
    ctx.beginPath();
    for (const pl of portPolys) { pl.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); }
    ctx.clip();
    drawOilChannel(ctx, st, OIL_BY.riser, OIL_BY.riser.pts, OIL_BY.riser.cum, OIL_BY.riser.L, 0, 0.5);
    ctx.globalAlpha = 0.5;
    drawDrainChannel(ctx, st, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([1.6, 1.4]);
    ctx.strokeStyle = "rgba(220, 228, 240, 0.55)";
    ctx.lineWidth = 0.35;
    for (const [w, d] of [[-OIL_HW, OIL_BY.riser.d], [OIL_HW, DRAIN.d]]) {
      for (const e of [-1, 1]) {
        const a = P(DECK, w + e * (d / 2 + 0.65)), b = P(FLOOR_U, w + e * (d / 2 + 0.65));
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    ctx.restore();
  }
  /**
   * Центрирующие втулки на стыке цилиндра и головки: сквозь них масло переходит в головку (стояк)
   * и обратно (слив); во втулке стояка — калиброванный жиклёр, он ограничивает подачу в головку.
   */
  function drawJointDowels(ctx, st) {
    for (const [w, d, jet] of [[-OIL_HW, OIL_BY.riser.d, true], [OIL_HW, DRAIN.d, false]]) {
      for (const e of [-1, 1]) {
        poly(ctx, rectAxis(DECK - 5, DECK + 5, w + e * (d / 2), w + e * (d / 2 + 1.3)));
        ctx.fillStyle = "#b89458";
        ctx.fill();
        ctx.strokeStyle = "rgba(40, 30, 16, 0.85)";
        ctx.lineWidth = 0.25;
        ctx.stroke();
        if (jet) {
          // жиклёр: шайба с отверстием Ø1.2 поперёк канала
          poly(ctx, rectAxis(DECK - 0.6, DECK + 0.6, w + e * 0.6, w + e * (d / 2)));
          ctx.fillStyle = "#d8b46c";
          ctx.fill();
          ctx.stroke();
        }
      }
    }
  }

  /** Фильтр: корпус в приливе картера, гофрированный бумажный элемент, масло снаружи внутрь. */
  function drawFilter(ctx, st) {
    const net = st.oilNet;
    const f = net ? net.byId.filter.f : 1;
    const c = FILTER;
    circle(ctx, c, c.r + 4.5);
    ctx.fillStyle = castColor(st.thermal.oil, 0.92);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
    circle(ctx, c, c.r);
    ctx.fillStyle = "#1b2029";
    ctx.fill();
    ctx.save();
    circle(ctx, c, c.r);
    ctx.clip();
    const lvl = c.y - c.r + 2 * c.r * f;
    ctx.fillStyle = oilColor(st.thermal.oil, 0.95);
    ctx.fillRect(c.x - c.r, c.y - c.r, 2 * c.r, lvl - (c.y - c.r));
    ctx.restore();
    // гофры элемента
    const dirty = st.oil.dirt;
    ctx.beginPath();
    for (let i = 0; i < 28; i += 1) {
      const a = (i / 28) * TAU;
      const r0 = 6.2, r1 = i % 2 ? 12.2 : 11;
      ctx.moveTo(c.x + r0 * Math.cos(a), c.y + r0 * Math.sin(a));
      ctx.lineTo(c.x + r1 * Math.cos(a), c.y + r1 * Math.sin(a));
    }
    ctx.strokeStyle = dirty > 0.6 ? "#5a4528" : `rgba(${lerp(222, 120, dirty) | 0}, ${lerp(206, 96, dirty) | 0}, ${lerp(150, 50, dirty) | 0}, 0.95)`;
    ctx.lineWidth = 0.7;
    ctx.stroke();
    circle(ctx, c, 6);
    ctx.strokeStyle = "#8d96a8";
    ctx.lineWidth = 0.9;
    ctx.stroke();
    // крышка фильтра на трёх болтах
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * TAU + 0.5;
      boltHead(ctx, c.x + (c.r + 2.4) * Math.cos(a), c.y + (c.r + 2.4) * Math.sin(a), 1.6);
    }
  }

  /** Маслоприёмник: сетка под уровнем масла, трубка к насосу. */
  function drawPickup(ctx, st, oilTop, dtVis = 0) {
    const th = st.thermal;
    const pts = [PICKUP, { x: PICKUP.x - 18, y: -88 }, { x: PUMP.x + 6, y: PUMP.y - 6 }];
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#5a6070";
    ctx.lineWidth = 7.5;
    strokePts(ctx, pts);
    ctx.strokeStyle = PICKUP.y + 3 < oilTop && st.oil.aer < 0.9 ? oilColor(th.oil, 0.95) : "#1b2029";
    ctx.lineWidth = 5;
    strokePts(ctx, pts);
    if (PICKUP.y + 3 < oilTop && (st.oil.q || 0) > 1e-8) {
      // всасывание: масло бежит из поддона к насосу со скоростью Q/A
      const v = (st.oil.q / ((Math.PI / 4) * 25e-6)) * 1000;
      const ph = ((oilVis.phase.suction || 0) + v * dtVis) % 1e6;
      oilVis.phase.suction = ph;
      ctx.setLineDash([2.4, 4.6]);
      ctx.lineDashOffset = -ph;
      ctx.strokeStyle = `rgba(255, 236, 170, ${clamp(1.25 - (v * dtVis) / 9, 0.12, 0.7)})`;
      ctx.lineWidth = 1.8;
      strokePts(ctx, pts);
      ctx.setLineDash([]);
    }
    if (st.oil.aer > 0.05) {
      const ph = oilVis.phase.p2f || 0;
      ctx.setLineDash([1, 5]);
      ctx.lineDashOffset = -ph;
      ctx.strokeStyle = "rgba(240, 232, 210, 0.9)";
      ctx.lineWidth = 1.6;
      strokePts(ctx, pts);
      ctx.setLineDash([]);
    }
    poly(ctx, [{ x: PICKUP.x - 14, y: PICKUP.y - 3 }, { x: PICKUP.x + 14, y: PICKUP.y - 3 }, { x: PICKUP.x + 14, y: PICKUP.y + 3.5 }, { x: PICKUP.x - 14, y: PICKUP.y + 3.5 }]);
    ctx.fillStyle = "rgba(60, 66, 78, 0.9)";
    ctx.fill();
    ctx.beginPath();
    for (let x = PICKUP.x - 13; x <= PICKUP.x + 13; x += 1.6) { ctx.moveTo(x, PICKUP.y - 3); ctx.lineTo(x, PICKUP.y + 3.5); }
    ctx.strokeStyle = "rgba(170, 178, 192, 0.7)";
    ctx.lineWidth = 0.3;
    ctx.stroke();
  }

  /* ───────────── Свободное масло: брызги, капли, ванночка в головке, слив по цепи ───────────── */
  const G_MM = 9810;
  const DROP_V = 3e-9;         // объём, который несёт одна нарисованная капля, м³
  function emitDrops(key, Q, dtR, ts, make, cap = 110) {
    let acc = (oilVis.carry[key] || 0) + Math.min(cap, (Math.max(0, Q) * ts) / DROP_V) * dtR;
    while (acc >= 1) {
      acc -= 1;
      if (oilVis.drops.length < 1200) oilVis.drops.push(make());
    }
    oilVis.carry[key] = acc;
  }
  /**
   * Сливной канал: из ванночки головки (со стороны выпуска) вниз по приливу в стенке цилиндра
   * в картер. Течёт самотёком — плёнкой по дну канала и каплями, канал не заполнен целиком.
   */
  const DRAIN_PTS = [P(FLOOR_U + 0.5, OIL_HW), P(JOG_U, OIL_HW), P(JOG_U, BOSS_W), P(64, BOSS_W),
    { x: 73 * Math.cos(55 * DEG), y: 73 * Math.sin(55 * DEG) }, { x: 64 * Math.cos(57 * DEG), y: 64 * Math.sin(57 * DEG) }];
  const DRAIN = (() => {
    const cum = [0];
    for (let i = 1; i < DRAIN_PTS.length; i += 1) cum.push(cum[i - 1] + Math.hypot(DRAIN_PTS[i].x - DRAIN_PTS[i - 1].x, DRAIN_PTS[i].y - DRAIN_PTS[i - 1].y));
    return { pts: DRAIN_PTS, cum, L: cum[cum.length - 1], d: 5.5 };
  })();
  function drainPath() { return DRAIN; }
  /** Сливной канал: расточка, плёнка масла по дну и бегущие вниз штрихи — по расходу слива. */
  function drawDrainChannel(ctx, st, dtVis) {
    const net = st.oilNet;
    const q = net ? net.drainQ : 0;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(8, 10, 14, 0.9)";
    ctx.lineWidth = DRAIN.d + 1.3;
    strokePts(ctx, DRAIN.pts);
    ctx.strokeStyle = "#1b2029";
    ctx.lineWidth = DRAIN.d;
    strokePts(ctx, DRAIN.pts);
    // Самотёк: канал не заполнен — по нему бежит струйка (≈0.3 м/с), толщина растёт с расходом.
    // Этим слив отличается от напорных каналов, залитых маслом целиком.
    const film = clamp(Math.sqrt(q / 6e-6), 0, 1);
    if (film > 0.02) {
      ctx.strokeStyle = oilColor(st.thermal.oil, 0.55 + 0.4 * film);
      ctx.lineWidth = 0.7 + (DRAIN.d * 0.42 - 0.7) * film;
      strokePts(ctx, DRAIN.pts);
      const ph = ((oilVis.phase.drain || 0) + 300 * dtVis) % 1e6;
      oilVis.phase.drain = ph;
      ctx.setLineDash([2, 6]);
      ctx.lineDashOffset = -ph;
      ctx.strokeStyle = `rgba(255, 236, 170, ${0.25 + 0.35 * film})`;
      ctx.lineWidth = 0.6 + DRAIN.d * 0.25 * film;
      strokePts(ctx, DRAIN.pts);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
  /*
   * Масло в поддоне — жидкость: уровень — по объёму, который остался в картере (залито минус то,
   * что сейчас в каналах, фильтре и ванночке головки), поверхность — волновое уравнение мелкой
   * воды (c = √(g·h)) с вязким затуханием: наклон при разгоне/торможении раскачивает её, капли
   * слива и брызги оставляют всплески, маслоприёмник тянет воронку.
   */
  const SUMP_N = 64, SUMP_X0 = -100, SUMP_X1 = 100, SUMP_BOT = -98, SUMP_H_PER_L = 26 / 0.95;
  const sump = { eta: new Float32Array(SUMP_N + 1), vel: new Float32Array(SUMP_N + 1), tilt: 0, base: null };
  const sumpX = (i) => SUMP_X0 + ((SUMP_X1 - SUMP_X0) * i) / SUMP_N;
  function sumpVolumeL(st) {
    const net = st.oilNet;
    let out = 0;
    if (net) out = (net.fill * net.Vtot + net.tray) * 1000;
    return Math.max(0, st.oil.level - out);
  }
  function stepSump(st, dtR, ts) {
    const target = SUMP_BOT + SUMP_H_PER_L * sumpVolumeL(st);
    // уровень меняется вместе с объёмом (масло уходит в каналы / возвращается сливом)
    sump.base = sump.base == null ? target : sump.base + (target - sump.base) * Math.min(1, dtR * ts * 4);
    const depth = Math.max(2, sump.base - SUMP_BOT);
    const tiltT = -clamp(st.dt.accelG || 0, -1, 1) * 0.06; // наклон поверхности = −a/g (с запасом под стенки)
    const dTilt = tiltT - sump.tilt;
    sump.tilt = tiltT;
    if (Math.abs(dTilt) > 1e-6) for (let i = 0; i <= SUMP_N; i += 1) sump.eta[i] -= dTilt * sumpX(i);
    const dx = (SUMP_X1 - SUMP_X0) / SUMP_N;
    const c2 = G_MM * depth;
    let dt = Math.min(0.05, dtR * ts);
    const n = Math.min(40, Math.ceil(dt / (0.5 * dx / Math.sqrt(c2))));
    const h = dt / Math.max(1, n);
    const e = sump.eta, v = sump.vel;
    for (let k = 0; k < n; k += 1) {
      for (let i = 0; i <= SUMP_N; i += 1) {
        const l = e[i === 0 ? 1 : i - 1], r = e[i === SUMP_N ? SUMP_N - 1 : i + 1];
        v[i] += (c2 * (l + r - 2 * e[i]) / (dx * dx) - 4 * v[i]) * h;
      }
      let mean = 0;
      for (let i = 0; i <= SUMP_N; i += 1) { e[i] += v[i] * h; mean += e[i]; }
      mean /= SUMP_N + 1;
      for (let i = 0; i <= SUMP_N; i += 1) e[i] -= mean; // объём сохраняется
    }
    // воронка над маслоприёмником: насос тянет масло
    const qPump = st.oil.q || 0;
    if (qPump > 0) {
      const i0 = Math.round((PICKUP.x - SUMP_X0) / dx);
      const pull = Math.min(0.8, qPump * 2e4) * dt * 30;
      for (let k = -3; k <= 3; k += 1) { const i = i0 + k; if (i >= 0 && i <= SUMP_N) v[i] -= pull * (1 - Math.abs(k) / 4); }
    }
  }
  function sumpSurfAt(x) {
    const f = clamp((x - SUMP_X0) / (SUMP_X1 - SUMP_X0), 0, 1) * SUMP_N;
    const i = Math.min(SUMP_N - 1, Math.floor(f)), t = f - i;
    const eta = sump.eta[i] * (1 - t) + sump.eta[i + 1] * t;
    return (sump.base == null ? -72 : sump.base) + sump.tilt * x + eta;
  }
  function splashSump(x, vy) {
    const i = Math.round((clamp(x, SUMP_X0, SUMP_X1) - SUMP_X0) / ((SUMP_X1 - SUMP_X0) / SUMP_N));
    const imp = clamp(-vy, 0, 4000) * 0.012;
    for (let k = -1; k <= 1; k += 1) { const j = i + k; if (j >= 0 && j <= SUMP_N) sump.vel[j] -= imp * (k === 0 ? 1 : 0.5); }
  }
  function drawSump(ctx, st) {
    const th = st.thermal;
    const pts = [];
    for (let i = 0; i <= SUMP_N; i += 1) { const x = sumpX(i); pts.push({ x, y: Math.max(SUMP_BOT + 0.5, sumpSurfAt(x)) }); }
    ctx.beginPath();
    ctx.moveTo(SUMP_X0, SUMP_BOT);
    for (const q of pts) ctx.lineTo(q.x, q.y);
    ctx.lineTo(SUMP_X1, SUMP_BOT);
    ctx.closePath();
    const top = sump.base == null ? -72 : sump.base;
    const g = ctx.createLinearGradient(0, top, 0, SUMP_BOT);
    g.addColorStop(0, oilColor(th.oil, 0.88));
    g.addColorStop(1, oilColor(th.oil + 40, 0.97));
    ctx.fillStyle = g;
    ctx.fill();
    // блик на поверхности
    ctx.beginPath();
    pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.strokeStyle = "rgba(255, 232, 160, 0.6)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // пена при аэрации
    if (st.oil.aer > 0.05) {
      ctx.fillStyle = "rgba(240, 230, 205, 0.75)";
      const nB = Math.floor(st.oil.aer * 40);
      for (let k = 0; k < nB; k += 1) {
        const x = SUMP_X0 + ((k * 37.3) % 200);
        const y = sumpSurfAt(x) - 1 - ((k * 7.7) % 6);
        circle(ctx, { x, y }, 0.6 + (k % 3) * 0.3);
        ctx.fill();
      }
    }
    return top;
  }

  function dropAlive(d, geo) {
    if (d.zone === "crank") {
      const r = Math.hypot(d.x, d.y);
      const u = U(d), w = Wc(d);
      const inBore = Math.abs(w) < HB - 0.4 && u > 30 && u < geo.pistonUnder;
      const surf = sumpSurfAt(d.x);
      const inSump = d.y < SUMP.y1 + 2 && d.y > surf && Math.abs(d.x) < SUMP.x1 - 1;
      return (r < CRANK_R - 0.8 && d.y > surf) || inBore || inSump;
    }
    if (d.zone === "head") {
      const u = U(d), w = Wc(d);
      return u > geo.poolU && u < COVER_TOP - 4 && Math.abs(w) < HB + 33;
    }
    return true;
  }
  /*
   * Капли летят подшагами ≤2 мм: на реальной скорости брызга с шатуна (5–30 м/с) пересекает картер
   * за один кадр — она доводится до удара о стенку и рисуется смазанным штрихом от начала кадра
   * до точки удара (как на видео с выдержкой), а убирается только в следующем кадре.
   */
  function stepDrops(st, ctx0, geo, dtR, ts) {
    const dtV = dtR * ts;
    const drops = oilVis.drops;
    const dp = drainPath();
    for (let i = drops.length - 1; i >= 0; i -= 1) {
      const d = drops[i];
      if (d.dead) { drops.splice(i, 1); continue; }
      d.life -= dtR;
      d.px = d.x; d.py = d.y;
      if (d.zone === "drain") {
        d.v = Math.min(d.v + G_MM * 0.25 * dtV, 450);
        d.s += d.v * dtV;
        if (d.s >= dp.L) {
          // вылетает из сливного канала в картер и падает в поддон
          const a = dp.pts[dp.pts.length - 2], b = dp.pts[dp.pts.length - 1];
          const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          d.zone = "crank";
          d.x = b.x; d.y = b.y;
          d.vx = ((b.x - a.x) / l) * d.v; d.vy = ((b.y - a.y) / l) * d.v;
          d.life = 3;
          continue;
        }
        const q = headOf(dp.pts, dp.cum, d.s);
        const e = q[q.length - 1];
        d.x = e.x + d.off * 0.6; d.y = e.y;
        continue;
      }
      const vMax = Math.hypot(d.vx, d.vy) + G_MM * dtV;
      const n = clamp(Math.ceil((vMax * dtV) / 2), 1, 120);
      const h = dtV / n;
      let alive = d.life > 0;
      for (let k = 0; k < n && alive; k += 1) {
        d.vy -= G_MM * h;
        d.x += d.vx * h;
        d.y += d.vy * h;
        alive = dropAlive(d, geo);
      }
      if (!alive) {
        if (d.zone === "crank") {
          const surf = sumpSurfAt(d.x);
          if (d.y <= surf + 1 && Math.abs(d.x) < SUMP.x1) splashSump(d.x, d.vy);
        }
        d.dead = true; // дорисуем штрих до точки удара в этом кадре
      }
    }
    void ctx0;
  }
  function behindExhPort(q) {
    for (let i = 1; i < EXH_PATH.length; i += 1) {
      const a = EXH_PATH[i - 1], b = EXH_PATH[i];
      const vx = b.x - a.x, vy = b.y - a.y;
      const t = clamp(((q.x - a.x) * vx + (q.y - a.y) * vy) / (vx * vx + vy * vy || 1), 0, 1);
      if (Math.hypot(q.x - a.x - vx * t, q.y - a.y - vy * t) < 14) return true;
    }
    return false;
  }
  function drawDrops(ctx, st, zone) {
    const col = oilColor(st.thermal.oil, 0.95);
    ctx.lineCap = "round";
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    for (const d of oilVis.drops) {
      if ((zone === "head") !== (d.zone === "head" || d.zone === "drain")) continue;
      ctx.globalAlpha = d.zone === "drain" && behindExhPort(d) ? 0.4 : 1; // слив проходит за выпускным каналом
      const dx = d.x - d.px, dy = d.y - d.py;
      const len2 = dx * dx + dy * dy;
      if (len2 > 0.25) {
        // длинный штрих — быстрая капля, смазанная за кадр: тоньше и прозрачнее
        const blur = clamp(Math.sqrt(len2) / 40, 0, 1);
        ctx.beginPath();
        ctx.moveTo(d.px, d.py);
        ctx.lineTo(d.x, d.y);
        const a0 = ctx.globalAlpha;
        ctx.globalAlpha = a0 * (1 - 0.55 * blur);
        ctx.lineWidth = d.r * (1.4 - 0.6 * blur);
        ctx.stroke();
        ctx.globalAlpha = a0;
      }
      circle(ctx, d, d.r);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  /** Ванночка у кулачков: уровень до порожка, рябь от брызг. */
  function drawHeadPool(ctx, st, dtR) {
    const net = st.oilNet;
    if (!net) return FLOOR_U;
    const lvl = 4.2 * clamp(net.tray / net.trayCap, 0, 1);
    if (lvl < 0.05) return FLOOR_U;
    oilVis.wave += dtR * 6;
    const pts = [];
    const w0 = -(HB + 30), w1 = HB + 30;
    for (let i = 0; i <= 24; i += 1) {
      const w = lerp(w0, w1, i / 24);
      const ripple = net.headIn > 1e-8 ? 0.25 * Math.sin(w * 0.5 + oilVis.wave) : 0;
      pts.push(P(FLOOR_U + lvl + ripple, w));
    }
    pts.push(P(FLOOR_U, w1), P(FLOOR_U, w0));
    ctx.save();
    // масло стоит вокруг стаканов: в пределах ванночки вырезаем их расточки
    poly(ctx, pts);
    ctx.clip();
    ctx.beginPath();
    const addPoly = (list) => { ctx.moveTo(list[0].x, list[0].y); for (let i = 1; i < list.length; i += 1) ctx.lineTo(list[i].x, list[i].y); ctx.closePath(); };
    addPoly(axisPoly([[FLOOR_U - 5, -(HB + 40)], [FLOOR_U + 10, -(HB + 40)], [FLOOR_U + 10, HB + 40], [FLOOR_U - 5, HB + 40]]));
    for (const k of ["in", "ex"]) { const V = VALVE[k]; addPoly(rectDir(V.seat, V.dir, V.seatS, V.topS + 4, V.bucket / 2 + 0.6)); }
    ctx.fillStyle = oilColor(st.thermal.oil, 0.9);
    ctx.fill("evenodd");
    ctx.restore();
    return FLOOR_U + lvl;
  }

  /* ───────────── Электростартер: на приливе картера спереди, под коллектором ───────────── */
  /*
   * Ось мотора поперёк мотоцикла — видно торец (как рисунок 2Т starter-render.js): фланец с двумя ушами
   * на литом приливе картера, стальной стакан, вскрытая задняя крышка с коллектором и щётками, клемма с
   * силовым проводом. Шестерни редуктора и обгонная муфта на коленвале — в левой крышке картера, за
   * плоскостью разреза: показаны пунктиром и крутятся, пока стартер ведёт вал.
   * Передаточное число как в физике (33): шестерня якоря 9 зуб. → промежуточная 52/15 → муфта 86 зуб.
   */
  const ST_GEAR = { pin: 4.5, idBig: 26, idSmall: 7.6, clutch: 43.4 };   // делительные радиусы, мм (×5.78·×5.71 ≈ 33)
  const STARTER = (() => {
    const a = 16 * DEG, dC = ST_GEAR.pin + ST_GEAR.idBig + ST_GEAR.idSmall + ST_GEAR.clutch;
    const c = { x: dC * Math.cos(a), y: dC * Math.sin(a) };
    // промежуточная шестерня — на пересечении окружностей зацепления (чуть ниже линии центров)
    const r1 = ST_GEAR.idSmall + ST_GEAR.clutch, r2 = ST_GEAR.pin + ST_GEAR.idBig;
    const d = Math.hypot(c.x, c.y), x = (d * d + r1 * r1 - r2 * r2) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - x * x));
    const ux = c.x / d, uy = c.y / d;
    return { c, R: 19, idle: { x: ux * x + uy * h, y: uy * x - ux * h } };
  })();
  const starterVis = { a: 0, gear: 0 };
  function gearRing(ctx, c, r, teeth, ang, alpha) {
    ctx.save();
    ctx.setLineDash([1.8, 1.4]);
    ctx.strokeStyle = `rgba(200, 210, 225, ${alpha})`;
    ctx.lineWidth = 0.45;
    circle(ctx, c, r);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    const n = Math.min(teeth, 48);
    for (let i = 0; i < n; i += 1) {
      const a = ang + (i / n) * TAU;
      ctx.moveTo(c.x + (r - 1.1) * Math.cos(a), c.y + (r - 1.1) * Math.sin(a));
      ctx.lineTo(c.x + (r + 1.1) * Math.cos(a), c.y + (r + 1.1) * Math.sin(a));
    }
    ctx.stroke();
    // спица — видно вращение
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + (r - 2) * Math.cos(ang), c.y + (r - 2) * Math.sin(ang));
    ctx.stroke();
    ctx.restore();
  }
  function drawStarter(ctx, st, dtV) {
    const s = st.starter;
    const C = STARTER.c, R = STARTER.R, I = STARTER.idle;
    starterVis.a = (starterVis.a + s.wm * dtV) % TAU;
    const aM = starterVis.a;
    // Редуктор за разрезом: якорь → промежуточная шестерня → обгонная муфта на коленвале.
    {
      const aId = -aM * ST_GEAR.pin / ST_GEAR.idBig;
      const aCl = -aId * ST_GEAR.idSmall / ST_GEAR.clutch;
      const busy = s.on ? 0.75 : 0.4;
      gearRing(ctx, I, ST_GEAR.idBig, 41, aId, busy);
      gearRing(ctx, I, ST_GEAR.idSmall, 12, aId, busy);
      gearRing(ctx, { x: 0, y: 0 }, ST_GEAR.clutch, 87, s.on && s.wm > 1 ? aCl : 0, busy * 0.8);
      gearRing(ctx, C, ST_GEAR.pin, 9, aM, busy);
    }
    // Литой прилив картера под фланец стартера.
    {
      const rc = CRANK_R + WALL - 0.5;
      const at = (a, r, o = { x: 0, y: 0 }) => ({ x: o.x + r * Math.cos(a * DEG), y: o.y + r * Math.sin(a * DEG) });
      const pts = [at(-4, rc), at(40, rc)];
      for (let a = 70; a >= -70; a -= 14) pts.push(at(a, R + 7, C));
      poly(ctx, pts);
    }
    ctx.fillStyle = castColor(st.thermal.oil, 0.9);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 0.7;
    ctx.stroke();

    ctx.save();
    ctx.translate(C.x, C.y);
    ctx.scale(1, -1);                       // дальше — оси рисунка 2Т (y вниз), 1 мм = 1
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // силовой провод от клеммы — к АКБ под сиденьем (назад-вверх)
    const termX = -R * 0.15, termY = -R * 1.12;
    ctx.beginPath();
    ctx.moveTo(termX, termY);
    ctx.bezierCurveTo(termX + R * 0.6, termY - R * 1.3, R * 1.7, -R * 1.4, R * 1.75, R * 0.2);
    ctx.strokeStyle = "#0d0f12";
    ctx.lineWidth = 4.2;
    ctx.stroke();
    ctx.strokeStyle = s.on ? "#c62d22" : "#8f1f18";
    ctx.lineWidth = 3;
    ctx.stroke();
    // фланец с ушами
    const earA = -0.35, earD = R * 1.45;
    const ears = [earA, earA + Math.PI].map((a) => ({ x: Math.cos(a) * earD, y: Math.sin(a) * earD }));
    ctx.save();
    ctx.rotate(earA);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-earD - 6, -6, earD * 2 + 12, 12, 6); else ctx.rect(-earD - 6, -6, earD * 2 + 12, 12);
    ctx.fillStyle = "#7d8794";
    ctx.fill();
    ctx.strokeStyle = "rgba(10, 13, 18, 0.75)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    ctx.restore();
    for (const e of ears) boltHead(ctx, e.x, e.y, 3.4);
    // стальной стакан
    const body = ctx.createRadialGradient(-R * 0.35, -R * 0.4, R * 0.1, 0, 0, R);
    body.addColorStop(0, "rgb(70, 74, 82)");
    body.addColorStop(0.7, "rgb(30, 32, 37)");
    body.addColorStop(1, "#0e1014");
    circle(ctx, { x: 0, y: 0 }, R);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = "#07080a";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    // клемма
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(termX - 4, termY - 2, 8, 9, 2); else ctx.rect(termX - 4, termY - 2, 8, 9);
    ctx.fillStyle = "#b3241b";
    ctx.fill();
    ctx.strokeStyle = "#3b0b07";
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // задняя крышка с окном
    const Rc = R * 0.78;
    circle(ctx, { x: 0, y: 0 }, Rc);
    const cap = ctx.createLinearGradient(0, -Rc, 0, Rc);
    cap.addColorStop(0, "#c9d1db");
    cap.addColorStop(1, "#7f8996");
    ctx.fillStyle = cap;
    ctx.fill();
    ctx.strokeStyle = "rgba(10, 13, 18, 0.7)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    for (const a of [Math.PI * 0.25, Math.PI * 1.25]) {
      circle(ctx, { x: Math.cos(a) * Rc * 0.82, y: Math.sin(a) * Rc * 0.82 }, 1.6);
      ctx.fillStyle = "#4a525d";
      ctx.fill();
    }
    const Rw = Rc * 0.66;
    circle(ctx, { x: 0, y: 0 }, Rw);
    ctx.fillStyle = "#121419";
    ctx.fill();
    // коллектор (12 медных пластин), на больших оборотах — размытое кольцо
    const Rk = Rw * 0.62;
    const revPerFrame = s.wm / TAU / 60;
    const blur = clamp((revPerFrame - 0.04) / 0.12, 0, 1);
    if (blur < 1) {
      ctx.globalAlpha = 1 - blur;
      for (let i = 0; i < 12; i += 1) {
        const a0 = aM + (i / 12) * TAU, a1 = a0 + TAU / 12 - 0.09;
        ctx.beginPath();
        ctx.arc(0, 0, Rk, a0, a1);
        ctx.arc(0, 0, Rk * 0.55, a1, a0, true);
        ctx.closePath();
        ctx.fillStyle = i % 2 ? "#c77a3a" : "#b86c30";
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (blur > 0) {
      ctx.globalAlpha = blur;
      ctx.beginPath();
      ctx.arc(0, 0, Rk, 0, TAU);
      ctx.arc(0, 0, Rk * 0.55, 0, TAU, true);
      ctx.fillStyle = "#b8763c";
      ctx.fill("evenodd");
      ctx.globalAlpha = 1;
    }
    circle(ctx, { x: 0, y: 0 }, Rk * 0.42);
    ctx.fillStyle = "#aab4c0";
    ctx.fill();
    // щётки, искрят под током
    const iN = clamp(s.I / 180, 0, 1);
    for (const dir of [-1, 1]) {
      const bx = dir * (Rk + 3.2);
      ctx.beginPath();
      ctx.rect(bx - 3.2, -2.6, 6.4, 5.2);
      ctx.fillStyle = "#2b2d31";
      ctx.fill();
      ctx.strokeStyle = "#8a93a0";
      ctx.lineWidth = 0.4;
      ctx.stroke();
      if (s.I > 3 && s.wm > 5) {
        const n = 1 + Math.floor(iN * 4);
        for (let j = 0; j < n; j += 1) {
          circle(ctx, { x: dir * Rk + (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 4 }, 0.5 + Math.random() * 0.9);
          ctx.fillStyle = `rgba(150, 200, 255, ${0.35 + 0.5 * iN})`;
          ctx.fill();
        }
      }
    }
    if (s.I > 3) {
      circle(ctx, { x: 0, y: 0 }, Rw);
      ctx.strokeStyle = `rgba(255, 200, 80, ${0.15 + 0.4 * iN})`;
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ───────────── Кикстартер (как у 2Т: рычаг на валу кика сбоку картера) ───────────── */
  // Вал кика — справа от картера; в покое рычаг смотрит вверх-вперёд, нажатие ведёт его вниз.
  const KICK = { pivot: { x: 90, y: -22 }, L: 108, rest: 54 * DEG, down: -34 * DEG };
  function drawKick(ctx, st, k) {
    if (!k || !k.show) return;
    const a = KICK.rest + (KICK.down - KICK.rest) * clamp(k.press, 0, 1);
    const c = KICK.pivot;
    const d = { x: Math.cos(a), y: Math.sin(a) }, n = { x: -d.y, y: d.x };
    const end = add(c, d, KICK.L);
    // прилив вала кика на картере и шлицевой вал
    circle(ctx, c, 13);
    ctx.fillStyle = castColor(st.thermal.oil);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // рычаг: кованый, сужается к педали
    poly(ctx, [add(c, n, 7), add(add(c, d, KICK.L - 6), n, 4.2), add(add(c, d, KICK.L - 6), n, -4.2), add(c, n, -7)]);
    const g = ctx.createLinearGradient(add(c, n, 7).x, add(c, n, 7).y, add(c, n, -7).x, add(c, n, -7).y);
    g.addColorStop(0, "#c9d2df");
    g.addColorStop(0.5, "#9aa6b8");
    g.addColorStop(1, "#6f7a8c");
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // зажим на шлицах с болтом
    circle(ctx, c, 9);
    ctx.fillStyle = "#a4aebe";
    ctx.fill();
    ctx.stroke();
    circle(ctx, c, 4.2);
    ctx.fillStyle = "#3b414d";
    ctx.fill();
    boltHead(ctx, add(c, d, 13).x, add(c, d, 13).y, 2.2);
    // откидная педаль с резиновым протектором
    circle(ctx, end, 5.5);
    ctx.fillStyle = "#8a95a8";
    ctx.fill();
    ctx.stroke();
    poly(ctx, [add(add(end, d, -2), n, 9), add(add(end, d, 11), n, 9), add(add(end, d, 11), n, -9), add(add(end, d, -2), n, -9)]);
    ctx.fillStyle = "#2b3038";
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    for (let i = -7; i <= 7; i += 2.8) {
      const p0 = add(add(end, d, -1), n, i), p1 = add(add(end, d, 10), n, i);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    }
    ctx.strokeStyle = "rgba(110, 118, 132, 0.8)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    if (k.flash > 0.01) {
      circle(ctx, add(end, d, 4), 12 + k.flash * 8);
      ctx.fillStyle = `rgba(255, 201, 128, ${0.12 + k.flash * 0.24})`;
      ctx.fill();
    }
  }

  /* ───────────── Главное рисование ───────────── */
  const anim = { last: 0, flame: 0, puffs: [], puffCarry: 0, flash: 0 };

  function draw(ctx, st, opts) {
    const s = st.settings;
    const th = st.thermal;
    const V = st.vols;
    const now = performance.now();
    const dtR = Math.min(0.1, (now - (anim.last || now)) / 1000);
    anim.last = now;
    const ts = Math.max(0, opts.timeScale);
    P_AMB.p = st.P0 || 101325;
    P_AMB.rho = P_AMB.p / (287 * (st.T0 || 293));

    if (opts.world) {
      // Мотор в сцене 2Т: мир холста 2Т (пиксели), 1 мм = k пикселей, ось y вверх.
      view.s = opts.world.k;
      view.ox = opts.world.ox;
      view.oy = opts.world.oy;
      view.w = ctx.canvas.width;
      view.h = ctx.canvas.height;
    } else {
      drawBackground(ctx);
    }
    worldTransform(ctx);
    const pGain = opts.pressureGain;
    PART_R = opts.particleR > 0 ? opts.particleR : 0.9;

    const thc = ((st.th % (4 * Math.PI)) + 4 * Math.PI) % (4 * Math.PI);
    const phi = thc % TAU; // угол кривошипа
    R = SPEC.r * 1000;
    LROD = SPEC.rod * 1000;
    HBc = SPEC.bore * 500;
    PST.beltIn = HBc - 5.6;
    DOME = s.piston === "high" ? 0.62 : s.piston === "low" ? 0.08 : s.piston === "pockets" ? 0.28 : 0.35;
    VALVE.in.D = st.vin.Dv * 1000;
    VALVE.ex.D = st.vex.Dv * 1000;
    PORT_W = 32 * (Number(s.portIn) || 34) / 34;
    STACK = clamp(Number(s.stackL) || 0, 0, 200);
    OIL_DIRT = clamp(st.oil.hours / 25 + (st.oil.dirt || 0) * 0.4, 0, 0.85);
    const pin = rot({ x: ax.x * R, y: ax.y * R }, phi);
    const sinP = Math.sin(phi);
    const uPin = R * Math.cos(phi) + Math.sqrt(LROD * LROD - R * R * sinP * sinP);
    // Поршень подобран по высоте под ход и шатун: в ВМТ он там же, где заводской, минус изменение
    // вытеснителя (прокладка, фрезеровка) — головка на рисунке стоит на месте.
    const compH = R0 + LROD0 + COMP_H - R - LROD - (SPEC.deckDelta || 0) * 1000;
    const pistonPin = P(uPin, 0);
    const crownU = uPin + compH;

    /* ── Выпуск (за двигателем, как резонатор у 2Т): коллектор по профилю, глушитель ── */
    const ex = s.exhaust;
    const hdrLen = ex.pts[ex.pts.length - 1].s;
    const route = headerRoute(hdrLen);
    const dAt = (sMm) => FS.exhaustDiameterAt(ex, sMm);
    const nH = V.hdr.length;
    const cellLen = hdrLen / nH;
    const end = route[route.length - 1];
    const mca = Math.cos(end.ang), msa = Math.sin(end.ang);
    const mufLen = clamp((ex.mufL * 1e6) / (Math.PI * MUF_R * MUF_R), 160, 700);
    // Частицы газа: перенос за кадр по массе, прошедшей через границы объёмов.
    FP.step(PS, st, particleGeo(st, crownU, route, hdrLen, mufLen, end, dAt), dtR, Boolean(s.simplified));
    // глушитель
    ctx.save();
    ctx.translate(end.x, end.y);
    ctx.rotate(end.ang);
    ctx.beginPath();
    ctx.moveTo(0, -MUF_R + 10);
    ctx.quadraticCurveTo(4, -MUF_R, 24, -MUF_R);
    ctx.lineTo(mufLen - 14, -MUF_R);
    ctx.quadraticCurveTo(mufLen, -MUF_R, mufLen, -MUF_R + 12);
    ctx.lineTo(mufLen, MUF_R - 12);
    ctx.quadraticCurveTo(mufLen, MUF_R, mufLen - 14, MUF_R);
    ctx.lineTo(24, MUF_R);
    ctx.quadraticCurveTo(4, MUF_R, 0, MUF_R - 10);
    ctx.closePath();
    ctx.fillStyle = castColor(0.6 * th.hdr + 0.4 * st.T0, 0.95);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.beginPath();
    ctx.rect(4, -MUF_R + 4, mufLen - 8, MUF_R * 2 - 8);
    ctx.fillStyle = gasColor(V.muf, pGain);
    ctx.fill();
    // перфорированная труба внутри (сердечник)
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(6, -ex.outD / 2 - 2); ctx.lineTo(mufLen - 6, -ex.outD / 2 - 2);
    ctx.moveTo(6, ex.outD / 2 + 2); ctx.lineTo(mufLen - 6, ex.outD / 2 + 2);
    ctx.strokeStyle = "rgba(160,170,186,0.7)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    // торцевая крышка и выход
    ctx.fillStyle = castColor(th.hdr, 0.7);
    ctx.fillRect(mufLen - 3, -MUF_R + 6, 6, MUF_R * 2 - 12);
    ctx.fillStyle = castColor(th.hdr, 0.85);
    ctx.fillRect(mufLen, -ex.outD / 2 - 2, 14, ex.outD + 4);
    ctx.fillStyle = "rgb(22, 27, 36)";
    ctx.fillRect(mufLen, -ex.outD / 2, 15, ex.outD);
    ctx.restore();
    const exitX = end.x + (mufLen + 14) * mca, exitY = end.y + (mufLen + 14) * msa;
    // коллектор: стенка по температуре (накал — как у трубы 2Т), внутри — давление и частицы по ячейкам
    const wallT = th.hdr;
    routeBand(ctx, route, 0, hdrLen, (q) => 0.5 * dAt(q) + 1.6);
    ctx.fillStyle = castColor(wallT, 0.95);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.85)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    {
      const hm = hotMetal(wallT);
      if (hm.glow > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        routeBand(ctx, route, 0, hdrLen, (q) => 0.5 * dAt(q) + 3);
        ctx.fillStyle = `rgba(255, 90, 30, ${0.25 * hm.glow})`;
        ctx.fill();
        ctx.restore();
      }
    }
    {
      // Давление вдоль трубы — плавно между центрами ячеек (без ступенек на стыках ячеек).
      const pAt = (q) => {
        const x = q / cellLen - 0.5;
        if (x <= 0) return lerp(V.ep.p, V.hdr[0].p, clamp(1 + x * 2, 0, 1));
        if (x >= nH - 1) return lerp(V.hdr[nH - 1].p, V.muf.p, clamp((x - (nH - 1)) * 2, 0, 1));
        const i = Math.floor(x);
        return lerp(V.hdr[i].p, V.hdr[i + 1].p, x - i);
      };
      // Отрезки по точкам трассы (шаг 4 мм), каждый захватывает соседей — без щелей на изгибах.
      const side = (q, k) => { const r = 0.5 * dAt(q.s) * k; return [q.x - Math.sin(q.ang) * r, q.y + Math.cos(q.ang) * r]; };
      for (let i = 1; i < route.length; i += 1) {
        const a = route[i - 1], b = route[Math.min(route.length - 1, i + 1)];
        const l0 = side(a, 1), l1 = side(b, 1), r1 = side(b, -1), r0 = side(a, -1);
        ctx.beginPath();
        ctx.moveTo(l0[0], l0[1]); ctx.lineTo(l1[0], l1[1]); ctx.lineTo(r1[0], r1[1]); ctx.lineTo(r0[0], r0[1]);
        ctx.closePath();
        ctx.fillStyle = gasColor({ p: pAt(route[i].s) }, pGain, 1, [22, 27, 36]);
        ctx.fill();
      }
    }
    FP.draw(ctx, PS, "pipe", PAL, PART_R);
    // стыки конусов профиля (как точки резонатора 2Т)
    ctx.strokeStyle = "rgba(40, 32, 28, 0.55)";
    ctx.lineWidth = 0.9;
    for (const pt of ex.pts.slice(1, -1)) {
      const q = route[Math.min(route.length - 1, Math.round(pt.s / 4))];
      const r0 = 0.5 * pt.d + 1.6, nx0 = -Math.sin(q.ang), ny0 = Math.cos(q.ang);
      ctx.beginPath(); ctx.moveTo(q.x + nx0 * r0, q.y + ny0 * r0); ctx.lineTo(q.x - nx0 * r0, q.y - ny0 * r0); ctx.stroke();
    }

    /* ── Литьё: картер, цилиндр, головка — стенки по контурам полостей, как у 2Т ── */
    const boreRect = rectAxis(40, DECK, -HBc, HBc);
    const headPoly = axisPoly([...HEAD_POLY_W.map(([u, w]) => [u, -w]), ...HEAD_POLY_W.slice().reverse().map(([u, w]) => [u, w])]);
    const shapes = [
      { path: () => circle(ctx, { x: 0, y: 0 }, CRANK_R), w: WALL, T: th.oil },
      { path: () => { ctx.beginPath(); ctx.rect(SUMP.x0, SUMP.y0, SUMP.x1 - SUMP.x0, SUMP.y1 - SUMP.y0); }, w: WALL, T: th.oil },
      { path: () => poly(ctx, boreRect), w: CYL_WALL, T: th.liner },
    ];
    // Рёбра охлаждения — как у 2Т (корни прячутся под стенкой и головкой).
    const fins = buildFins(th);
    // шпильки головки — за рёбрами (видны в промежутках), от нижнего фланца до головки
    for (const sd of [-1, 1]) {
      poly(ctx, rectAxis(BASE_U0 + 2, DECK + FLANGE_H, sd * (STUD_W - STUD_R), sd * (STUD_W + STUD_R)));
      const sg = ctx.createLinearGradient(P(0, sd * (STUD_W - STUD_R)).x, 0, P(0, sd * (STUD_W + STUD_R)).x, 0);
      sg.addColorStop(0, "#272d38"); sg.addColorStop(0.45, "#566070"); sg.addColorStop(1, "#252b35");
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.8)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
    for (const f of fins) drawFin(ctx, f);
    // прилив фильтра и магистрали слева
    const boss = () => {
      ctx.beginPath();
      ctx.moveTo(-104, -34);
      ctx.lineTo(-128, -26);
      ctx.lineTo(-128, 18);
      ctx.quadraticCurveTo(-128, 30, -114, 30);
      ctx.lineTo(-76, 30);
      ctx.lineTo(-70, 6);
      ctx.closePath();
    };
    boss();
    ctx.fillStyle = castColor(th.oil);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    ctx.lineJoin = "round";
    for (const sh of shapes) { sh.path(); ctx.strokeStyle = "rgba(14, 19, 28, 0.9)"; ctx.lineWidth = sh.w * 2 + 1.1; ctx.stroke(); }
    for (const sh of shapes) { sh.path(); ctx.strokeStyle = castColor(sh.T); ctx.lineWidth = sh.w * 2; ctx.stroke(); }
    {
      // объём литья: свет сверху-слева
      const shade = ctx.createLinearGradient(-110, 260, 110, -110);
      shade.addColorStop(0, "rgba(255, 255, 255, 0.10)");
      shade.addColorStop(0.55, "rgba(0, 0, 0, 0)");
      shade.addColorStop(1, "rgba(0, 0, 0, 0.22)");
      for (const sh of shapes) { sh.path(); ctx.strokeStyle = shade; ctx.lineWidth = sh.w * 2; ctx.stroke(); }
    }
    // привалочные фланцы цилиндра: нижний (на картере) и верхний (под головку)
    for (const [u0, u1] of [[BASE_U0, BASE_U1], [DECK - FLANGE_H, DECK]]) {
      poly(ctx, [P(u0, -FLANGE_W), P(u1 - 1, -FLANGE_W), P(u1, -FLANGE_W + 1), P(u1, FLANGE_W - 1), P(u1 - 1, FLANGE_W), P(u0, FLANGE_W)]);
      ctx.fillStyle = castColor(th.liner, 0.95);
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    // приливы в стенке цилиндра: стояк смазки (впуск) и сливной канал (выпуск)
    poly(ctx, rectAxis(56, DECK, -(HB + 2), -(HB + 13)));
    ctx.fillStyle = castColor(th.liner);
    ctx.fill();
    poly(ctx, rectAxis(56, DECK, HB + 2, HB + 14));
    ctx.fill();
    // Головка — отдельная отливка поверх цилиндра (как у 2Т), с прокладкой. Каналы — часть отливки:
    // их контур снаружи головки обводится, внутри — нет (сначала тень каналов, потом головка, потом металл каналов).
    const portWalls = [[INTAKE_PATH.concat([CARB_O]), PORT_W]];
    const exD0 = Math.max(28, dAt(0));
    const exWall = portBandPts(EXH_PATH, 28 + 2 * WALL, 28 + 2 * WALL, PORT_TAPER, exD0 + 2 * WALL); // стенка до фланца полной толщины, как у впуска
    ctx.lineCap = "butt";
    for (const [path, d] of portWalls) {
      ctx.beginPath(); ctx.moveTo(path[0].x, path[0].y); for (const q of path) ctx.lineTo(q.x, q.y);
      ctx.strokeStyle = "rgba(14, 19, 28, 0.9)"; ctx.lineWidth = d + 2 * WALL + 1.1; ctx.stroke();
    }
    {
      // обводка только по бокам: торцы (у седла и на фланце) не рисуются — стык с трубой без линии
      const h = exWall.length / 2;
      ctx.strokeStyle = "rgba(14, 19, 28, 0.9)"; ctx.lineWidth = 1.1;
      strokePts(ctx, exWall.slice(0, h));
      strokePts(ctx, exWall.slice(h));
    }
    poly(ctx, headPoly);
    ctx.fillStyle = castColor(th.head);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 1.1;
    ctx.stroke();
    {
      // Прокладка головки — по толщине из сборки; пробитая — тёмные прорывы у кромки цилиндра.
      const gh = clamp(s.gasket || 0.6, 0.3, 1.6);
      poly(ctx, rectAxis(DECK - gh, DECK + 0.3, -FLANGE_W + 0.5, FLANGE_W - 0.5));
      ctx.fillStyle = "#c8a46a";                 // прокладка (сталь с медным покрытием) — светлая полоса на стыке
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
      ctx.lineWidth = 0.3;
      ctx.stroke();
      const gk = st.wear.parts.gasket;
      const dmg = gk.broken ? 1 : clamp((gk.damage - 0.3) / 0.7, 0, 1);
      if (dmg > 0) {
        for (const sd of [-1, 1]) {
          const w0 = sd * (HBc + 1), w1 = sd * (HBc + 3 + 13 * dmg);
          poly(ctx, [P(DECK - gh - 0.4, w0), P(DECK + 0.7, w0), P(DECK + 0.2, lerp(w0, w1, 0.5)), P(DECK + 0.5, w1), P(DECK - gh - 0.2, w1)]);
          ctx.fillStyle = "rgb(12, 12, 14)";
          ctx.fill();
          if (gk.broken && Math.abs(st.omega) > 30) {
            ctx.strokeStyle = `rgba(255, 140, 50, ${0.4 + 0.4 * Math.random()})`;
            ctx.lineWidth = 0.6;
            ctx.stroke();
          }
        }
      }
    }
    {
      // накал рёбер (как drawCastingFinGlow у 2Т)
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const f of fins) {
        const hm = hotMetal(f.T);
        if (hm.glow <= 0.01) continue;
        finPath(ctx, f);
        ctx.strokeStyle = css(hm.rgb, 0.35 * hm.glow);
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }
      ctx.restore();
    }
    // стенки каналов в головке
    ctx.lineCap = "butt";
    for (const [path, d] of portWalls) {
      ctx.beginPath(); ctx.moveTo(path[0].x, path[0].y); for (const q of path) ctx.lineTo(q.x, q.y);
      ctx.strokeStyle = castColor(th.head); ctx.lineWidth = d + 2 * WALL; ctx.stroke();
    }
    poly(ctx, exWall);
    ctx.fillStyle = castColor(th.head);
    ctx.fill();
    // шпильки внутри головки — за плоскостью разреза (штрих), до гаек на дне полости распредвалов
    ctx.setLineDash([2.2, 1.6]);
    ctx.strokeStyle = "rgba(200, 210, 225, 0.45)";
    ctx.lineWidth = 0.45;
    for (const sd of [-1, 1]) {
      for (const e of [-1, 1]) {
        const a = P(DECK + FLANGE_H, sd * STUD_W + e * STUD_R), b = P(FLOOR_U, sd * STUD_W + e * STUD_R);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    // крышка клапанов (литая, на разъёме головки)
    const coverPts = (off) => {
      const half = [P(SPLIT_U - 0.5, -(HB + 44 - off)), ...bezierPts(P(SPLIT_U + 16, -(HB + 44 - off)), P(COVER_TOP - off + 4, -(HB + 44 - off)), P(COVER_TOP - off, -(HB + 20)), P(COVER_TOP - off, 0), 12)];
      const mirror = half.slice().reverse().map((q) => { const u = U(q), w = Wc(q); return P(u, -w); });
      return half.concat(mirror.slice(1));
    };
    poly(ctx, coverPts(0));
    ctx.fillStyle = castColor(0.5 * th.head + 0.5 * th.oil, 0.86);
    ctx.fill();
    ctx.strokeStyle = "rgba(14, 19, 28, 0.9)";
    ctx.lineWidth = 1;
    ctx.stroke();
    const CAV = "rgb(26, 30, 38)";
    poly(ctx, coverPts(3.6));
    ctx.fillStyle = CAV;
    ctx.fill();
    // полость распредвалов в головке, расточки стаканов, колодец свечи
    poly(ctx, axisPoly([[FLOOR_U, -(HB + 30)], [SPLIT_U + 0.5, -(HB + 36)], [SPLIT_U + 0.5, HB + 36], [FLOOR_U, HB + 30]]));
    ctx.fill();
    for (const k of ["in", "ex"]) {
      const V = VALVE[k];
      poly(ctx, rectDir(V.seat, V.dir, V.seatS - 1, V.boreS + 8, V.bucket / 2 + 0.6));
      ctx.fill();
    }
    poly(ctx, rectAxis(PLUG_SEAT_U, FLOOR_U + 1, -WELL_R, WELL_R));
    ctx.fill();
    // резьбовое отверстие под свечу
    poly(ctx, rectAxis(PLUG_TIP_U - 1, PLUG_SEAT_U + 0.5, -5.1, 5.1));
    ctx.fill();

    /* ── Полости: картер с маслом ── */
    circle(ctx, { x: 0, y: 0 }, CRANK_R);
    ctx.fillStyle = css(GAS_BASE);
    ctx.fill();
    ctx.beginPath();
    ctx.rect(SUMP.x0, SUMP.y0, SUMP.x1 - SUMP.x0, SUMP.y1 - SUMP.y0);
    ctx.fill();
    poly(ctx, rectAxis(40, DECK, -HBc, HBc));
    ctx.fill();
    // масло в поддоне — жидкость с поверхностью (волны, всплески, уровень по объёму)
    stepSump(st, dtR, ts);
    const oilTop = drawSump(ctx, st);
    drawPickup(ctx, st, sumpSurfAt(PICKUP.x), dtR * ts);

    /* ── Масляные каналы в литье: насос → фильтр → магистраль → стояк в ГБЦ, форсунка поршня ── */
    const net = ensureOilNet(st);
    const dtVis = dtR * ts;
    for (const id of ["p2f", "gal1", "gal2", "jet", "riser"]) drawOilSeg(ctx, st, id, dtVis);
    drawDrainChannel(ctx, st, dtVis);
    drawJointDowels(ctx, st);
    drawFilter(ctx, st);
    // форсунка охлаждения поршня
    poly(ctx, rectDir(JET, { x: ax.x * 0.8 + nx.x * 0.6, y: ax.y * 0.8 + nx.y * 0.6 }, -2, 5, 2.4));
    ctx.fillStyle = "#9aa3b2";
    ctx.fill();

    /* Цепь ГРМ (на заднем плане) */
    drawChainAndSprockets(ctx, st);

    /* Постели и крышка постелей, галерея масла в головке, ванночка у кулачков */
    drawCamBearings(ctx, st);
    for (const id of ["headIn", "cap", "capEx"]) drawOilSeg(ctx, st, id, dtVis);
    // гайки шпилек головки на дне полости распредвалов (конец шпильки торчит из гайки)
    for (const sd of [-1, 1]) nutSide(ctx, P(FLOOR_U, sd * STUD_W), ax, 8.4, 6);
    const poolU = drawHeadPool(ctx, st, dtR);
    // колодец свечи — трубка сквозь полость и крышку постелей
    for (const sd of [-1, 1]) {
      poly(ctx, rectAxis(FLOOR_U - 1, COVER_TOP - 2, sd * WELL_R, sd * (WELL_R + 2.4)));
      ctx.fillStyle = castColor(th.head, 0.95);
      ctx.fill();
      ctx.strokeStyle = "rgba(14, 19, 28, 0.8)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
    poly(ctx, rectAxis(FLOOR_U - 1, COVER_TOP - 2, -WELL_R, WELL_R));
    ctx.fillStyle = CAV;
    ctx.fill();

    /* Гильза */
    for (const side of [-1, 1]) {
      poly(ctx, rectAxis(60, DECK, side * HBc, side * (HBc + 3)));
      ctx.fillStyle = metalColor(th.liner, [130, 138, 150]);
      ctx.fill();
    }
    {
      // Задиры на зеркале: продольные риски от перегрева и изношенных колец.
      const rg = st.wear.parts.rings;
      const sc = clamp((rg.wear - 0.5) * 1.6 + (rg.cause.includes("задир") ? 1 : 0), 0, 1);
      if (sc > 0) {
        ctx.beginPath();
        const n = Math.round(4 + 14 * sc);
        for (let i = 0; i < n; i += 1) {
          const sd = i % 2 ? 1 : -1;
          const f = ((i * 37) % 23) / 23;
          const u0 = 70 + f * (DECK - 90), len = 12 + ((i * 13) % 17) * 1.5 * sc;
          const ww = sd * (HBc + 0.4 + ((i * 7) % 5) * 0.45);
          const a = P(u0, ww), b = P(u0 + len, ww);
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        }
        ctx.strokeStyle = `rgba(40, 30, 26, ${0.5 + 0.4 * sc})`;
        ctx.lineWidth = 0.35;
        ctx.stroke();
      }
    }
    /* Газ в цилиндре */
    const chamber = [P(crownU + 1.5, -HBc), P(crownU + 1.5, HBc), P(DECK, HBc)];
    for (let i = 0; i <= 12; i += 1) {
      const w = lerp(HBc, -HBc, i / 12);
      chamber.push(P(DECK + roofH(w), w));
    }
    chamber.push(P(DECK, -HBc));
    poly(ctx, chamber);
    ctx.fillStyle = gasColor(V.cyl, pGain);
    ctx.fill();
    // пламя
    const cb = st.comb;
    if (cb.active || cb.xb > 0 && cb.xb < 1) anim.flame = cb.xb;
    else anim.flame = Math.max(0, anim.flame - dtR * 8);
    if (cb.active && cb.delay <= 0) {
      const plugTip = P(PLUG_TIP_U - 2, 0);
      ctx.save();
      poly(ctx, chamber);
      ctx.clip();
      const rr = 4 + 60 * Math.cbrt(clamp(cb.xb, 0, 1));
      const g = ctx.createRadialGradient(plugTip.x, plugTip.y, 0, plugTip.x, plugTip.y, rr);
      g.addColorStop(0, cb.knocked ? "rgba(255,255,255,0.95)" : "rgba(255,240,180,0.85)");
      g.addColorStop(0.75, "rgba(255,150,40,0.7)");
      g.addColorStop(1, "rgba(255,90,20,0)");
      ctx.fillStyle = g;
      circle(ctx, plugTip, rr);
      ctx.fill();
      ctx.restore();
    }

    /* Каналы с газом */
    // газ в каналах — с чёткой границей по фланцам (торцы прямые, как у каналов 2Т)
    // у седла канал сужается до горловины клапана
    const portIn = portBandPts(INTAKE_PATH, PORT_W, Math.min(PORT_W, 0.887 * VALVE.in.D), PORT_TAPER);
    const portEx = portBandPts(EXH_PATH.concat([{ x: F_EX.x + 1.2, y: F_EX.y }]), 28, Math.min(28, 0.9 * VALVE.ex.D), PORT_TAPER, dAt(0)); // внахлёст на трубу
    poly(ctx, portIn);
    ctx.fillStyle = gasColor(V.ip, pGain);
    ctx.fill();
    tube(ctx, [{ x: F_IN.x + 1.2, y: F_IN.y }, CARB_O], PORT_W, "rgba(0,0,0,0)", gasColor(V.r2, pGain), "butt"); // внахлёст на канал — без щели
    poly(ctx, portEx);
    ctx.fillStyle = gasColor(V.ep, pGain);
    ctx.fill();
    FP.draw(ctx, PS, "eng", PAL, PART_R);
    drawOilBehindPorts(ctx, st, [portIn, portEx]);

    /* Сёдла, направляющие, клапаны, пружины, стаканы, кулачки */
    drawValveSeatsGuides(ctx, st);
    drawValve(ctx, st, st.vin, VALVE.in, th.inv);
    drawValve(ctx, st, st.vex, VALVE.ex, th.exv);
    drawCam(ctx, st, st.vin, VALVE.in);
    drawCam(ctx, st, st.vex, VALVE.ex);
    // декомпрессор: штифт на выпускном валу
    if (st.decomp.w > 0.05) {
      const p = add(VALVE.ex.camC, rot({ x: 1, y: 0 }, st.th / 2), 8);
      circle(ctx, p, 2.2);
      ctx.fillStyle = "#ffd060";
      ctx.fill();
    }

    /* Свеча и катушка */
    sparkPlug(ctx, cb.sparkFlash, th.head, st.wear.parts.plug.broken ? 1 : st.wear.parts.plug.damage);

    /* ── Кривошипно-шатунный механизм: щека → сверление → поршень (задний план) → шатун → пальцы → поршень ── */
    const web = drawCrankWeb(ctx, st, phi);
    {
      const sg = OIL_BY.crankDrill;
      const pts = [{ x: 0, y: 0 }, { x: pin.x * 0.98, y: pin.y * 0.98 }];
      const L = Math.hypot(pts[1].x, pts[1].y);
      drawOilChannel(ctx, st, sg, pts, [0, L], L, dtVis);
    }
    drawPistonBack(ctx, st, crownU, uPin);
    if (st.wear.parts.rod.broken) {
      // Оборванный шатун: верх висит на пальце, низ — на шейке, середины нет (обломки — в картере).
      const rd = { x: pistonPin.x - pin.x, y: pistonPin.y - pin.y };
      const rl = Math.hypot(rd.x, rd.y);
      const ux = rd.x / rl, uy = rd.y / rl;
      const at = (sv, w) => ({ x: pin.x + ux * sv - uy * w, y: pin.y + uy * sv + ux * w });
      const jag = (s0, sgn) => { const out = []; for (let i = 0; i <= 8; i += 1) out.push(at(s0 + sgn * ((i * 7) % 3) * 1.3, -12 + i * 3)); return out; };
      ctx.save();
      ctx.beginPath();
      const lo = [at(-30, -14), ...jag(rl * 0.42, 1), at(-30, 14)];
      const hi = [at(rl + 30, -14), ...jag(rl * 0.62, -1), at(rl + 30, 14)];
      for (const poly2 of [lo, hi]) { poly2.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); }
      ctx.clip();
      drawRod(ctx, st, pin, pistonPin, phi);
      ctx.restore();
    } else drawRod(ctx, st, pin, pistonPin, phi);
    drawPiston(ctx, st, crownU, uPin);
    drawPistonDamage(ctx, st, crownU);
    drawPins(ctx, st, pin, pistonPin, web.a);
    // подача в торец вала идёт в правой крышке картера (не в плоскости разреза) — видна только на оси
    circle(ctx, { x: 0, y: 0 }, 4.5);
    ctx.fillStyle = "rgba(60, 66, 78, 0.9)";
    ctx.fill();

    /* Свободное масло: брызги шатунного подшипника, форсунка, постели, кулачки, слив */
    if (net) {
      const o = net.out;
      const om = st.omega;
      const pinVel = { x: -om * pin.y, y: om * pin.x };
      const rnd = Math.random;
      emitDrops("bigEnd", o.bigEnd, dtR, ts, () => {
        const a = rnd() * TAU;
        const p = { x: pin.x + (BE_OUT + 0.5) * Math.cos(a), y: pin.y + (BE_OUT + 0.5) * Math.sin(a) };
        const rl = Math.hypot(pin.x, pin.y) || 1;
        const vr = 700 + rnd() * 1500;
        return { x: p.x, y: p.y, px: p.x, py: p.y, vx: pinVel.x + (pin.x / rl) * vr, vy: pinVel.y + (pin.y / rl) * vr, zone: "crank", life: 2.5, r: 0.55 };
      }, 700);
      const target = P(crownU - 6, 0);
      const jd = { x: target.x - JET.x, y: target.y - JET.y };
      const jl = Math.hypot(jd.x, jd.y) || 1;
      const vJet = Math.sqrt((2 * Math.max(0, st.oil.p)) / 870) * 1000 * 0.75;
      emitDrops("jet", vJet > 300 ? o.jet : 0, dtR, ts, () => {
        const sp = (rnd() - 0.5) * 0.08;
        const dx = jd.x / jl, dy = jd.y / jl;
        return { x: JET.x, y: JET.y, px: JET.x, py: JET.y, vx: vJet * (dx - dy * sp), vy: vJet * (dy + dx * sp), zone: "crank", life: 2, r: 0.45 };
      }, 400);
      for (const [V, key] of [[VALVE.in, "camIn"], [VALVE.ex, "camEx"]]) {
        emitDrops(key, o[key], dtR, ts, () => {
          const sd = rnd() < 0.5 ? -1 : 1;
          const p = P(V.camU - 2 + rnd() * 3, V.camW + sd * (RJ + 1));
          return { x: p.x, y: p.y, px: p.x, py: p.y, vx: (rnd() - 0.5) * 120, vy: -rnd() * 60, zone: "head", life: 3, r: 0.5 };
        });
      }
      emitDrops("lobes", o.lobes, dtR, ts, () => {
        const V = rnd() < 0.5 ? VALVE.in : VALVE.ex;
        const p = P(CAP_TOP - 9, V.camW + (rnd() - 0.5) * 6);
        const v = 500 + rnd() * 600;
        return { x: p.x, y: p.y, px: p.x, py: p.y, vx: -ax.x * v, vy: -ax.y * v, zone: "head", life: 3, r: 0.45 };
      });
      emitDrops("drain", net.drainQ, dtR, ts, () => ({ x: DRAIN.pts[0].x, y: DRAIN.pts[0].y, px: DRAIN.pts[0].x, py: DRAIN.pts[0].y, s: rnd() * 6, v: 40 + rnd() * 60, off: (rnd() - 0.5) * 4, zone: "drain", life: 8, r: 0.65 }));
      stepDrops(st, ctx, { pistonUnder: crownU - 5, oilTop, poolU }, dtR, ts);
      // масляный туман: на оборотах брызги с шатуна и щёк дробятся в мелкую взвесь по всему картеру
      {
        const rpmAbs = Math.abs(om) * 60 / TAU;
        const mist = 0.16 * clamp(o.bigEnd / 4e-6, 0, 1) * clamp((rpmAbs - 800) / 5000, 0, 1);
        if (mist > 0.005) {
          const g = ctx.createRadialGradient(0, 0, 10, 0, 0, CRANK_R);
          g.addColorStop(0, oilColor(st.thermal.oil, mist * 0.5));
          g.addColorStop(0.75, oilColor(st.thermal.oil, mist));
          g.addColorStop(1, oilColor(st.thermal.oil, mist * 0.6));
          circle(ctx, { x: 0, y: 0 }, CRANK_R - 0.8);
          ctx.fillStyle = g;
          ctx.fill();
        }
      }
      drawDrops(ctx, st, "crank");
      drawDrops(ctx, st, "head");
    }

    /* Маслонасос поверх картера */
    drawPump(ctx, st);

    /* Крепёж: болты картера по разъёму, гайки цилиндра (как у 2Т) */
    for (let i = 0; i < 13; i += 1) {
      const a = (-0.15 + (i / 12) * 1.3) * Math.PI;
      const q = { x: Math.cos(a) * (CRANK_R + WALL * 0.55), y: Math.sin(a) * (CRANK_R + WALL * 0.55) };
      if (q.y < SUMP.y1 + 4 && Math.abs(q.x) < SUMP.x1 + 4) continue;   // в поддоне
      if (q.y > 20 && Math.abs(q.x - q.y * ax.x / ax.y) < HB + 20) continue; // горловина цилиндра
      if (q.x < -60 && q.y < 32) continue;                              // прилив фильтра
      boltHead(ctx, q.x, q.y, 2.4);
    }
    for (const x of [SUMP.x0 + 3, -40, 0, 40, SUMP.x1 - 3]) boltHead(ctx, x, SUMP.y0 - WALL * 0.45, 2.2);

    /* ── Фланец выпуска на головке: шпильки с гайками (как у 2Т) ── */
    flange(ctx, F_EX, { x: 1, y: 0 }, 0.5 * Math.max(28, dAt(0)) + WALL + 6, th.head, 0.5 * dAt(0));

    /* ── Впуск: литой патрубок головки, фланец карбюратора со шпильками (как фланец выпуска) ── */
    flange(ctx, CARB_O, { x: 1, y: 0 }, 28, th.head, 0.5 * PORT_W);
    FP.draw(ctx, PS, "carb", PAL, PART_R); // за золотником — смесь; до золотника воздух показывают штрихи
    drawFCR(ctx, st, dtR, ts);
    updateAndDrawSmoke(ctx, st, exitX, exitY, mca, msa, dtR);
    drawKick(ctx, st, opts.kick);
    if (opts.estart) drawStarter(ctx, st, dtR * ts);

    /* ── Поломки: пробитый картер, эффекты и обломки (js/fourstroke/fs-fx.js) ── */
    const CASE_HOLE = { x: 64, y: -36 };
    if (st.wear.parts.rod.broken) {
      ctx.beginPath();
      for (let i = 0; i <= 16; i += 1) {
        const a = (i / 16) * TAU, r = 9 + ((i * 7) % 5) * 1.6;
        ctx.lineTo(CASE_HOLE.x + Math.cos(a) * r, CASE_HOLE.y + Math.sin(a) * r * 0.8);
      }
      ctx.closePath();
      ctx.fillStyle = "rgb(8, 9, 12)";
      ctx.fill();
      ctx.strokeStyle = "rgba(200, 205, 215, 0.8)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    const FXM = root.FourStrokeFX;
    if (FXM) {
      const thAng = Math.atan2(nx.y, nx.x);
      const G = {
        crown: P(crownU, 0), crownL: P(crownU, -HBc + 2), crownR: P(crownU, HBc - 2), crownUnder: P(crownU - 7, 0),
        wallL: P(crownU - 6, -HBc + 0.5), wallR: P(crownU - 6, HBc - 0.5),
        valveIn: VALVE.in.seat, valveEx: VALVE.ex.seat,
        springIn: add(VALVE.in.seat, VALVE.in.dir, VALVE.in.seatS + 12), springEx: add(VALVE.ex.seat, VALVE.ex.dir, VALVE.ex.seatS + 12),
        camIn: VALVE.in.camC, camEx: VALVE.ex.camC,
        jointL: P(DECK, -(HB + 18)), jointR: P(DECK, HB + 18),
        pin, crank: { x: 0, y: 0 }, rodMid: { x: (pin.x + pistonPin.x) / 2, y: (pin.y + pistonPin.y) / 2 },
        caseHole: CASE_HOLE, caseHoleDir: -0.5,
        sprocket: P(DECK - 40, HB + 8),
        exPort: F_EX, exDir: -0.35, plug: P(PLUG_TIP_U, 0), breather: P(SPLIT_U + 4, -(HB + 36)),
        headFloorY: P(FLOOR_U + 3, 0).y, headX0: P(FLOOR_U + 3, -(HB + 24)).x, headX1: P(FLOOR_U + 3, HB + 24).x,
        tilt: thAng, floorY: SUMP_BOT, sumpX0: SUMP_X0, sumpX1: SUMP_X1, caseR: CRANK_R,
      };
      FXM.frame(st, G, dtR, ts, opts.onBreak);
      FXM.draw(ctx);
    }
    /* ── Режим сборки на рисунке (как редактор геометрии 2Т): точки, которые тянут мышью ── */
    EDIT.handles = [];
    if (opts.edit) {
      const ls = (opts.world && opts.world.labelScale) || 1;
      const H = EDIT.handles;
      const radial = Math.hypot(pin.x, pin.y) || 1;
      H.push({ id: "bore", x: P(DECK - 18, HBc).x, y: P(DECK - 18, HBc).y, axis: nx, label: `Ø ${(SPEC.bore * 1000).toFixed(2)}` });
      H.push({ id: "stroke", x: pin.x, y: pin.y, axis: { x: pin.x / radial, y: pin.y / radial }, label: `ход ${(SPEC.stroke * 1000).toFixed(1)}` });
      H.push({ id: "rod", x: pistonPin.x, y: pistonPin.y, axis: ax, label: `шатун ${(SPEC.rod * 1000).toFixed(1)}` });
      const gj = P(DECK, -(HB + 17));
      H.push({ id: "gasket", x: gj.x, y: gj.y, axis: ax, label: `прокладка ${(s.gasket || 0.6).toFixed(2)}`, left: true });
      const at = (sv) => {
        for (let i = 1; i < route.length; i += 1) {
          if (route[i].s >= sv) {
            const a = route[i - 1], b = route[i], t = (sv - a.s) / Math.max(1e-6, b.s - a.s);
            return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), ang: lerp(a.ang, b.ang, t) };
          }
        }
        return route[route.length - 1];
      };
      // клапаны: край тарелки — диаметр
      for (const k of ["in", "ex"]) {
        const Vv = VALVE[k];
        const sd = Wc(Vv.n) * Vv.w > 0 ? 1 : -1;   // кромка, обращённая к стенке цилиндра
        const q = add(add(Vv.seat, Vv.dir, 0.9), Vv.n, sd * Vv.D / 2);
        H.push({ id: "valve" + k, x: q.x, y: q.y, axis: { x: Vv.n.x * sd, y: Vv.n.y * sd }, label: `клапан Ø${Vv.D.toFixed(1)}`, above: true });
      }
      // впускной канал — наименьший диаметр
      {
        const i = Math.round(INTAKE_PATH.length * 0.55);
        const a = INTAKE_PATH[i - 1], b = INTAKE_PATH[i];
        const tl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        let n = { x: -(b.y - a.y) / tl, y: (b.x - a.x) / tl };
        if (n.y < 0) n = { x: -n.x, y: -n.y };
        H.push({ id: "port", x: b.x + n.x * PORT_W / 2, y: b.y + n.y * PORT_W / 2, axis: n, label: `канал Ø${(Number(s.portIn) || 34).toFixed(1)}` });
      }
      if (anim.stackMouth) H.push({ id: "stack", x: anim.stackMouth.x, y: anim.stackMouth.y, axis: { x: -1, y: 0 }, label: STACK > 0.5 ? `раструб +${STACK.toFixed(0)} мм` : "удлинить раструб" });
      ex.pts.forEach((pt, i) => {
        const r = at(pt.s);
        const n = { x: -Math.sin(r.ang), y: Math.cos(r.ang) };
        H.push({ id: "pipe" + i, pipe: i, x: r.x + n.x * pt.d / 2, y: r.y + n.y * pt.d / 2, axis: n, tan: { x: Math.cos(r.ang), y: Math.sin(r.ang) }, label: `${i === 0 ? "" : pt.s + " мм · "}Ø${pt.d}` });
      });
      const rad = 3.2 * ls;
      ctx.font = `${(4.6 * ls).toFixed(2)}px sans-serif`;
      for (const h of H) {
        const act = opts.edit.active === h.id || opts.edit.hover === h.id;
        circle(ctx, h, act ? rad * 1.45 : rad);
        ctx.fillStyle = h.pipe != null ? "#ff9a3c" : "#ffd25a";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 0.5 * ls;
        ctx.stroke();
        if (act || h.pipe == null) {
          ctx.save();
          if (h.above) ctx.translate(h.x - rad * 2, h.y + rad * 2.2);
          else if (h.left) { ctx.translate(h.x - rad * 1.6, h.y + rad * 0.4); ctx.textAlign = "right"; }
          else ctx.translate(h.x + rad * 1.6, h.y + rad * 0.4);
          ctx.scale(1, -1);
          ctx.lineWidth = 1.2 * ls;
          ctx.strokeStyle = "rgba(10, 14, 22, 0.9)";
          ctx.strokeText(h.label, 0, 0);
          ctx.fillStyle = "#ffe7a8";
          ctx.fillText(h.label, 0, 0);
          ctx.restore();
        }
      }
      EDIT.hitR = rad * 2;
    }
  }

  /**
   * Выхлоп 4Т. Сгоревшая смесь около стехиометрии прозрачна — из глушителя ничего не видно.
   * Чёрный дым — сажа богатой смеси (метка s в объёме глушителя, её приносит газ из цилиндра):
   * подсос, переобогащённые жиклёры, высота. Отстрел — воспламенение кармана несгоревшей смеси
   * в трубе (st.flowVis.popJ, Дж за кадр): вспышка пламени из среза.
   */
  function updateAndDrawSmoke(ctx, st, x, y, ca, sa, dt) {
    const mTail = Math.max(0, st.flowVis.tail || 0);
    const muf = st.vols.muf;
    const M = muf.a + muf.f + muf.b + muf.l;
    const soot = M > 1e-12 ? Math.max(0, muf.s || 0) / M : 0;
    const dark = clamp((soot - 1.5e-4) / 1.2e-3, 0, 1);       // плотность чёрного дыма
    // чёрный дым — пропорционально выходящей массе
    if (dark > 0.02) {
      anim.puffCarry += Math.min(40, mTail * 9000) * dt;
      while (anim.puffCarry >= 1 && anim.puffs.length < 160) {
        anim.puffCarry -= 1;
        const sp = 30 + Math.min(160, mTail * 6000) + Math.random() * 20;
        anim.puffs.push({ kind: "soot", x, y, vx: ca * sp + (Math.random() - 0.5) * 20, vy: sa * sp + (Math.random() - 0.5) * 20, r: 5, life: 0, ttl: 1.6 + Math.random() * 1.2, k: dark });
      }
      if (anim.puffCarry > 1) anim.puffCarry = 1;
    } else anim.puffCarry = 0;
    // сизый дым горящего масла: изношенные кольца, прогоревшее днище
    {
      const rg = st.wear.parts.rings;
      const oilBurn = clamp((rg.wear - 0.45) * 1.8, 0, 1) + (rg.broken && rg.cause.includes("днище") ? 1 : 0);
      if (oilBurn > 0.02 && mTail > 0) {
        anim.oilCarry = (anim.oilCarry || 0) + Math.min(30, mTail * 7000) * oilBurn * dt;
        while (anim.oilCarry >= 1 && anim.puffs.length < 180) {
          anim.oilCarry -= 1;
          const sp = 30 + Math.min(140, mTail * 5000) + Math.random() * 20;
          anim.puffs.push({ kind: "oil", x, y, vx: ca * sp + (Math.random() - 0.5) * 20, vy: sa * sp + (Math.random() - 0.5) * 20, r: 5, life: 0, ttl: 2 + Math.random() * 1.5, k: Math.min(1, oilBurn) });
        }
      }
    }
    // отстрелы
    const popJ = st.flowVis.popJ || 0;
    st.flowVis.popJ = 0;
    if (popJ > 25) {
      const size = clamp(Math.sqrt(popJ / 60), 0.6, 3.5);
      anim.flash = Math.max(anim.flash || 0, Math.min(1, size / 2));
      const n = Math.min(14, 3 + Math.round(size * 3));
      for (let i = 0; i < n && anim.puffs.length < 200; i += 1) {
        const sp = (90 + Math.random() * 160) * (0.7 + 0.3 * size);
        const sprd = (Math.random() - 0.5) * 0.7;
        const c = Math.cos(sprd), sn = Math.sin(sprd);
        anim.puffs.push({ kind: "flame", x, y, vx: (ca * c - sa * sn) * sp, vy: (sa * c + ca * sn) * sp, r: 3 + 2 * size * Math.random(), life: 0, ttl: 0.12 + 0.12 * Math.random() * size, T: 1900 + 300 * Math.random() });
      }
    }
    // догорание прямо в глушителе — языки пламени, пока газ на срезе раскалён
    if (muf.T > 1050 && mTail > 0 && anim.puffs.length < 200 && Math.random() < Math.min(1, mTail * 3000) * dt * 30) {
      anim.puffs.push({ kind: "flame", x, y, vx: ca * 120, vy: sa * 120, r: 3, life: 0, ttl: 0.15, T: muf.T });
    }
    for (let i = anim.puffs.length - 1; i >= 0; i -= 1) {
      const p = anim.puffs[i];
      p.life += dt;
      if (p.life > p.ttl) { anim.puffs.splice(i, 1); continue; }
      const drag = Math.exp(-dt * (p.kind === "flame" ? 6 : 2.2));
      p.vx *= drag; p.vy *= drag;
      p.vy += (p.kind === "flame" ? 60 : 25) * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.r += dt * (p.kind === "flame" ? 30 : 10);
    }
    // вспышка на срезе
    if (anim.flash > 0.01) {
      const r = 10 + 22 * anim.flash;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255, 235, 170, ${0.9 * anim.flash})`);
      g.addColorStop(0.4, `rgba(255, 140, 40, ${0.5 * anim.flash})`);
      g.addColorStop(1, "rgba(255, 90, 20, 0)");
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = g; circle(ctx, { x, y }, r); ctx.fill();
      ctx.restore();
      anim.flash *= Math.exp(-dt * 18);
    }
    for (const p of anim.puffs) {
      const life = p.life / p.ttl;
      if (p.kind === "flame") {
        const c = exhaustRgb(p.T * (1 - 0.5 * life));
        const a = 0.85 * (1 - life);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, css(c, a));
        g.addColorStop(1, css(c, 0));
        ctx.save(); ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = g; circle(ctx, p, p.r); ctx.fill();
        ctx.restore();
      } else if (p.kind === "oil") {
        const a = (1 - life * life) * 0.6 * p.k;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, `rgba(150, 170, 200, ${a})`);
        g.addColorStop(1, "rgba(130, 150, 190, 0)");
        ctx.fillStyle = g; circle(ctx, p, p.r); ctx.fill();
      } else {
        // тёмно-серый (на тёмном фоне сцены чисто чёрный не читается)
        const a = (1 - life * life) * 0.8 * p.k;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, `rgba(78, 74, 70, ${a})`);
        g.addColorStop(0.5, `rgba(62, 60, 58, ${a * 0.65})`);
        g.addColorStop(1, "rgba(50, 50, 50, 0)");
        ctx.fillStyle = g; circle(ctx, p, p.r); ctx.fill();
      }
    }
  }

  /** Экранная точка (CSS-пиксели холста) → мир, мм. */
  function toWorld(x, y) { return { x: (x - view.ox) / view.s, y: (view.oy - y) / view.s }; }
  /** Попадание в головку ручки холодного пуска на дроссельном узле. */
  function hitColdStart(x, y) {
    const c = anim.knobCap;
    if (!c) return false;
    const p = toWorld(x, y);
    return Math.hypot(p.x - c.x, p.y - c.y) <= Math.max(9, 14 / view.s);
  }

  /** Попадание в ручку холодного пуска по точке мира холста 2Т (пиксели). */
  function hitColdStartPx(x, y) {
    const c = anim.knobCap;
    if (!c) return false;
    const p = toWorld(x, y);
    return Math.hypot(p.x - c.x, p.y - c.y) <= Math.max(9, 12 / view.s);
  }

  /** Попадание в кнопку горячего пуска на карбюраторе. */
  function hitHotStartPx(x, y) {
    const c = anim.hotCap;
    if (!c) return false;
    const p = toWorld(x, y);
    return Math.hypot(p.x - c.x, p.y - c.y) <= Math.max(7, 10 / view.s);
  }

  /** Попадание в краник на баке (как у 2Т). */
  function hitTapPx(x, y) {
    const c = anim.tap;
    if (!c) return false;
    const p = toWorld(x, y);
    return Math.hypot(p.x - c.x, p.y - c.y) <= Math.max(9, 14 / view.s);
  }

  /** После сбоя физики (fs-mode.js recoverSimulation, Э1.12): состояние картинки могло набрать NaN — заново. */
  function resetVisuals() {
    sump.eta.fill(0);
    sump.vel.fill(0);
    sump.tilt = 0;
    sump.base = null;
    Object.assign(PS, FP.create());
    Object.assign(oilVis, { phase: {}, drops: [], carry: {}, drain: null, wave: 0 });
  }
  root.FourStrokeRender = { edit: EDIT, draw, KICK, sump, fitView, view, SCENE, toWorld, hitColdStart, hitColdStartPx, hitHotStartPx, hitTapPx, particles: PS, resetVisuals };
})(window);
