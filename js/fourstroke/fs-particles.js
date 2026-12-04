/**
 * Частицы газа 4Т — как у 2Т (js/app/physics/flow-field.js): метки плотности, которые ЕДУТ с газом.
 *
 * Газ разложен на два тракта и цилиндр:
 *  • впуск — одна ось от золотника карбюратора через патрубок и канал головки до тарелки клапана
 *    (объёмы r1 → r2 → ip идут подряд, частица переходит из одного в другой без шва);
 *  • выпуск — одна ось от тарелки клапана через канал, коллектор по ячейкам и глушитель (ep → e1…en → muf);
 *  • цилиндр — частица хранит долю высоты над поршнем e ∈ [0, 1] и смещение поперёк w, поэтому
 *    поршень сам сжимает и разрежает заряд: в ВМТ метки сбиваются под крышу камеры.
 *
 * Скорость частицы в тракте — из массы, прошедшей за кадр через границы объёмов (st.acc, fs-physics):
 * смещение на границе d = Δm / (ρ·A), внутри объёма — линейно между границами (так сжимается и
 * расширяется столб газа). Клапаны: в цилиндр частица входит у тарелки впускного клапана, уходит —
 * ближайшие к тарелке выпускного; поток клапана ещё и раздвигает/стягивает газ (источник/сток),
 * впуск закручивает заряд (тумблинг). Горение превращает свежие метки в продукты сгорания от свечи.
 *
 * Число меток компонента в объёме сверяется с массой: N = m · k, k = c · нарисованная площадь / (ρ_атм · V),
 * т.е. при атмосферной плотности на мм² везде одинаково меток — плотность видна по густоте.
 */
(function (root) {
  "use strict";
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const AFR_ST = 14.7;

  const C0 = 0.07;              // меток на мм² при атмосферной плотности
  const PIPE_K = 0.6;           // в коллекторе и глушителе реже (они длинные и толстые)
  const MAX_N = 4200, MAX_N_SIMPLE = 1900;
  const MAX_MOVE = 26;          // мм за кадр: на реальной скорости газ проходит тракт за миллисекунды
  const MAX_MOVE_CYL = 7;
  const TAU_MIX = 0.003;        // с модельного времени: состав метки подтягивается к составу объёма
  const TAU_T = 0.0015;
  const FLAME_T = 2000;

  function vRho(v) { return Math.max(0.02, v.p / ((v.R || 287) * Math.max(150, v.T))); }
  function vPhi(v) { return v.a > 1e-12 ? AFR_ST * (v.f + v.l) / v.a : (v.f + v.l > 0 ? 3 : 0); }

  /* ───────────── Ось тракта: ломаная, длины, ширина, границы объёмов ───────────── */
  function makeChain(name) {
    return { name, key: "", pts: [], L: [0], total: 0, bnd: [0, 1], hw: () => 5, area: [1], P: [], D: [0, 0] };
  }
  function setChainGeom(ch, key, pts, bnd, hw) {
    if (ch.key === key) return false;
    ch.key = key;
    ch.pts = pts;
    ch.L = [0];
    for (let i = 1; i < pts.length; i += 1) ch.L.push(ch.L[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    ch.total = ch.L[ch.L.length - 1];
    ch.bnd = bnd;
    ch.hw = hw;
    ch.area = [];
    for (let i = 0; i < bnd.length - 1; i += 1) {
      let a = 0;
      for (let s = bnd[i]; s < bnd[i + 1]; s += 1) a += 2 * hw(s + 0.5) * Math.min(1, bnd[i + 1] - s);
      ch.area.push(Math.max(1, a));
    }
    return true;
  }
  function volIndex(ch, s) {
    const b = ch.bnd;
    let i = 0;
    while (i < b.length - 2 && s >= b[i + 1]) i += 1;
    return i;
  }
  function placeOnChain(ch, p) {
    const L = ch.L, pts = ch.pts;
    const s = clamp(p.s, 0, ch.total);
    let lo = 0, hi = L.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L[m] <= s) lo = m; else hi = m; }
    const a = pts[lo], b = pts[hi];
    const ls = L[hi] - L[lo] || 1;
    const t = (s - L[lo]) / ls;
    const nx = -(b.y - a.y) / ls, ny = (b.x - a.x) / ls;
    const off = p.lat * Math.max(0, ch.hw(s) - 1.1);
    p.x = a.x + (b.x - a.x) * t + nx * off;
    p.y = a.y + (b.y - a.y) * t + ny * off;
  }

  function create() {
    return {
      intake: makeChain("intake"),
      exhaust: makeChain("exhaust"),
      cyl: [],
      free: [],
      carry: { ex: 0, inBack: 0 },
      tumble: 0,
      inited: false,
    };
  }

  function newP(sp, phi, T) {
    return { s: 0, lat: 0, w: 0, e: 0, sp, phi, T, flash: 0, x: 0, y: 0, vi: 0 };
  }

  /* ───────────── Шаг ───────────── */
  /**
   * geo: { intake: {key, pts, bnd, hw, vols, A}, exhaust: {…}, cyl: {P, u0, h, HB, Href, inW, exW, inD, exD, Vbdc} },
   * A — площади сечений на границах (м²) для пересчёта Δm в смещение.
   */
  function step(ps, st, geo, dtReal, simplified) {
    const acc = st.acc;
    const simDt = acc.sim;
    const V = st.vols;
    const lkR12 = st.links.find((l) => l.a === V.r1 && l.b === V.r2);
    const lkR2i = st.links.find((l) => l.a === V.r2 && l.b === V.ip);
    const exh = st.links.filter((l) => l.exh);
    const dmIn = [acc.th, lkR12 ? lkR12.acc || 0 : 0, lkR2i ? lkR2i.acc || 0 : 0, acc.in];
    const dmEx = [acc.ex, ...exh.map((l) => l.acc || 0), acc.tail];
    // кадр прочитан — копим заново
    acc.th = acc.in = acc.ex = acc.tail = acc.sim = 0;
    for (const l of st.links) l.acc = 0;

    const rho0 = (st.P0 || 101325) / (287 * (st.T0 || 293));
    const c = simplified ? C0 * 0.5 : C0;
    const maxN = simplified ? MAX_N_SIMPLE : MAX_N;
    const gi = geo.intake, ge = geo.exhaust, gc = geo.cyl;
    if (setChainGeom(ps.intake, gi.key, gi.pts, gi.bnd, gi.hw)) ps.intake.P = [];
    if (setChainGeom(ps.exhaust, ge.key, ge.pts, ge.bnd, ge.hw)) { ps.exhaust.P = []; ps.exhaustInit = true; }
    const chains = [
      { ch: ps.intake, vols: gi.vols, A: gi.A, dm: dmIn, kk: gi.vols.map(() => c) },
      { ch: ps.exhaust, vols: ge.vols, A: ge.A, dm: dmEx, kk: ge.vols.map((_, i) => (i === 0 ? c : c * PIPE_K)) },
    ];
    for (const C of chains) C.k = C.vols.map((v, i) => (C.kk[i] * C.ch.area[i]) / (rho0 * v.V));
    const kCyl = (c * 2 * gc.HB * gc.Href) / (rho0 * gc.Vbdc);

    const moving = simDt > 0;
    const rDt = moving ? Math.min(0.1, dtReal) : 0;
    const kMix = moving ? 1 - Math.exp(-simDt / TAU_MIX) : 0;
    const kT = moving ? 1 - Math.exp(-simDt / TAU_T) : 0;
    const total = () => ps.intake.P.length + ps.exhaust.P.length + ps.cyl.length;
    const init = !ps.inited;

    // 1) Смещения на границах объёмов, мм за кадр.
    for (const C of chains) {
      const n = C.vols.length;
      C.ch.D = C.dm.map((dm, b) => {
        const up = dm >= 0 ? C.vols[Math.max(0, b - 1)] : C.vols[Math.min(n - 1, b)];
        return clamp((dm / (vRho(up) * C.A[b])) * 1000, -MAX_MOVE, MAX_MOVE);
      });
    }

    const toCyl = [];
    // 2) Перенос по оси тракта.
    for (const C of chains) {
      const ch = C.ch, D = ch.D, b = ch.bnd;
      const keep = [];
      for (const p of ch.P) {
        if (moving) {
          const i = volIndex(ch, p.s);
          const t = clamp((p.s - b[i]) / Math.max(1e-6, b[i + 1] - b[i]), 0, 1);
          const v = C.vols[i];
          const jit = 0.55 * Math.sqrt(Math.max(150, v.T) / 300) * Math.sqrt(rDt * 60);
          p.s += lerp(D[i], D[i + 1], t) + (Math.random() - 0.5) * jit;
          p.lat = clamp(p.lat + (Math.random() - 0.5) * jit / Math.max(4, ch.hw(p.s)), -1, 1);
        }
        if (p.s < 0) {
          if (ch === ps.intake) toFree(ps, ch, p); // обратный выброс изо рта карбюратора
          else { p.from = "ex"; toCyl.push(p); } // обратный заброс из канала выпуска в цилиндр
          continue;
        }
        if (p.s > ch.total) {
          if (ch === ps.intake) { p.from = "in"; toCyl.push(p); }
          // из глушителя — в атмосферу (шлейф рисует fs-render по расходу на срезе)
          continue;
        }
        keep.push(p);
      }
      ch.P = keep;
    }

    // 3) Цилиндр: источник/сток у клапанов, тумблинг, дрожание.
    const vc = V.cyl;
    const rhoC = vRho(vc);
    const areaN = 2 * gc.HB * gc.Href;
    const inQ = (dmIn[3] / Math.max(0.02, dmIn[3] >= 0 ? vRho(V.ip) : rhoC)) / Math.max(1e-7, vc.V) * areaN; // мм² нормированной площади
    const exQ = (dmEx[0] / Math.max(0.02, dmEx[0] >= 0 ? rhoC : vRho(V.ep))) / Math.max(1e-7, vc.V) * areaN;
    if (moving) {
      // угловая скорость вихря ∝ доле рабочего объёма, вошедшей за секунду
      const drive = dmIn[3] > 0 ? (2.2 * (dmIn[3] / vRho(V.ip))) / gc.Vd / Math.max(1e-6, simDt) : 0;
      if (drive > ps.tumble) ps.tumble += (drive - ps.tumble) * (1 - Math.exp(-simDt / 0.002));
      else ps.tumble *= Math.exp(-simDt / 0.006);
    }
    const yc = gc.Href / 2;
    const rot = clamp(ps.tumble * simDt, 0, 0.22);
    const inPt = { w: gc.inW, y: gc.Href }, exPt = { w: gc.exW, y: gc.Href };
    for (const p of ps.cyl) {
      if (!moving) break;
      let y = p.e * gc.Href, w = p.w;
      let dw = 0, dy = 0;
      // источник/сток: смещение Q/(π r) от тарелки клапана
      for (const [pt, Q] of [[inPt, 0.6 * inQ], [exPt, -0.6 * exQ]]) {
        if (!Q) continue;
        const rx = w - pt.w, ry = y - pt.y;
        const r = Math.max(5, Math.hypot(rx, ry));
        const d = clamp(Q / (Math.PI * r), -MAX_MOVE_CYL, MAX_MOVE_CYL);
        dw += (rx / r) * d; dy += (ry / r) * d;
      }
      // тумблинг: вращение по эллипсу (верх — от впуска к выпуску)
      if (rot > 0) {
        const ex = (y - yc) * (gc.HB / yc), ey = -w * (yc / gc.HB);
        dw += ex * rot; dy += ey * rot;
      }
      const jit = 0.5 * Math.sqrt(Math.max(150, vc.T) / 300) * Math.sqrt(rDt * 60);
      w = clamp(w + dw + (Math.random() - 0.5) * jit, -gc.HB + 1, gc.HB - 1);
      y = clamp(y + dy + (Math.random() - 0.5) * jit, 0.01 * gc.Href, 0.99 * gc.Href);
      p.w = w; p.e = y / gc.Href;
    }
    relaxCyl(ps.cyl, gc);

    // 4) Вход в цилиндр — у тарелки своего клапана.
    for (const p of toCyl) {
      const src = p.from === "in" ? { w: gc.inW, D: gc.inD } : { w: gc.exW, D: gc.exD };
      p.w = clamp(src.w + (Math.random() - 0.5) * src.D * 0.9, -gc.HB + 1, gc.HB - 1);
      p.e = 0.985 - Math.random() * 0.06;
      ps.cyl.push(p);
    }
    // 5) Выход из цилиндра — ближайшие к тарелке метки уходят в канал (число — по массе и плотности меток канала).
    if (moving) {
      const exCh = ps.exhaust, inCh = ps.intake;
      if (dmEx[0] > 0) {
        ps.carry.ex += dmEx[0] * chains[1].k[0];
        const n = Math.floor(ps.carry.ex);
        ps.carry.ex -= n;
        const span = clamp(Math.abs(exCh.D[0]), 1.5, MAX_MOVE);
        for (const p of takeNearest(ps, gc, gc.exW, n)) { p.s = Math.random() * span; p.lat = (Math.random() * 2 - 1) * 0.9; exCh.P.push(p); }
      } else ps.carry.ex = 0;
      if (dmIn[3] < 0) {
        ps.carry.inBack += -dmIn[3] * chains[0].k[2];
        const n = Math.floor(ps.carry.inBack);
        ps.carry.inBack -= n;
        const span = clamp(Math.abs(inCh.D[3]), 1.5, MAX_MOVE);
        for (const p of takeNearest(ps, gc, gc.inW, n)) { p.s = inCh.total - Math.random() * span; p.lat = (Math.random() * 2 - 1) * 0.9; inCh.P.push(p); }
      } else ps.carry.inBack = 0;
    }

    // 6) Сверка с массой: горение (свежие → продукты), лишние уходят по течению, недостающие входят против.
    const limit = (d) => (init ? d : Math.max(2, Math.ceil(d * 0.5)));
    for (const C of chains) {
      const ch = C.ch, n = C.vols.length;
      const fullInit = init || (ch === ps.exhaust && ps.exhaustInit);
      const lim = (d) => (fullInit ? d : limit(d));
      const buckets = C.vols.map(() => [[], []]);
      for (const p of ch.P) { p.vi = volIndex(ch, p.s); buckets[p.vi][p.sp].push(p); }
      const removed = new Set();
      for (let i = 0; i < n; i += 1) {
        const v = C.vols[i];
        const k = C.k[i];
        const tgt = [Math.round((v.a + v.f + v.l) * k), Math.round(v.b * k)];
        const B = buckets[i];
        convertBurn(B, tgt, v, null);
        const dA = ch.D[i], dB = ch.D[i + 1];
        const s0 = ch.bnd[i], s1 = ch.bnd[i + 1];
        for (let sp = 0; sp < 2; sp += 1) {
          const list = B[sp];
          const diff = list.length - tgt[sp];
          if (diff > 0) {
            // уходят те, что у границы оттока
            const outB = (dB > 0 ? dB : 0) >= (dA < 0 ? -dA : 0);
            const any = Math.abs(dA) + Math.abs(dB) > 0.05;
            if (any) list.sort((p1, p2) => (outB ? p2.s - p1.s : p1.s - p2.s));
            else shuffle(list);
            for (let j = 0; j < lim(diff); j += 1) removed.add(list[j]);
          } else if (diff < 0) {
            const inA = dA > 0 ? dA : 0, inB = dB < 0 ? -dB : 0;
            for (let j = 0; j < lim(-diff) && total() < maxN; j += 1) {
              const p = newP(sp, vPhi(v), sp ? v.T : 0);
              if (fullInit || inA + inB < 0.3) p.s = s0 + Math.random() * (s1 - s0);
              else if (inA >= inB) p.s = s0 + Math.random() * Math.min(s1 - s0, inA);
              else p.s = s1 - Math.random() * Math.min(s1 - s0, inB);
              p.lat = Math.random() * 2 - 1;
              ch.P.push(p);
            }
          }
        }
      }
      if (removed.size) ch.P = ch.P.filter((p) => !removed.has(p));
      for (const p of ch.P) {
        const v = C.vols[volIndex(ch, p.s)];
        tint(p, v, kMix, kT, rDt);
        placeOnChain(ch, p);
      }
    }
    ps.exhaustInit = false;
    {
      const B = [[], []];
      for (const p of ps.cyl) B[p.sp].push(p);
      const tgt = [Math.round((vc.a + vc.f + vc.l) * kCyl), Math.round(vc.b * kCyl)];
      const plug = gc.P(gc.u0 + gc.h(0), 0);
      for (const p of ps.cyl) cylPos(gc, p);
      convertBurn(B, tgt, vc, plug);
      const removed = new Set();
      for (let sp = 0; sp < 2; sp += 1) {
        const list = B[sp];
        const diff = list.length - tgt[sp];
        if (diff > 0) {
          const sinkW = dmEx[0] > 0 ? gc.exW : dmIn[3] < 0 ? gc.inW : null;
          if (sinkW !== null) {
            const q = gc.P(gc.u0 + gc.h(sinkW), sinkW);
            list.sort((a, b) => (a.x - q.x) ** 2 + (a.y - q.y) ** 2 - ((b.x - q.x) ** 2 + (b.y - q.y) ** 2));
          } else shuffle(list);
          for (let j = 0; j < limit(diff); j += 1) removed.add(list[j]);
        } else if (diff < 0) {
          const srcW = dmIn[3] > 0 ? gc.inW : dmEx[0] < 0 ? gc.exW : null;
          const srcD = srcW === gc.inW ? gc.inD : gc.exD;
          for (let j = 0; j < limit(-diff) && total() < maxN; j += 1) {
            const p = newP(sp, vPhi(vc), sp ? vc.T : 0);
            if (srcW === null || init) { p.w = (Math.random() * 2 - 1) * (gc.HB - 1); p.e = 0.02 + Math.random() * 0.96; }
            else { p.w = srcW + (Math.random() - 0.5) * srcD * 0.9; p.e = 0.985 - Math.random() * 0.08; }
            ps.cyl.push(p);
          }
        }
      }
      if (removed.size) ps.cyl = ps.cyl.filter((p) => !removed.has(p));
      for (const p of ps.cyl) { tint(p, vc, kMix, kT, rDt); cylPos(gc, p); }
    }

    // 7) Выброшенное изо рта карбюратора: летит по инерции и тает (реальное время).
    const dtF = Math.min(0.1, dtReal);
    ps.free = ps.free.filter((f) => {
      f.life += dtF;
      f.vx *= Math.exp(-3 * dtF); f.vy *= Math.exp(-3 * dtF);
      f.x += f.vx * dtF; f.y += f.vy * dtF + (Math.random() - 0.5) * 0.3;
      return f.life < f.ttl;
    });
    ps.inited = true;
  }

  function toFree(ps, ch, p) {
    if (ps.free.length > 220) return;
    p.s = 0;
    placeOnChain(ch, p);
    const sp = 40 + Math.random() * 60;
    p.vx = -sp; p.vy = (Math.random() - 0.5) * sp * 0.6;
    p.life = 0; p.ttl = 0.7 + Math.random() * 0.5;
    ps.free.push(p);
  }

  /** Горение/догорание: недостающие продукты — из свежих меток, ближе к свече — раньше. */
  function convertBurn(B, tgt, v, plug) {
    let need = Math.min(tgt[1] - B[1].length, B[0].length - tgt[0]);
    if (need <= 0) return;
    const list = B[0];
    if (plug) list.sort((a, b) => (a.x - plug.x) ** 2 + (a.y - plug.y) ** 2 - ((b.x - plug.x) ** 2 + (b.y - plug.y) ** 2));
    else shuffle(list);
    while (need > 0 && list.length) {
      const p = list.shift();
      p.sp = 1;
      p.T = Math.max(FLAME_T, v.T);
      p.flash = 0.18;
      B[1].push(p);
      need -= 1;
    }
  }

  function tint(p, v, kMix, kT, rDt) {
    if (p.sp === 0) p.phi += (vPhi(v) - p.phi) * kMix;
    else p.T += (v.T - p.T) * kT;
    if (p.flash > 0) p.flash = Math.max(0, p.flash - rDt);
  }

  function cylPos(gc, p) {
    const q = gc.P(gc.u0 + p.e * gc.h(p.w), p.w);
    p.x = q.x; p.y = q.y;
  }

  /** Ближайшие к тарелке клапана метки цилиндра (вынимаются из цилиндра). */
  function takeNearest(ps, gc, w, n) {
    if (n <= 0 || !ps.cyl.length) return [];
    const q = gc.P(gc.u0 + gc.h(w), w);
    for (const p of ps.cyl) cylPos(gc, p);
    ps.cyl.sort((a, b) => (a.x - q.x) ** 2 + (a.y - q.y) ** 2 - ((b.x - q.x) ** 2 + (b.y - q.y) ** 2));
    return ps.cyl.splice(0, Math.min(n, ps.cyl.length));
  }

  /**
   * Газ сам заполняет объём: слишком близкие метки расталкиваются до среднего шага.
   * Шаг считается в координатах «как в НМТ» (w, e·Href), поэтому при сжатии метки остаются густыми.
   */
  function relaxCyl(list, gc) {
    const n = list.length;
    if (n < 4) return;
    const d0 = 0.75 * Math.sqrt((2 * gc.HB * gc.Href) / n);
    const h = Math.max(2, d0);
    const grid = new Map();
    for (const p of list) {
      const key = (Math.floor(p.w / h) + 512) * 1024 + Math.floor((p.e * gc.Href) / h);
      let l = grid.get(key);
      if (!l) grid.set(key, (l = []));
      l.push(p);
    }
    for (const p of list) {
      const y = p.e * gc.Href;
      const gx = Math.floor(p.w / h), gy = Math.floor(y / h);
      let dx = 0, dy = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const l = grid.get((gx + ox + 512) * 1024 + gy + oy);
          if (!l) continue;
          for (const q of l) {
            if (q === p) continue;
            const ex = p.w - q.w, ey = y - q.e * gc.Href;
            const d2 = ex * ex + ey * ey;
            if (d2 >= d0 * d0) continue;
            const d = Math.sqrt(d2) || 0.01;
            const push = (d0 - d) / d0;
            dx += (d2 > 1e-6 ? ex / d : Math.random() - 0.5) * push;
            dy += (d2 > 1e-6 ? ey / d : Math.random() - 0.5) * push;
          }
        }
      }
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const k = Math.min(0.6 * d0, len * 0.5) / len;
      p.w = clamp(p.w + dx * k, -gc.HB + 1, gc.HB - 1);
      p.e = clamp((y + dy * k) / gc.Href, 0.01, 0.99);
    }
  }

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i -= 1) { const j = (Math.random() * (i + 1)) | 0; const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  /* ───────────── Рисование ───────────── */
  /**
   * group: "carb" — карбюратор за золотником и выброс изо рта; "eng" — канал впуска, цилиндр, канал выпуска;
   * "pipe" — коллектор и глушитель. pal: { mixtureRgb(phi), exhaustRgb(T), css(rgb, a) }.
   */
  function draw(ctx, ps, group, pal, r = 0.9) {
    const sel = [];
    if (group === "carb") {
      const b1 = ps.intake.bnd[1];
      for (const p of ps.intake.P) if (p.s < b1) sel.push(p);
    } else if (group === "eng") {
      const b1 = ps.intake.bnd[1], e1 = ps.exhaust.bnd[1];
      for (const p of ps.intake.P) if (p.s >= b1) sel.push(p);
      for (const p of ps.exhaust.P) if (p.s < e1) sel.push(p);
      for (const p of ps.cyl) sel.push(p);
    } else if (group === "pipe") {
      const e1 = ps.exhaust.bnd[1];
      for (const p of ps.exhaust.P) if (p.s >= e1) sel.push(p);
    }
    const fresh = new Map(), burnt = new Map();
    for (const p of sel) {
      if (p.sp === 0) {
        const q = Math.round(clamp(p.phi, 0, 3) * 10);
        let path = fresh.get(q);
        if (!path) fresh.set(q, (path = new Path2D()));
        path.moveTo(p.x + r, p.y); path.arc(p.x, p.y, r, 0, Math.PI * 2);
      } else {
        const T = p.flash > 0 ? Math.max(p.T, 2200) : p.T;
        const q = Math.round(clamp(T, 300, 2600) / 50);
        let path = burnt.get(q);
        if (!path) burnt.set(q, (path = new Path2D()));
        path.moveTo(p.x + r, p.y); path.arc(p.x, p.y, r, 0, Math.PI * 2);
      }
    }
    for (const [q, path] of fresh) {
      const phi = q / 10;
      ctx.fillStyle = pal.css(pal.mixtureRgb(phi), 0.5 + 0.22 * clamp(phi / 0.55, 0, 1));
      ctx.fill(path);
    }
    for (const [q, path] of burnt) {
      const T = q * 50;
      const ex = pal.exhaustRgb(T);
      const glow = clamp((T - 900) / 900, 0, 1);
      if (glow > 0) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.lineWidth = r * 2.2 * (1 + glow);
        ctx.strokeStyle = pal.css([ex[0], ex[1] * 0.7, ex[2] * 0.5], 0.28 * glow);
        ctx.stroke(path);
        ctx.restore();
      }
      ctx.fillStyle = pal.css(ex, glow > 0 ? 0.75 + 0.25 * glow : 0.62);
      ctx.fill(path);
    }
    if (group === "carb" && ps.free.length) {
      for (const f of ps.free) {
        const a = clamp(1 - f.life / f.ttl, 0, 1);
        ctx.fillStyle = f.sp === 0 ? pal.css(pal.mixtureRgb(f.phi), 0.6 * a) : pal.css(pal.exhaustRgb(f.T), 0.55 * a);
        ctx.beginPath();
        ctx.arc(f.x, f.y, r * (1 + 0.8 * (1 - a)), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function reset(ps) {
    ps.intake.P = []; ps.exhaust.P = []; ps.cyl = []; ps.free = [];
    ps.inited = false; ps.tumble = 0;
  }

  root.FourStrokeParticles = { create, step, draw, reset };
})(typeof window !== "undefined" ? window : globalThis);
