/**
 * Квазиодномерная газодинамика трубы переменного сечения для 4Т (впуск и выпуск) —
 * тот же метод, что у резонатора 2Т (js/engine-core/two-stroke/exhaust-pipe.js):
 *     ∂(ρA)/∂t  + ∂(ρuA)/∂s         = 0
 *     ∂(ρuA)/∂t + ∂((ρu² + p)A)/∂s  = p·dA/ds − τ_w·πD
 *     ∂(EA)/∂t  + ∂(u(E + p)A)/∂s    = −q_w·πD
 *     ∂(ρYA)/∂t + ∂(ρuYA)/∂s        = 0   (Y — воздух, пары бензина, капли, метка сажи)
 * Конечные объёмы, поток через грани — HLLC, второй порядок — MUSCL-Hancock (ван Альбада).
 * Газ в одной трубе — с постоянными γ и R (впуск — воздух, выпуск — продукты сгорания).
 *
 * Границы:
 *   • «open» — открытый конец в атмосферу: при вытекании за срезом атмосферное давление,
 *     при втекании — изоэнтропийный разгон из покоящейся атмосферы (p₀, T₀);
 *   • «node» — щель (Cd·A задаёт двигатель: клапан, выход в глушитель) в 0D-объём
 *     (цилиндр, глушитель). Расход — по уравнению истечения, неявно по давлениям после подшага;
 *     в трубу входит импульс струи. Обмен с объёмом копится в junction.acc, двигатель применяет.
 * Внутренние сужения (золотник карбюратора) — та же щель между двумя соседними ячейками:
 * поток массы и энергии общий, а импульс у каждой стороны свой (разницу держит стенка/золотник).
 * Так волны проходят через открытый газ почти без потерь (потеря на смешении струи — сама
 * собой, по Борда — Карно), а прикрытый золотник запирается, как настоящий.
 */
(function (root) {
  "use strict";

  const CFL = 0.85;
  const FRICTION_CF = 0.0045;
  const HEAT_BOOST = 1.6;
  const ACOUSTIC_OMEGA = 2 * Math.PI * 180;
  // Стоящий мотор (radK → 1): потери в акустическом пограничном слое считаются на частоте
  // стоячих волн канала (≈1 кГц, ×2.5 к 180 Гц) с запасом. Без этого после неудачной остановки
  // волна между прикрытым золотником и закрытым клапаном (горячий канал) держалась сама —
  // «свист» заглушенного мотора. На ходу (radK = 0) ничего не меняется.
  const STILL_DAMP = 8;
  const LV = 350e3;

  function slope(a, b) {
    if (a * b <= 0) return 0;
    return (a * b * (a + b)) / (a * a + b * b);
  }

  /**
   * opts: { len (м), dx (м), dAt(s) → диаметр, м; gamma, R; p, T — начальное состояние; ya — доля воздуха;
   *         left: {type:"open"|"node"}, right: {...}; restrictions: [s, …] — положения сужений (м) }
   */
  function create(opts) {
    const n = Math.max(4, Math.round(opts.len / opts.dx));
    const dx = opts.len / n;
    const g = opts.gamma, R = opts.R;
    const P = {
      n, dx, len: n * dx, g, R, cp: (g * R) / (g - 1),
      Af: new Float64Array(n + 1), Ac: new Float64Array(n), Vc: new Float64Array(n), Dc: new Float64Array(n), Leff: new Float64Array(n),
      rho: new Float64Array(n), mom: new Float64Array(n), E: new Float64Array(n),
      ra: new Float64Array(n), rf: new Float64Array(n), rl: new Float64Array(n), rs: new Float64Array(n),
      // рабочие
      wr: new Float64Array(n), wu: new Float64Array(n), wp: new Float64Array(n), wc: new Float64Array(n),
      wy: [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)],
      d: [new Float64Array(n), new Float64Array(n), new Float64Array(n)],
      L: [new Float64Array(n), new Float64Array(n), new Float64Array(n)],
      Rr: [new Float64Array(n), new Float64Array(n), new Float64Array(n)],
      fM: new Float64Array(n + 1), fPl: new Float64Array(n + 1), fPr: new Float64Array(n + 1), fE: new Float64Array(n + 1),
      fY: [new Float64Array(n + 1), new Float64Array(n + 1), new Float64Array(n + 1), new Float64Array(n + 1)],
      restr: new Float64Array(n + 1),      // Cd·A сужения на грани (0 — нет сужения)
      isRestr: new Uint8Array(n + 1),
      linkM: new Float64Array(n + 1),      // расход инерционной связи сужения, кг/с
      faceAcc: new Float64Array(n + 1),    // Σ ṁ·dt через грань (кг, + по оси) — для частиц и сводок
      faceMd: new Float64Array(n + 1),
      yAcc0: new Float64Array(4), yAccN: new Float64Array(4), // Σ потоков компонентов через концы (кг, + по оси)     // ṁ через грань на последнем шаге, кг/с
      wallT: new Float64Array(n),          // температура стенки по ячейкам
      wallTag: new Array(n).fill(null),    // куда уходит тепло стенки (узел тепловой модели)
      heatOut: {},                         // Дж по узлам с последнего чтения
      wHA: new Float64Array(n), wKq: new Float64Array(n), wKl: new Float64Array(n),
      heatAcc: 1,
      tAcc: 0, hNext: 1e-6,
      left: Object.assign({ type: "open", At: 0, node: null }, opts.left || {}),
      right: Object.assign({ type: "open", At: 0, node: null }, opts.right || {}),
      p0: opts.p, T0: opts.T,
    };
    for (const b of [P.left, P.right]) b.acc = { mOut: 0, a: 0, f: 0, b: 0, l: 0, s: 0, H: 0, mIn: 0, dtSum: 0 };
    for (let i = 0; i <= n; i += 1) {
      const d = opts.dAt(i * dx);
      P.Af[i] = (Math.PI / 4) * d * d;
    }
    for (let i = 0; i < n; i += 1) {
      const d1 = opts.dAt(i * dx), d2 = opts.dAt((i + 1) * dx);
      P.Vc[i] = (Math.PI / 12) * dx * (d1 * d1 + d1 * d2 + d2 * d2);
      P.Ac[i] = P.Vc[i] / dx;
      P.Dc[i] = 0.5 * (d1 + d2);
      P.Leff[i] = Math.min(dx, P.Vc[i] / Math.max(P.Af[i], P.Af[i + 1]));
      P.wallT[i] = opts.T;
    }
    for (const s of opts.restrictions || []) {
      const k = clampInt(Math.round(s / dx), 1, n - 1);
      P.isRestr[k] = 1;
    }
    fill(P, opts.p, opts.T, opts.ya == null ? 1 : opts.ya, 0);
    return P;
  }

  function clampInt(x, a, b) { return x < a ? a : x > b ? b : x; }

  function fill(P, p, T, ya, yf) {
    const r = p / (P.R * T);
    for (let i = 0; i < P.n; i += 1) {
      P.rho[i] = r; P.mom[i] = 0; P.E[i] = p / (P.g - 1);
      P.ra[i] = r * ya; P.rf[i] = r * yf; P.rl[i] = 0; P.rs[i] = 0;
    }
  }

  /** Состояние ячейки. */
  function cell(P, i) {
    const k = clampInt(i, 0, P.n - 1);
    const r = P.rho[k], u = P.mom[k] / r;
    const p = (P.g - 1) * (P.E[k] - 0.5 * r * u * u);
    return { rho: r, u, p, T: p / (r * P.R), ya: P.ra[k] / r, yf: P.rf[k] / r, yl: P.rl[k] / r, ys: P.rs[k] / r };
  }
  function cellP(P, i) {
    const k = clampInt(i, 0, P.n - 1);
    const r = P.rho[k], m = P.mom[k];
    return (P.g - 1) * (P.E[k] - (0.5 * m * m) / r);
  }

  /** Перенести состояние из старой трубы (по относительной координате). */
  function resample(dst, src) {
    for (let i = 0; i < dst.n; i += 1) {
      const x = ((i + 0.5) / dst.n) * src.n - 0.5;
      const j = clampInt(Math.round(x), 0, src.n - 1);
      dst.rho[i] = src.rho[j]; dst.mom[i] = src.mom[j] * (dst.Ac[i] > 0 ? 1 : 0); dst.E[i] = src.E[j];
      dst.ra[i] = src.ra[j]; dst.rf[i] = src.rf[j]; dst.rl[i] = src.rl[j]; dst.rs[i] = src.rs[j];
    }
  }

  /* Расход через щель (сжимаемый газ, запирание), кг/с; up — p0, T0 торможения, dn — статическое. */
  function orifice(P, At, p0, T0, pd) {
    if (!(At > 0) || !(p0 > 0)) return 0;
    const g = P.g;
    let r = pd / p0;
    const rc = Math.pow(2 / (g + 1), g / (g - 1));
    if (r < rc) r = rc;
    if (r >= 1) return 0;
    const psi = Math.sqrt(((2 * g) / (g - 1)) * (Math.pow(r, 2 / g) - Math.pow(r, (g + 1) / g)));
    return (At * p0 * psi) / Math.sqrt(P.R * T0);
  }

  /** Давление и температура торможения ячейки при скорости un к щели (un ≤ 0 — от щели: статика). */
  function stag(P, p, T, un) {
    if (!(un > 0)) return [p, T];
    const T0 = T + (un * un) / (2 * P.cp);
    return [p * Math.pow(T0 / T, P.g / (P.g - 1)), T0];
  }

  /**
   * Щель как инерционная связь: столб газа длиной ≈dx между соседями (ячейка–ячейка или
   * ячейка–узел), dṁ/dt = A₀/L·(p_L − p_R − Δp_потерь). Потери — по сужению Cd·A (Борда — Карно,
   * неявно: на почти закрытой щели связь «жёсткая»), расход не выше критического (запирание).
   * В открытом положении связь ничем не отличается от обычной грани — волны проходят свободно.
   * kind: 0 — сужение в трубе (одна площадь по обе стороны), 1 — щель из узла (L) в трубу (R),
   * 2 — из трубы (L) в узел (R). m — расход с прошлого подшага (+ слева направо).
   */
  function linkFlow(P, m, At, A0, sL, sR, h, kind) {
    if (!(At > 1e-10)) return 0;
    const g = P.g;
    const Lc = P.dx;
    const a = At / A0;
    // Потери (статика → статика) при течении L→R и R→L, в долях m²/(2ρA₀²).
    const bc = (x) => (x < 1 ? (1 / x - 1) * (1 / x - 1) : 0);
    const plen = (x) => Math.max(0, 1 / (x * x) - 1);       // струя в объём: напор теряется весь
    const jet = (x) => bc(x) + 1;                            // из объёма в трубу: с восстановлением
    let Kf, Kb;
    if (kind === 0) { Kf = bc(a); Kb = Kf; }
    else if (kind === 1) { Kf = jet(a); Kb = plen(a); }
    else { Kf = plen(a); Kb = jet(a); }
    let ms = m + h * (A0 / Lc) * (sL.p - sR.p);
    const up = ms >= 0 ? sL : sR;
    const rho = up.p / (P.R * up.T);
    const K = ms >= 0 ? Kf : Kb;
    // Неявно по новому расходу: m + Y·|m|·m = S (квадратное уравнение) — устойчиво и точно в
    // установившемся течении даже на почти закрытой щели, где K ~ 10⁴.
    const Y = (h * (A0 / Lc) * K) / (2 * rho * A0 * A0);
    if (Y > 1e-12) {
      const S = Math.abs(ms);
      ms = Math.sign(ms) * (2 * S) / (1 + Math.sqrt(1 + 4 * Y * S));
    }
    // Запирание: не больше критического расхода через Cd·A от полного давления источника.
    const [p0, T0] = stag(P, up.p, up.T, ms >= 0 ? up.u : -up.u);
    const crit = (At * p0 * Math.sqrt(g * Math.pow(2 / (g + 1), (g + 1) / (g - 1)))) / Math.sqrt(P.R * T0);
    if (ms > crit) ms = crit; else if (ms < -crit) ms = -crit;
    return ms;
  }

  /**
   * Шаг трубы на dt (копит время до шага Куранта). Перед вызовом двигатель задаёт:
   * left/right.At (Cd·A щели к узлу), left/right.node (0D-объём: p, T, R, V, a, f, b, l, s),
   * restr[k] (Cd·A сужений), amb {p, T}. Возвращает true, если шаг сделан.
   */
  function step(P, dt, amb) {
    P.tAcc += dt;
    if (P.tAcc < P.hNext) return false;
    dt = P.tAcc;
    P.tAcc = 0;
    P.lastDt = dt;
    const n = P.n, g = P.g, gm = g - 1, Rg = P.R, cp = P.cp;
    const { rho, mom, E, ra, rf, rl, rs, wr, wu, wp, wc, wy, d, L, Rr, fM, fPl, fPr, fE, fY, Af, Vc, Ac, Leff, restr, isRestr } = P;
    const dx = P.dx;
    const sp = [ra, rf, rl, rs];
    const wy0 = wy[0], wy1 = wy[1], wy2 = wy[2], wy3 = wy[3];
    const fY0 = fY[0], fY1 = fY[1], fY2 = fY[2], fY3 = fY[3];
    // Локальные копии узлов: давление меняется по ходу подшагов.
    const nodes = [];
    for (const b of [P.left, P.right]) {
      if (b.type !== "node" || !b.node) { b.loc = null; continue; }
      const v = b.node;
      const m = v.a + v.f + v.b + v.l;
      b.loc = {
        p: v.p, T: v.T, V: v.V, R: v.R || Rg,
        y: m > 1e-15 ? [v.a / m, v.f / m, v.l / m, (v.s || 0) / m] : [1, 0, 0, 0],
      };
      nodes.push(b);
    }
    for (let k = 0; k <= n; k += 1) P.faceMd[k] = 0;
    let tLeft = dt;
    let guard = 0;
    while (tLeft > 1e-12 && guard < 64) {
      guard += 1;
      let rate = 1 / dx;
      for (let i = 0; i < n; i += 1) {
        let r = rho[i];
        if (!(r > 1e-4)) { r = rho[i] = 1e-4; }
        const u = mom[i] / r;
        let p = gm * (E[i] - 0.5 * r * u * u);
        if (!(p > 200)) { p = 200; E[i] = p / gm + 0.5 * r * u * u; }
        const c = Math.sqrt((g * p) / r);
        wr[i] = r; wu[i] = u; wp[i] = p; wc[i] = c;
        const ir = 1 / r;
        wy0[i] = ra[i] * ir; wy1[i] = rf[i] * ir; wy2[i] = rl[i] * ir; wy3[i] = rs[i] * ir;
        const sv = (Math.abs(u) + c) / Leff[i];
        if (sv > rate) rate = sv;
      }
      for (const b of nodes) {
        if (!(b.At > 1e-10)) continue;           // щель закрыта — узел на шаг не влияет
        const cN = Math.sqrt(P.g * b.loc.R * b.loc.T);
        if (cN / dx > rate) rate = cN / dx;
      }
      const hC = CFL / rate;
      P.hNext = 0.92 * hC;
      const h = Math.min(tLeft, hC);
      tLeft -= h;
      // MUSCL-Hancock: наклоны и полушаг (ρ, u, p; состав — первым порядком, см. ниже).
      const hh = (0.5 * h) / dx;
      const dR = d[0], dU = d[1], dP = d[2];
      const LR = L[0], LU = L[1], LP = L[2], RR = Rr[0], RU = Rr[1], RP = Rr[2];
      for (let i = 0; i < n; i += 1) {
        const r = wr[i], u = wu[i], p = wp[i];
        let sr = 0, su = 0, spp = 0;
        if (!(i === 0 || i === n - 1 || isRestr[i] || isRestr[i + 1])) {
          sr = slope(r - wr[i - 1], wr[i + 1] - r);
          su = slope(u - wu[i - 1], wu[i + 1] - u);
          spp = slope(p - wp[i - 1], wp[i + 1] - p);
        }
        dR[i] = sr; dU[i] = su; dP[i] = spp;
        const lnA = (Af[i + 1] - Af[i]) / Ac[i];
        const r2 = r - hh * (u * sr + r * su + r * u * lnA);
        const u2 = u - hh * (u * su + spp / r);
        const p2 = p - hh * (g * p * su + u * spp + g * p * u * lnA);
        if (r2 - 0.5 * Math.abs(sr) > 0 && p2 - 0.5 * Math.abs(spp) > 0) {
          LR[i] = r2 - 0.5 * sr; RR[i] = r2 + 0.5 * sr;
          LU[i] = u2 - 0.5 * su; RU[i] = u2 + 0.5 * su;
          LP[i] = p2 - 0.5 * spp; RP[i] = p2 + 0.5 * spp;
        } else {
          LR[i] = RR[i] = r; LU[i] = RU[i] = u; LP[i] = RP[i] = p;
        }
      }
      // Внутренние грани: HLLC или щель сужения.
      for (let k = 1; k < n; k += 1) {
        if (isRestr[k]) {
          const At = restr[k];
          const sL = { p: wp[k - 1], T: wp[k - 1] / (wr[k - 1] * Rg), u: wu[k - 1] };
          const sR = { p: wp[k], T: wp[k] / (wr[k] * Rg), u: wu[k] };
          const A0 = Af[k];
          const m = (P.linkM[k] = linkFlow(P, P.linkM[k], At, A0, sL, sR, h, 0));
          const fm = m / A0;
          fM[k] = fm;
          const j = m >= 0 ? k - 1 : k;
          const T0 = wp[j] / (wr[j] * Rg) + (wu[j] * wu[j]) / (2 * cp);
          fPl[k] = (fm * fm) / wr[k - 1] + wp[k - 1];
          fPr[k] = (fm * fm) / wr[k] + wp[k];
          fE[k] = fm * cp * T0;
          for (let s = 0; s < 4; s += 1) fY[s][k] = fm * wy[s][j];
          continue;
        }
        const rL = Rr[0][k - 1], uL = Rr[1][k - 1], pL = Rr[2][k - 1];
        const rR = L[0][k], uR = L[1][k], pR = L[2][k];
        hllc(P, k, rL, uL, pL, rR, uR, pR, wc[k - 1], wc[k]);
        // Состав — против потока из ячейки (первый порядок): доли на грани в сумме ровно 1,
        // иначе раздельная реконструкция долей «рождала» из ниоткуда выхлоп (b = ρ − a − f − l).
        const m = fM[k];
        const j = m >= 0 ? k - 1 : k;
        fY0[k] = m * wy0[j]; fY1[k] = m * wy1[j]; fY2[k] = m * wy2[j]; fY3[k] = m * wy3[j];
      }
      // Концы.
      endFlux(P, 0, h, amb);
      endFlux(P, n, h, amb);
      // Обновление ячеек.
      for (let i = 0; i < n; i += 1) {
        const k = h / Vc[i];
        const A0 = Af[i], A1 = Af[i + 1];
        rho[i] += k * (fM[i] * A0 - fM[i + 1] * A1);
        mom[i] += k * (fPr[i] * A0 - fPl[i + 1] * A1 + 0.5 * (L[2][i] + Rr[2][i]) * (A1 - A0));
        E[i] += k * (fE[i] * A0 - fE[i + 1] * A1);
        let a_ = ra[i] + k * (fY0[i] * A0 - fY0[i + 1] * A1);
        let f_ = rf[i] + k * (fY1[i] * A0 - fY1[i + 1] * A1);
        let l_ = rl[i] + k * (fY2[i] * A0 - fY2[i + 1] * A1);
        const s_ = rs[i] + k * (fY3[i] * A0 - fY3[i + 1] * A1);
        ra[i] = a_ > 0 ? a_ : 0; rf[i] = f_ > 0 ? f_ : 0; rl[i] = l_ > 0 ? l_ : 0; rs[i] = s_ > 0 ? s_ : 0;
        if (!(rho[i] > 1e-4)) rho[i] = 1e-4;
        const sum = ra[i] + rf[i] + rl[i];
        if (sum > rho[i]) { const sc = rho[i] / sum; ra[i] *= sc; rf[i] *= sc; rl[i] *= sc; }
      }
      {
        const a0 = Af[0] * h, aN = Af[n] * h, Y0 = P.yAcc0, YN = P.yAccN;
        Y0[0] += fY0[0] * a0; Y0[1] += fY1[0] * a0; Y0[2] += fY2[0] * a0; Y0[3] += fY3[0] * a0;
        YN[0] += fY0[n] * aN; YN[1] += fY1[n] * aN; YN[2] += fY2[n] * aN; YN[3] += fY3[n] * aN;
      }
      for (let k = 0; k <= n; k += 1) {
        const md = fM[k] * Af[k] * h;
        P.faceAcc[k] += md;
        P.faceMd[k] += md;
      }
    }
    for (let k = 0; k <= n; k += 1) P.faceMd[k] /= dt;
    for (const b of nodes) b.acc.dtSum += dt;
    // Теплообмен и трение о стенки, испарение капель.
    P.heatAcc += dt;
    if (P.heatAcc >= 2e-4) { wallCoeffs(P); P.heatAcc = 0; }
    wallExchange(P, dt);
    evaporate(P, dt);
    return true;
  }

  function hllc(P, k, rL, uL, pL, rR, uR, pR, cL, cR) {
    const g1 = P.g - 1;
    const SL = Math.min(uL - cL, uR - cR);
    const SR = Math.max(uL + cL, uR + cR);
    let m, mo, en;
    if (SL >= 0) {
      m = rL * uL; mo = m * uL + pL; en = uL * (pL / g1 + 0.5 * m * uL + pL);
    } else if (SR <= 0) {
      m = rR * uR; mo = m * uR + pR; en = uR * (pR / g1 + 0.5 * m * uR + pR);
    } else {
      const qL = rL * (SL - uL), qR = rR * (SR - uR);
      const Ss = (pR - pL + qL * uL - qR * uR) / (qL - qR);
      if (Ss >= 0) {
        const EL = pL / g1 + 0.5 * rL * uL * uL, k1 = qL / (SL - Ss), F0 = rL * uL;
        m = F0 + SL * (k1 - rL);
        mo = F0 * uL + pL + SL * (k1 * Ss - F0);
        en = uL * (EL + pL) + SL * (k1 * (EL / rL + (Ss - uL) * (Ss + pL / qL)) - EL);
      } else {
        const ER = pR / g1 + 0.5 * rR * uR * uR, k1 = qR / (SR - Ss), F0 = rR * uR;
        m = F0 + SR * (k1 - rR);
        mo = F0 * uR + pR + SR * (k1 * Ss - F0);
        en = uR * (ER + pR) + SR * (k1 * (ER / rR + (Ss - uR) * (Ss + pR / qR)) - ER);
      }
    }
    P.fM[k] = m; P.fPl[k] = mo; P.fPr[k] = mo; P.fE[k] = en;
  }

  /** Поток через концевую грань k (0 или n). */
  function endFlux(P, k, h, amb) {
    const left = k === 0;
    const b = left ? P.left : P.right;
    const i = left ? 0 : P.n - 1;
    const sgn = left ? -1 : 1;                 // наружная нормаль по оси
    const r1 = P.wr[i], u1 = P.wu[i], p1 = P.wp[i], T1 = p1 / (r1 * P.R);
    const A0 = P.Af[k];
    const y = [P.wy[0][i], P.wy[1][i], P.wy[2][i], P.wy[3][i]];
    if (b.type === "open") {
      // Скорость наружу (+) / внутрь (−) в системе конца.
      const uo = u1 * sgn;
      // Излучение среза: Z = ρc·jωτ/(1 + jωτ), τ = a/(2c) — Re Z = ρc·(ka/2)²/(1 + (ka/2)²),
      // т.е. ρc·(ka)²/4 при ka ≪ 1 и → ρc выше. Срез отдаёт звук наружу и теряет энергию волны.
      // Без этого срез отражал волну без потерь, и на стоящем горячем моторе стоячая волна впуска
      // (≈1 кГц) раскачивалась от перепада температур до десятков кПа — «вой» при открытом газе.
      // Внизу (100–300 Гц) потери — доли процента: настройка трубы не меняется.
      const rad = b.rad || (b.rad = { x: 0, y: 0 });
      const c1 = Math.sqrt((P.g * p1) / r1);
      const tau = Math.sqrt(A0 / Math.PI) / (2 * c1);
      const al = tau / (tau + h);
      const yHp = al * (rad.y + uo - rad.x);
      rad.x = uo; rad.y = yHp;
      // radK задаёт двигатель: потери включены только на стоящем моторе, чтобы звук и
      // настройка труб на ходу остались прежними.
      const pRad = 2 * r1 * c1 * yHp * (P.radK || 0); // ×2: на грани (Риман) остаётся половина скачка
      let rg, ug, pg;
      if (uo >= 0) { rg = r1; ug = uo; pg = amb.p + pRad; }
      else {
        const Tg = Math.max(100, amb.T - (uo * uo) / (2 * P.cp));
        pg = amb.p * Math.pow(Tg / amb.T, P.g / (P.g - 1)) + pRad;
        rg = pg / (P.R * Tg); ug = uo;
      }
      // Риман в системе «внутри → наружу»: L = ячейка (скорость uo), R = призрак.
      const cL = Math.sqrt((P.g * p1) / r1), cR = Math.sqrt((P.g * pg) / rg);
      hllc(P, k, r1, uo, p1, rg, ug, pg, cL, cR);
      const m = P.fM[k];                       // + наружу
      P.fM[k] = m * sgn;
      P.fE[k] = P.fE[k] * sgn;
      // импульс чётный — не меняется
      // «Облако» у среза: выброшенный обратным потоком газ (с бензином — стоячая волна смеси
      // у раструба) висит перед срезом и на следующем такте впуска засасывается обратно.
      const cl = b.cloud || (b.cloud = { m: 0, f: 0 });
      const dmA = Math.abs(m) * A0 * h;
      const decay = Math.exp(-h / 0.04);
      cl.m *= decay; cl.f *= decay;
      if (m >= 0) {
        for (let s = 0; s < 4; s += 1) P.fY[s][k] = m * sgn * y[s];
        if (b.recapture) { cl.m += dmA; cl.f += dmA * (y[1] + y[2]); }
      } else {
        let yf = 0;
        if (b.recapture && cl.m > 1e-12 && dmA > 0) {
          const take = Math.min(cl.m, dmA);
          const df = (cl.f * take) / cl.m;
          cl.m -= take; cl.f -= df;
          yf = (df * b.recapture) / dmA;
        }
        P.fY[0][k] = m * sgn * (1 - yf); P.fY[1][k] = m * sgn * yf; P.fY[2][k] = 0; P.fY[3][k] = 0;
      }
      return;
    }
    // Узел через щель.
    const loc = b.loc;
    const At = b.At;
    if (!loc || !(At > 1e-10)) {
      b.m = 0;
      P.fM[k] = 0; P.fPl[k] = p1; P.fPr[k] = p1; P.fE[k] = 0;
      for (let s = 0; s < 4; s += 1) P.fY[s][k] = 0;
      return;
    }
    // m > 0 — из узла в трубу. Связь ориентирована «узел → ячейка».
    const sNode = { p: loc.p, T: loc.T, u: 0 };
    const sCell = { p: p1, T: T1, u: -u1 * sgn };          // скорость от щели внутрь трубы → к узлу «−»
    const kN = (P.g * loc.R * loc.T * h) / loc.V;
    const m = (b.m = linkFlow(P, b.m || 0, At, A0, sNode, sCell, h, 1));
    const fm = (m / A0) * -sgn;                    // поток по оси
    P.fM[k] = fm;
    const pf = (fm * fm) / r1 + p1;
    if (m > 0) {
      P.fE[k] = fm * P.cp * loc.T;
      for (let s = 0; s < 4; s += 1) P.fY[s][k] = fm * loc.y[s];
      b.acc.mOut += m * h;
    } else {
      const ub = -m / (r1 * A0);
      P.fE[k] = fm * (P.cp * T1 + 0.5 * ub * ub);
      for (let s = 0; s < 4; s += 1) P.fY[s][k] = fm * y[s];
      const ac = b.acc, dm = -m * h;
      ac.mIn += dm;
      ac.a += dm * y[0]; ac.f += dm * y[1]; ac.l += dm * y[2]; ac.s += dm * y[3];
      ac.b += dm * Math.max(0, 1 - y[0] - y[1] - y[2]);
      ac.H += dm * (0.5 * ub * ub);           // кинетическая часть; энтальпию по T добавит двигатель
      ac.TmSum = (ac.TmSum || 0) + dm * T1;
    }
    P.fPl[k] = pf; P.fPr[k] = pf;
    // Давление локальной копии узла (адиабатно) — для следующих подшагов этого шага трубы.
    loc.p = Math.max(100, loc.p - kN * m);
  }

  function wallCoeffs(P) {
    const n = P.n, gm = P.g - 1;
    for (let i = 0; i < n; i += 1) {
      const r = P.rho[i], u = P.mom[i] / r;
      const p = gm * (P.E[i] - 0.5 * r * u * u);
      const T = Math.max(150, p / (r * P.R));
      const D = P.Dc[i];
      const perV = (Math.PI * D * P.dx) / P.Vc[i];
      const mu = (1.458e-6 * T * Math.sqrt(T)) / (T + 110.4);
      const Re = (r * Math.abs(u) * D) / mu;
      const kGas = (mu * P.cp) / 0.7;
      const Nu = Math.max(4.36, 0.023 * Math.pow(Math.max(1, Re), 0.8) * 0.866);
      P.wHA[i] = ((HEAT_BOOST * Nu * kGas) / D) * perV * (P.heatMul ? P.heatMul[i] : 1);
      P.wKq[i] = 0.5 * FRICTION_CF * perV;
      const delta = Math.sqrt((2 * mu) / (r * ACOUSTIC_OMEGA));
      P.wKl[i] = 1.6 * (mu / delta) * perV * (P.dampMul ? P.dampMul[i] : 1) * (1 + STILL_DAMP * (P.radK || 0));
    }
  }

  function wallExchange(P, dt) {
    const n = P.n, gm = P.g - 1;
    const H = P.heatOut;
    for (let i = 0; i < n; i += 1) {
      const r = P.rho[i], u = P.mom[i] / r;
      const p = gm * (P.E[i] - 0.5 * r * u * u);
      const T = p / (r * P.R);
      let dq = P.wHA[i] * (T - P.wallT[i]) * dt;
      const cap = (0.3 * p) / gm;
      if (dq > cap) dq = cap; else if (dq < -cap) dq = -cap;
      P.E[i] -= dq;
      const tag = P.wallTag[i];
      if (tag) H[tag] = (H[tag] || 0) + dq * P.Vc[i];
      let dMom = (P.wKq[i] * r * u * Math.abs(u) + P.wKl[i] * u) * dt;
      if (Math.abs(dMom) > Math.abs(P.mom[i])) dMom = P.mom[i];
      P.mom[i] -= dMom;
    }
  }

  /** Испарение капель в потоке: теплота испарения берётся из газа. */
  function evaporate(P, dt) {
    for (let i = 0; i < P.n; i += 1) {
      const l = P.rl[i];
      if (!(l > 1e-9)) continue;
      const r = P.rho[i], u = P.mom[i] / r;
      const p = (P.g - 1) * (P.E[i] - 0.5 * r * u * u);
      const T = Math.max(200, p / (r * P.R));
      const tau = 0.004 * Math.exp(2600 * (1 / T - 1 / 350));
      const dl = l * Math.min(1, dt / tau);
      P.rl[i] -= dl;
      P.rf[i] += dl;
      P.E[i] -= dl * LV;
    }
  }

  /** Добавить массу в ячейку i (кг): компонент s (0 — воздух, 1 — пары, 2 — капли), при T. */
  function addMass(P, i, s, dm, T) {
    const k = clampInt(i, 0, P.n - 1);
    const V = P.Vc[k];
    P.rho[k] += dm / V;
    [P.ra, P.rf, P.rl][s][k] += dm / V;
    // Масса вносится неподвижной (импульс тот же — скорость падает); энергия — как газа при T
    // (у капель теплоту испарения заберёт evaporate или цилиндр).
    P.E[k] += (dm * (P.cp - P.R) * T) / V;
  }

  /** Суммарная масса и состав ячеек [i0, i1) — «объём» для остальной модели (рисунок, частицы). */
  function view(P, i0, i1, v) {
    let V = 0, m = 0, a = 0, f = 0, l = 0, s = 0, pV = 0;
    for (let i = i0; i < i1; i += 1) {
      const vc = P.Vc[i];
      V += vc;
      m += P.rho[i] * vc; a += P.ra[i] * vc; f += P.rf[i] * vc; l += P.rl[i] * vc; s += P.rs[i] * vc;
      pV += cellP(P, i) * vc;
    }
    v.V = V; v.a = a; v.f = f; v.l = l; v.s = s; v.b = Math.max(0, m - a - f - l);
    v.p = pV / Math.max(1e-12, V);
    v.R = P.R;
    v.T = v.p * V / Math.max(1e-15, (m - l) * P.R);
    return v;
  }

  root.FourStrokePipe = { create, step, cell, cellP, view, addMass, resample, fill };
})(typeof window !== "undefined" ? window : globalThis);
