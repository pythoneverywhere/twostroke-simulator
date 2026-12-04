import { PhysicsRng } from "../engine-core/physics-rng.ts";

/**
 * Четырёхтактный двигатель на основе Yamaha YZ250F (DOHC, 4 титановых клапана, карбюратор Keihin FCR-MX37).
 *
 * Цилиндр — 0D-объём; впуск и выпуск — квазиодномерная газодинамика (fs-pipe.js, как резонатор 2Т):
 *   срез раструба ─→ карбюратор (золотник Ø37 — сужение в трубе; распылитель, канал ХХ, подсос,
 *   ускорительный насос) → резиновый патрубок → впускной канал ─[2 впускных клапана Ø31]→ цилиндр
 *   ─[2 выпускных клапана Ø25]→ выпускной канал → коллектор по профилю → глушитель → срез.
 * В трубах бегут настоящие волны давления: настройка впуска и выпуска даёт наполнение выше 100%
 * на своих оборотах и провалы между ними; обратный выброс смеси из раструба, догорание в трубе.
 * Цилиндр хранит массы воздуха (a), паров топлива (f), продуктов сгорания (b) и капель (l) и
 * внутреннюю энергию; T — из U (cv = A + B·T для каждого компонента, у продуктов — плюс
 * диссоциация выше 1800 К; у капель u = u_пара − теплота испарения).
 *
 * ГРМ: коленвал → цепь → две звёздочки распредвалов (2:1). Профиль кулачка — полином с
 * участками выбора зазора (рампами). Каждая пара клапанов — масса на пружине: кулачок давит на
 * стакан только через тепловой зазор, клапан садится в седло (жёсткость, отскок), на него давит газ.
 * На высоких оборотах инерция клапана превышает силу пружины — клапан отрывается от кулачка
 * («зависание»), отскакивает от седла и может встретиться с поршнем.
 * Декомпрессор (грузик) на выпускном распредвалу приоткрывает один выпускной клапан на прокрутке.
 *
 * Сгорание — Вибе с длительностью из ламинарной скорости пламени (Метгалчи — Кек) и турбулентности
 * (∝ средней скорости поршня), межцикловый разброс, пропуски; детонация — интеграл Ливенгуда — Ву
 * (Дуо — Эйзат); теплоотдача — Вошни; калильное зажигание от горячего выпускного клапана/поршня.
 *
 * Смазка: трохоидный насос (4/5 зуба) от коленвала, редукционный клапан, вязкость масла по
 * Фогелю, сеть маслоканалов (fs-oil.js), аэрация при низком уровне. Нижняя головка шатуна —
 * роликовый подшипник (ресурс по ISO 281 с κ, нагрев без масла, разрушение сепаратора); шейки
 * распредвалов — подшипники скольжения (без масла — задир).
 *
 * Модуль не зависит от DOM: его можно гонять в Node (стенд).
 */
import * as CM from "../engine-core/carb-model.ts";

(function (root) {
  "use strict";

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ───────────── Рабочее тело ───────────── */
  const LV = 350e3;      // теплота испарения бензина, Дж/кг
  const LHV = 43.5e6;    // низшая теплота сгорания
  const AFR_ST = 14.6;
  const R_A = 287, R_F = 75, R_B = 290;
  const A_A = 650, B_A = 0.14;
  const A_F = 1150, B_F = 1.6;
  const A_B = 700, B_B = 0.2;
  const GAMMA = 1.35;
  const SIGMA = 5.67e-8;
  const P_SEA = 101325;

  // Диссоциация CO₂ и H₂O выше ≈1800 К (как у 2Т, gas-model.js): эффективная добавка к внутренней
  // энергии продуктов k·(T − T_д)². Пик температуры ниже на ≈150–200 К; на расширении газ
  // рекомбинирует и тепло возвращается (но позже — уже на худшем плече).
  const DISSOC_T0 = 1800, DISSOC_K = 0.15;
  function dissU(T) { return T > DISSOC_T0 ? DISSOC_K * (T - DISSOC_T0) * (T - DISSOC_T0) : 0; }
  function uB(T) { return A_B * T + 0.5 * B_B * T * T + dissU(T); }
  function hA(T) { return A_A * T + 0.5 * B_A * T * T + R_A * T; }
  function hF(T) { return A_F * T + 0.5 * B_F * T * T + R_F * T; }
  function hB(T) { return uB(T) + R_B * T; }
  function uF(T) { return A_F * T + 0.5 * B_F * T * T; }
  function hL(T) { return uF(T) - LV; }

  function makeVol(name, V) {
    // s — метка сажи/продуктов неполного сгорания (кг, в массу не входит): едет с газом, красит дым
    return { name, V, a: 0, f: 0, b: 0, l: 0, s: 0, U: 0, T: 293, p: P_SEA, R: R_A, inf: false };
  }

  function volMass(v) { return v.a + v.f + v.b + v.l; }

  function updateVol(v) {
    const A = v.a * A_A + (v.f + v.l) * A_F + v.b * A_B;
    const B = 0.5 * (v.a * B_A + (v.f + v.l) * B_F + v.b * B_B);
    if (A <= 1e-14) return;
    const Ue = v.U + v.l * LV;
    let T = (-A + Math.sqrt(A * A + 4 * B * Math.max(0, Ue))) / (2 * B);
    if (T > DISSOC_T0 && v.b > 0) {
      // U = A·T + B·T² + b·k·(T − T_д)² — тоже квадратное уравнение.
      const bk = v.b * DISSOC_K;
      const B2 = B + bk, A2 = A - 2 * DISSOC_T0 * bk, C2 = bk * DISSOC_T0 * DISSOC_T0 - Math.max(0, Ue);
      T = (-A2 + Math.sqrt(Math.max(0, A2 * A2 - 4 * B2 * C2))) / (2 * B2);
      if (T < DISSOC_T0) T = DISSOC_T0;
    }
    const Uof = (t) => A * t + B * t * t + v.b * dissU(t) - v.l * LV;
    if (!(T > 150)) {
      T = 150;
      v.U = Uof(T);
    } else if (T > 4200) {
      T = 4200;
      v.U = Uof(T);
    }
    v.T = T;
    const mg = v.a + v.f + v.b;
    const mR = v.a * R_A + v.f * R_F + v.b * R_B;
    v.R = mg > 1e-15 ? mR / mg : R_A;
    v.p = (mR * T) / v.V;
  }

  /** Заполнить объём газом заданного состава при p, T. */
  function setVol(v, p, T, ya = 1, yf = 0, yb = 0) {
    const R = ya * R_A + yf * R_F + yb * R_B;
    const m = (p * v.V) / (R * T);
    v.a = m * ya; v.f = m * yf; v.b = m * yb; v.l = 0; v.s = 0;
    v.U = v.a * (A_A * T + 0.5 * B_A * T * T) + v.f * uF(T) + v.b * uB(T);
    updateVol(v);
  }

  /** Перенос массы dm (≥0) из src в dst с энтальпией src. */
  function transfer(src, dst, dm) {
    if (!(dm > 0)) return;
    const m = volMass(src);
    if (m <= 1e-15) return;
    if (dm > 0.8 * m && !src.inf) dm = 0.8 * m;
    const k = dm / m;
    const da = src.a * k, df = src.f * k, db = src.b * k, dl = src.l * k;
    const T = src.T;
    const H = da * hA(T) + df * hF(T) + db * hB(T) + dl * hL(T);
    if (!src.inf) {
      src.a -= da; src.f -= df; src.b -= db; src.l -= dl; src.U -= H;
    }
    const ds = src.s > 0 ? src.s * Math.min(1, k) : 0;
    if (!src.inf) src.s -= ds;
    if (!dst.inf) {
      dst.a += da; dst.f += df; dst.b += db; dst.l += dl; dst.U += H;
      dst.s += ds;
    }
  }

  /* Истечение через сужение (сжимаемый газ, запирание). */
  const PR_CRIT = Math.pow(2 / (GAMMA + 1), GAMMA / (GAMMA - 1));
  const PSI_CHOKED = Math.sqrt(GAMMA * Math.pow(2 / (GAMMA + 1), (GAMMA + 1) / (GAMMA - 1)));
  function psiRaw(r) {
    if (r <= PR_CRIT) return PSI_CHOKED;
    return Math.sqrt(((2 * GAMMA) / (GAMMA - 1)) * (Math.pow(r, 2 / GAMMA) - Math.pow(r, (GAMMA + 1) / GAMMA)));
  }
  const PSI_N = 1024;
  const PSI_TAB = new Float64Array(PSI_N + 1);
  for (let i = 0; i <= PSI_N; i += 1) PSI_TAB[i] = psiRaw(i / PSI_N);
  const PSI_LIN = PSI_TAB[Math.round(0.995 * PSI_N)];
  function psi(r) {
    if (r >= 0.995) return (PSI_LIN * (1 - r)) / 0.005;
    const x = r * PSI_N;
    const i = x | 0;
    return PSI_TAB[i] + (PSI_TAB[i + 1] - PSI_TAB[i]) * (x - i);
  }

  /** Расход через отверстие (знак: + из a в b). Ограничен половиной выравнивающей массы. */
  function orificeFlow(cdA, a, b, dt) {
    if (!(cdA > 0)) return 0;
    let up = a, dn = b, s = 1;
    if (b.p > a.p) { up = b; dn = a; s = -1; }
    const md = (cdA * up.p * psi(dn.p / up.p)) / Math.sqrt(up.R * up.T);
    return s * capFlow(md, up, dn, dt);
  }

  function eqMass(up, dn) {
    const inv = (up.inf ? 0 : 1 / up.V) + (dn.inf ? 0 : 1 / dn.V);
    return Math.abs(up.p - dn.p) / (GAMMA * up.R * up.T * Math.max(1e-9, inv));
  }

  function capFlow(md, up, dn, dt) {
    const cap = (0.45 * eqMass(up, dn)) / dt;
    return md > cap ? cap : md;
  }

  /* ───────────── Геометрия YZ250F ───────────── */
  const SPEC = {
    bore: 0.077,
    stroke: 0.0536,
    rod: 0.1035,
    cr: 13.8,
    recipMass: 0.21,      // поршень, палец, кольца + 1/3 шатуна, кг
    crankInertia: 0.0047, // щёки, ротор генератора, шестерни первичной передачи и корзина сцепления (≈0.012 кг·м² / 3.35²)
    throttleD: 0.044,
    throttleShaft: 0.008,
    throttleClosedDeg: 7,
    tilt: 0,              // цилиндр стоит вертикально (головка развёрнута: впуск спереди, выпуск сзади)
    carbBore: 0.037,      // Keihin FCR-MX37: плоский золотник, Ø37 мм
  };
  SPEC.r = SPEC.stroke / 2;
  SPEC.Ap = (Math.PI / 4) * SPEC.bore * SPEC.bore;
  SPEC.Vd = SPEC.Ap * SPEC.stroke;
  SPEC.Vc = SPEC.Vd / (SPEC.cr - 1);

  function pistonX(th) {
    const r = SPEC.r, L = SPEC.rod;
    const s = Math.sin(th);
    return r * (1 - Math.cos(th)) + L - Math.sqrt(L * L - r * r * s * s);
  }
  function pistonDxDth(th) {
    const r = SPEC.r, L = SPEC.rod;
    const s = Math.sin(th), c = Math.cos(th);
    return r * s * (1 + (r * c) / Math.sqrt(L * L - r * r * s * s));
  }
  function pistonD2xDth2(th) {
    const r = SPEC.r, L = SPEC.rod, lam = r / L;
    return r * (Math.cos(th) + lam * Math.cos(2 * th));
  }
  function cylVolume(th) { return SPEC.Vc + SPEC.Ap * pistonX(th); }

  /* ───────────── Сборка двигателя: геометрия КШМ, поршень, прокладка ───────────── */
  // Заводская сборка. Вытеснение поршня над плоскостью блока («squish», вытеснитель) — 0.9 мм при
  // штатной металлической прокладке 0.6 мм. Камера в головке остаётся та же при любой сборке.
  const GEO0 = { bore: SPEC.bore, stroke: SPEC.stroke, rod: SPEC.rod, gasket: 0.6e-3, deckClr: 0.9e-3, recipMass: SPEC.recipMass };
  GEO0.Ap = SPEC.Ap; GEO0.Vd = SPEC.Vd; GEO0.Vc = SPEC.Vc;
  GEO0.Vhead = SPEC.Vc - SPEC.Ap * GEO0.deckClr;   // объём камеры и над вытеснителем (с учётом купола)
  /** Поршни: объём купола (+ — купол выше, сжатие больше) и уменьшение зазора до клапанов. */
  const PISTONS = {
    std: { dV: 0, dValve: 0, mass: 0, label: "Штатный (купол как у завода)" },
    high: { dV: 1.4e-6, dValve: -0.35e-3, mass: 0.004, label: "Высокий купол (+1 ед. сжатия)" },
    low: { dV: -2.2e-6, dValve: 0.4e-3, mass: -0.003, label: "Плоский (−1.3 ед. сжатия)" },
    // Под гоночные распредвалы: выборки под тарелки глубже на ≈1.2 мм — клапанам есть куда уйти
    // в перекрытии, но камера больше (сжатие ниже) и днище в выборках тоньше.
    pockets: { dV: -0.9e-6, dValve: 1.2e-3, mass: -0.001, label: "Глубокие выборки под клапаны (−0.6 ед. сжатия)" },
  };
  /**
   * Распредвалы задаются как в каталогах: подъём кулачка (мм, с рампой, без зазора) и длительность
   * по подъёму 1 мм (° коленвала). «Эндуро» — меньше подъём и длительность: перекрытие меньше,
   * наполнение на низах лучше, верха пропадают. «Гоночные» (как Stage 2) — больше подъём и
   * длительность: подхват выше 9 тыс., на низах вяло, ускорения клапанов выше.
   */
  const CAM_PROFILES = {
    std: { label: "Заводские", in: { lift: 9.40, dur: 231 }, ex: { lift: 8.40, dur: 208 } },
    soft: { label: "Эндуро (момент на низах)", in: { lift: 8.65, dur: 211 }, ex: { lift: 7.30, dur: 194 } },
    race: { label: "Гоночные (подхват на верхах)", in: { lift: 10.00, dur: 247 }, ex: { lift: 9.00, dur: 224 } },
  };
  /**
   * Пружины клапанов: множители преднатяга и жёсткости; travel — допустимый ход клапана, м
   * (от закрытого до посадки витков друг на друга минус запас 0.5 мм).
   */
  const SPRING_TYPES = {
    std: { label: "Штатные", F: 1, k: 1, travel: 10.2e-3 },
    heavy: { label: "Усиленные (гоночные)", F: 1.28, k: 1.18, travel: 11.5e-3 },
    weak: { label: "Просевшие (старые)", F: 0.82, k: 0.9, travel: 10.2e-3 },
  };
  /** Клапаны: штатные диаметры тарелки (мм), горловина седла — доля диаметра, пределы. */
  const VALVE_STD = { in: 31, ex: 25 };
  const VALVE_LIMITS = { inMin: 28, inMax: 34, exMin: 22, exMax: 28 };
  const THROAT_K = { in: 0.887, ex: 0.9 };
  /** Впуск: удлинитель раструба (мм) и наименьший диаметр впускного канала (мм). */
  const INTAKE_LIMITS = { stackMin: 0, stackMax: 160, portMin: 30, portMax: 38, portStd: 34 };

  /*
   * Ограничения профиля кулачка для плоского толкателя (стакана):
   *  · точка контакта смещается от оси стакана на dh/dφ (φ — угол распредвала) — она должна
   *    оставаться на донце стакана Ø26.5 (иначе кромка кулачка врезается в край стакана);
   *  · радиус кривизны профиля ρ = R_б + h + d²h/dφ² нигде не меньше ≈1 мм — иначе кулачок
   *    не прошлифовать (подрез), а острая вершина выкрашивается от контактных напряжений;
   *  · ход клапана меньше хода пружины до посадки витков.
   * Отсюда главное правило плоского толкателя: подъём ограничен длительностью — хотите выше
   * подъём, увеличивайте и длительность.
   */
  const CAM_RB = 15.5e-3;
  const BUCKET_R = 13.25e-3;
  const CAM_RHO_MIN = 1.0e-3;
  const CAM_HR = { in: 0.25e-3, ex: 0.30e-3 };
  /** Длительность по 1 мм ↔ полуширина основного подъёма W (рад коленвала). */
  function camShape(kind, liftMm, durDeg) {
    const hr = CAM_HR[kind];
    const hm = Math.max(1.5e-3, liftMm * 1e-3 - hr);
    const t = (1e-3 - hr) / hm;
    let a = 0, b = 1;
    for (let i = 0; i < 50; i += 1) { const m = 0.5 * (a + b); if (camF(m) > t) a = m; else b = m; }
    const x1 = 0.5 * (a + b);
    return { hm, hr, W: (0.5 * durDeg * DEG) / x1 };
  }
  /** Проверка, можно ли изготовить кулачок и поставить его с этими пружинами. Возвращает why ("" — можно). */
  function camCheck(kind, liftMm, durDeg, springKey, lashMm) {
    const c = camShape(kind, liftMm, durDeg);
    const W = c.W;
    const N = 240, e = 1e-4;
    let vmax = 0, rho = 1;
    for (let i = 0; i < N; i += 1) {
      const x = i / N;
      const v = -(camF(x + e) - camF(x - e)) / (2 * e);
      const a2 = (camF(x + e) - 2 * camF(x) + camF(x - e)) / (e * e);
      if (v > vmax) vmax = v;
      // по углу распредвала φ = θ/2: d/dφ = 2·d/dθ
      const r = CAM_RB + c.hr + c.hm * camF(x) + (4 * c.hm * a2) / (W * W);
      if (r < rho) rho = r;
    }
    const offset = (2 * c.hm * vmax) / W;
    const spr = SPRING_TYPES[springKey] || SPRING_TYPES.std;
    const valveLift = liftMm * 1e-3 - (lashMm || 0) * 1e-3;
    const name = kind === "in" ? "Впускной" : "Выпускной";
    let why = "";
    if (offset > BUCKET_R) why = `${name} кулачок сходит с донца стакана Ø${(BUCKET_R * 2000).toFixed(1)}: точка контакта уходит на ${(offset * 1000).toFixed(1)} мм от оси — при таком подъёме нужна большая длительность`;
    else if (rho < CAM_RHO_MIN) why = `${name} кулачок не прошлифовать: радиус вершины ${(rho * 1000).toFixed(1)} мм (нужно ≥ ${(CAM_RHO_MIN * 1000).toFixed(0)}) — подъём слишком велик для такой короткой длительности`;
    else if (valveLift > spr.travel) why = `${name} клапан на ${(valveLift * 1000).toFixed(2)} мм посадит витки пружины («${spr.label.toLowerCase()}» допускают ${(spr.travel * 1000).toFixed(1)} мм) — нужны гоночные пружины или меньше подъём`;
    return { why, ok: !why, offset, rho, W, hm: c.hm, travel: spr.travel, valveLift };
  }
  /** Наибольший подъём при данной длительности, мм (для подсказки и ограничения ползунка). */
  function camMaxLift(kind, durDeg, springKey, lashMm) {
    let a = 5, b = 13;
    if (!camCheck(kind, a, durDeg, springKey, lashMm).ok) return a;
    for (let i = 0; i < 30; i += 1) { const m = 0.5 * (a + b); if (camCheck(kind, m, durDeg, springKey, lashMm).ok) a = m; else b = m; }
    return a;
  }
  /**
   * Помещаются ли четыре клапана в цилиндр: сёдла (тарелка + 0.8 мм) не ближе 0.4 мм к стенке
   * цилиндра, перемычки между сёдлами — не тоньше 1.6 мм. Пара впускных — с одной стороны, пара
   * выпускных — с другой (в плане). Возвращает запас, мм (<0 — не помещаются).
   */
  function valveFit(boreMm, din, dex) {
    const R = boreMm / 2 - 0.4, bridge = 1.6;
    const ri = din / 2 + 0.8, re = dex / 2 + 0.8;
    const yi = ri + bridge / 2, ye = re + bridge / 2;
    if (R - ri < yi) return { margin: -(yi - (R - ri)), why: `два впускных клапана Ø${din} не помещаются рядом в цилиндре Ø${boreMm}` };
    if (R - re < ye) return { margin: -(ye - (R - re)), why: `два выпускных клапана Ø${dex} не помещаются рядом в цилиндре Ø${boreMm}` };
    const xi = Math.sqrt((R - ri) ** 2 - yi * yi), xe = Math.sqrt((R - re) ** 2 - ye * ye);
    const margin = Math.hypot(xi + xe, yi - ye) - (ri + re + bridge);
    return { margin, why: margin < 0 ? `сёдла впускных Ø${din} и выпускных Ø${dex} клапанов налезают друг на друга в цилиндре Ø${boreMm} (не хватает ${(-margin).toFixed(1)} мм перемычки)` : "" };
  }
  /** Пружина автоматического натяжителя цепи: усилие на башмаке, Н. */
  const TENSIONER_SPRINGS = { std: 160, weak: 70, strong: 240 };
  const GEO_LIMITS = { boreMin: 76, boreMax: 80, strokeMin: 50, strokeMax: 58, rodMin: 99, rodMax: 107, gasketMin: 0.3, gasketMax: 1.6, millMax: 1.0 };

  /** Посчитать сборку без применения: объём, сжатие, вытеснитель. Размеры — мм. */
  function engineBuild(g) {
    const L = GEO_LIMITS;
    const bore = clamp(Number(g.bore) || 77, L.boreMin, L.boreMax) * 1e-3;
    const stroke = clamp(Number(g.stroke) || 53.6, L.strokeMin, L.strokeMax) * 1e-3;
    const rod = clamp(Number(g.rod) || 103.5, L.rodMin, L.rodMax) * 1e-3;
    const gasket = clamp(Number(g.gasket) || 0.6, L.gasketMin, L.gasketMax) * 1e-3;
    const mill = clamp(Number(g.mill) || 0, 0, L.millMax) * 1e-3;
    const pis = PISTONS[g.piston] || PISTONS.std;
    const Ap = (Math.PI / 4) * bore * bore;
    const Vd = Ap * stroke;
    // Под другой ход или шатун ставят поршень с другой компрессионной высотой (так собирают
    // «строкеры» и длинные шатуны): поршень в ВМТ стоит там же. Вытеснитель меняют только
    // прокладка (толще — головка выше) и фрезеровка привалочной плоскости головки.
    const deckClr = GEO0.deckClr + (gasket - GEO0.gasket) - mill;
    const Vc = GEO0.Vhead + Ap * deckClr - pis.dV;
    // Компрессионная высота подобранного поршня (от оси пальца до днища): кольца и палец должны
    // уместиться — не меньше ≈14 мм; слишком высокий поршень тяжёл и трётся юбкой — не больше 24.
    const compH = 18 - ((stroke / 2 + rod) - (GEO0.stroke / 2 + GEO0.rod)) * 1000;
    const VL = VALVE_LIMITS;
    const din = clamp(Number(g.valveIn) || VALVE_STD.in, VL.inMin, VL.inMax);
    const dex = clamp(Number(g.valveEx) || VALVE_STD.ex, VL.exMin, VL.exMax);
    const fit = valveFit(bore * 1000, din, dex);
    const cams = camSpecs(g);
    const ci = camCheck("in", cams.in.lift, cams.in.dur, g.springs, g.lashIn);
    const ce = camCheck("ex", cams.ex.lift, cams.ex.dur, g.springs, g.lashEx);
    let why = "";
    if (compH < 14) why = `ход и шатун слишком длинные: поршень под них должен быть ниже ${compH.toFixed(1)} мм от пальца до днища — кольца и палец не помещаются (нужно ≥14 мм)`;
    else if (compH > 24) why = `ход и шатун слишком короткие: поршень выходит ${compH.toFixed(1)} мм от пальца до днища (≤24 мм)`;
    else if (deckClr < 0.05e-3) why = "поршень в ВМТ упирается в головку: прокладка тоньше, чем позволяет фрезеровка";
    else if (fit.why) why = fit.why;
    else if (ci.why) why = ci.why;
    else if (ce.why) why = ce.why;
    return { bore, stroke, rod, gasket, mill, pis, Ap, Vd, Vc, cr: (Vd + Vc) / Math.max(1e-7, Vc), deckClr, compH, din, dex, fit, cams, camIn: ci, camEx: ce, ok: !why, why };
  }
  /** Подъём и длительность кулачков из настроек (набор или свои). */
  function camSpecs(s) {
    const p = CAM_PROFILES[s.cams];
    if (p) return { in: p.in, ex: p.ex };
    const d = CAM_PROFILES.std;
    const num = (v, def) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : def);
    return {
      in: { lift: num(s.camInLift, d.in.lift), dur: num(s.camInDur, d.in.dur) },
      ex: { lift: num(s.camExLift, d.ex.lift), dur: num(s.camExDur, d.ex.dur) },
    };
  }

  /** Применить сборку из настроек: геометрия КШМ, распредвалы, пружины. */
  function applyBuild(st) {
    const s = st.settings;
    const b = engineBuild(s);
    SPEC.bore = b.bore; SPEC.stroke = b.stroke; SPEC.rod = b.rod;
    SPEC.r = b.stroke / 2; SPEC.Ap = b.Ap; SPEC.Vd = b.Vd;
    SPEC.Vc = Math.max(3e-6, b.Vc);
    SPEC.cr = (SPEC.Vd + SPEC.Vc) / SPEC.Vc;
    SPEC.deckClr = b.deckClr;
    SPEC.deckDelta = b.deckClr - GEO0.deckClr;     // для рисунка: поршень в ВМТ ниже головки на эту величину
    // Поршень: масса ∝ площади (днище и юбка), шатун — тот же.
    SPEC.recipMass = GEO0.recipMass * (0.3 + 0.7 * (b.bore / GEO0.bore) ** 2) + b.pis.mass;
    const spr = SPRING_TYPES[s.springs] || SPRING_TYPES.std;
    for (const vt of [st.vin, st.vex]) {
      const c = b.cams[vt.kind];
      const sh = camShape(vt.kind, c.lift, c.dur);
      vt.hm = sh.hm;
      vt.hr = sh.hr;
      vt.Wm = sh.W;
      vt.lift = c.lift;
      vt.dur = c.dur;
      const base = makeValveTrain(vt.kind);
      vt.F00 = base.F00 * spr.F;
      vt.k0 = base.k0 * spr.k;
      // Клапан: диаметр тарелки, горловина седла; масса тарелки ∝ D^2.2 (половина массы подвижной
      // группы — сам клапан, остальное — стакан, шайба, тарелка пружины, треть пружины).
      const D = vt.kind === "in" ? b.din : b.dex;
      const D0 = VALVE_STD[vt.kind];
      vt.Dv = D * 1e-3;
      vt.throat = D * THROAT_K[vt.kind] * 1e-3;
      vt.mass = base.mass * (0.5 + 0.5 * Math.pow(D / D0, 2.2));
      // Затенение стенкой цилиндра: чем ближе край тарелки к стенке, тем хуже обтекается та часть
      // щели, что смотрит на стенку (на заводе — опорное значение 1).
      vt.cf = base.cf * clamp(1 - 2.5 * (D / (b.bore * 1000) - D0 / 77), 0.8, 1.04);
      // Зазор клапан–поршень: опорная величина заводской сборки + изменение вытеснителя и купола;
      // край большей тарелки наклонного клапана опускается ниже — к поршню.
      vt.d0 = D0_BASE[vt.kind] + (b.deckClr - GEO0.deckClr) + b.pis.dValve - 0.5 * (D - D0) * 1e-3 * Math.sin(base.angle);
    }
    // Впуск и выпуск зависят от диаметров клапанов, раструба и канала — перестроить при изменении.
    if (st.pin && intakeKey(st) !== st.pin.key) buildIntake(st);
    if (st.pex && exhaustKey(st) !== st.exhaustKey) buildExhaust(st);
    return b;
  }

  /**
   * Статический (прокрутка рукой, холодный мотор) минимальный зазор клапан–поршень, м, с текущими
   * фазами, кулачками и тепловыми зазорами. Отрицательный — клапан упрётся в поршень.
   */
  function staticValveGap(st, vt) {
    const shift = camShift(st, vt.kind);
    const lash = (vt.kind === "in" ? st.settings.lashIn : st.settings.lashEx) * 1e-3;
    const cosA = Math.cos(vt.angle);
    let gmin = 1;
    for (let d = 240; d <= 480; d += 0.5) {
      const th = d * DEG;
      const lift = Math.max(0, camLift(vt, th, shift, 0) - lash);
      const gap = pistonX(th) + vt.d0 - lift * cosA;
      if (gap < gmin) gmin = gap;
    }
    return gmin;
  }

  /* ───────────── ГРМ ───────────── */
  /*
   * Профиль основного подъёма под плоский толкатель: f = (1 − x²)³·(1 + 1.3x² + 1.25x⁴).
   * f(0)=1, f(±1)=0 с нулевыми 1-й и 2-й производными (мягкий переход в рампу). Как у настоящих
   * кулачков под стакан: короткий участок большого положительного ускорения на боках (f''≈+7.8)
   * и длинная пологая вершина с отрицательным ускорением f''(0) = −3.4 — радиус вершины ≈4 мм
   * (у прежнего полинома 1 − 2x² + 2x⁶ − x⁸ вершина была почти острой, ρ ≈ 0.2 мм).
   */
  function camF(x) {
    if (x >= 1) return 0;
    const y = x * x, q = 1 - y;
    return q * q * q * (1 + 1.3 * y + 1.25 * y * y);
  }

  function makeValveTrain(kind) {
    const intake = kind === "in";
    const stdCam = camShape(kind, CAM_PROFILES.std[kind].lift, CAM_PROFILES.std[kind].dur);
    return {
      kind,
      n: 2,
      Dv: intake ? 0.031 : 0.025,
      throat: intake ? 0.0275 : 0.0225,
      angle: (intake ? 10.5 : 11.5) * DEG,
      mass: intake ? 0.040 : 0.035,   // клапан (Ti) + стакан + шайба + тарелка + 1/3 пружины
      k0: intake ? 46000 : 43000,      // жёсткость пружины, Н/м
      F00: intake ? 235 : 205,         // усилие предварительного сжатия, Н
      kc: 1.6e7, cc: 180,              // жёсткость/демпфирование цепочки кулачок–стакан–клапан
      ks: 3.0e7, cs: 260,              // посадка в седло
      cg: 6,                           // трение в направляющей
      hm: stdCam.hm,                   // основной подъём кулачка
      hr: stdCam.hr,                   // высота рампы
      Wm: stdCam.W,                    // полуширина основного подъёма, рад коленвала
      Wr: 18 * DEG,                    // рампа
      center: intake ? (360 + 114) * DEG : (360 - 104) * DEG, // ось кулачка (угол цикла 0..720)
      lashCold: intake ? 0.12e-3 : 0.20e-3,
      baseR: 0.0155,
      cf: 0.8,
      // состояние
      y: 0, v: 0, lashEff: 0, s: 0,
      contact: false, Fc: 0, floatMax: 0, separated: false,
      bent: 0, burnt: 0,
      d0: 0, gapMin: 1,
      liftCam: 0,
      seatVel: 0,
    };
  }

  /** Подъём кулачка (без учёта зазора) в угле цикла th (рад, 0..4π), shift — запаздывание. */
  function camLift(vt, th, shift, wear) {
    const P = 2 * TAU;
    let d = th - vt.center - shift;
    d = ((d % P) + P) % P;
    if (d >= TAU) d -= P; // в [−2π, 2π)
    const ad = Math.abs(d);
    const W = vt.Wm + vt.Wr;
    if (ad >= W) return 0;
    const ramp = ad <= vt.Wm ? vt.hr : (vt.hr * (W - ad)) / vt.Wr;
    const main = ad < vt.Wm ? vt.hm * (1 - 0.12 * wear) * camF(ad / vt.Wm) : 0;
    return ramp + main;
  }

  /* ───────────── Масло ───────────── */
  const OIL_TYPES = {
    "5w30": { name: "5W-30", A: 0.122, B: 920, C: 160, label: "5W-30 (жидкое)" },
    "10w40": { name: "10W-40", A: 0.106, B: 1040, C: 160, label: "10W-40 (штатное)" },
    "10w50": { name: "10W-50", A: 0.135, B: 1040, C: 163, label: "10W-50" },
    "20w50": { name: "20W-50", A: 0.078, B: 1250, C: 155, label: "20W-50 (густое)" },
  };
  /** Динамическая вязкость, Па·с (Фогель). */
  function oilViscosity(type, T, shear) {
    const o = OIL_TYPES[type] || OIL_TYPES["10w40"];
    const nu = o.A * Math.exp(o.B / Math.max(5, T - o.C)); // сСт
    const rho = 870 * (1 - 0.00065 * (T - 288));
    return nu * 1e-6 * rho * shear;
  }

  /* ───────────── Состояние ───────────── */
  const GEARBOX = {
    primary: 57 / 17,
    gears: [0, 30 / 14, 28 / 16, 26 / 18, 22 / 18, 25 / 24],
    final: 48 / 13,
    wheelR: 0.322,
  };

  const PART_NAMES = {
    rings: "Поршень и кольца",
    bigEnd: "Роликовый подшипник нижней головки шатуна",
    cams: "Распредвалы и постели",
    chain: "Цепь ГРМ и успокоители",
    tensioner: "Натяжитель цепи",
    springsIn: "Пружины впускных клапанов",
    springsEx: "Пружины выпускных клапанов",
    valvesIn: "Впускные клапаны и сёдла",
    valvesEx: "Выпускные клапаны и сёдла",
    pump: "Масляный насос",
    clutch: "Диски сцепления",
    rod: "Шатун",
    gasket: "Прокладка головки",
    plug: "Свеча зажигания",
  };

  /** Выпуск YZ250F по умолчанию: коллектор Ø38→45 мм, ≈0.75 м до глушителя, глушитель 2.6 л, выход Ø35. */
  function defaultExhaust() {
    return { pts: [{ s: 0, d: 38 }, { s: 260, d: 41 }, { s: 520, d: 44 }, { s: 760, d: 45 }], mufL: 2.6, outD: 35 };
  }
  const EXH_LIMITS = { dMin: 20, dMax: 70, segMin: 10, lenMin: 250, lenMax: 1600, maxPoints: 10, mufMin: 0.8, mufMax: 6, outMin: 18, outMax: 60 };
  /** Привести профиль выпуска к допустимому (как normalizeExhaustPipeProfile у 2Т). */
  function normalizeExhaust(ex) {
    const d = defaultExhaust();
    if (!ex || typeof ex !== "object") return d;
    const L = EXH_LIMITS;
    let pts = Array.isArray(ex.pts) ? ex.pts.map((p) => ({ s: Number(p && p.s), d: Number(p && p.d) }))
      .filter((p) => Number.isFinite(p.s) && Number.isFinite(p.d)).sort((a, b) => a.s - b.s).slice(0, L.maxPoints) : [];
    if (pts.length < 2) pts = d.pts;
    pts[0].s = 0;
    for (let i = 0; i < pts.length; i += 1) {
      pts[i].d = Math.round(clamp(pts[i].d, L.dMin, L.dMax));
      if (i > 0) pts[i].s = Math.max(pts[i].s, pts[i - 1].s + L.segMin);
      pts[i].s = Math.round(pts[i].s);
    }
    const last = pts[pts.length - 1];
    if (last.s < L.lenMin) last.s = L.lenMin;
    if (last.s > L.lenMax) { const k = L.lenMax / last.s; for (const p of pts) p.s = Math.round(p.s * k); }
    return {
      pts,
      mufL: clamp(Number(ex.mufL) || d.mufL, L.mufMin, L.mufMax),
      outD: clamp(Number(ex.outD) || d.outD, L.outMin, L.outMax),
    };
  }
  function exhaustDiameterAt(ex, sMm) {
    const pts = ex.pts;
    if (sMm <= pts[0].s) return pts[0].d;
    for (let i = 1; i < pts.length; i += 1) {
      if (sMm <= pts[i].s) return pts[i - 1].d + (pts[i].d - pts[i - 1].d) * (sMm - pts[i - 1].s) / (pts[i].s - pts[i - 1].s);
    }
    return pts[pts.length - 1].d;
  }

  function defaultSettings() {
    return {
      ambientC: 20,
      altitude: 0,
      octane: 98,
      thermalAccel: 1,
      wearAccel: 1,
      // Карбюратор FCR-MX37 (настройки YZ250F по мануалу).
      idleScrew: 2.15,       // винт упора золотника (холостые), обороты
      fuelScrew: 1.75,       // винт качества (топливный винт ХХ), оборотов от закрытого
      pilotJet: 42,
      pilotAirJet: 100,      // воздушный жиклёр ХХ (больше — беднее ХХ)
      mainJet: 172,
      mainAirJet: 200,       // главный воздушный жиклёр (больше — беднее вверху)
      needleClip: 4,         // положение клипсы иглы 1…7 (больше — игла выше, богаче)
      needleD: 2.695,        // Ø прямой части иглы, мм
      needleTaper: 1.2,      // конус иглы, ° на сторону
      cutaway: 1.5,          // срез золотника, мм
      floatHeight: 8,        // высота поплавка, мм
      leakJet: 70,           // жиклёр утечки ускорительного насоса (больше — слабее впрыск насоса)
      pumpStart: 0.03,       // с какого подъёма золотника кулачок давит на насос (регулировочный винт)
      starterJet: 72,        // пусковой жиклёр (подсос)
      ignTrim: [[0, 0, 0], [0, 0, 0], [0, 0, 0]],  // °
      // Выпуск: профиль трубы от фланца (мм), глушитель.
      exhaust: defaultExhaust(),
      revLimit: 13900,
      revLimiterOn: true,
      camShiftIn: 0,         // зубьев звёздочки (1 зуб = 360/38° распредвала)
      camShiftEx: 0,
      camFineIn: 0,          // ° коленвала (разрезная звёздочка)
      camFineEx: 0,
      lashIn: 0.12,          // мм, на холодном
      lashEx: 0.20,
      decompressor: true,
      // Сборка двигателя (мм) — меняется только на заглушенном моторе.
      bore: 77,
      stroke: 53.6,
      rod: 103.5,
      gasket: 0.6,
      mill: 0,               // фрезеровка головки, мм
      piston: "std",
      cams: "std",           // набор распредвалов или "custom" — свои подъём и длительность ниже
      camInLift: 9.40,       // мм, подъём кулачка (с рампой)
      camInDur: 231,         // ° коленвала по подъёму 1 мм
      camExLift: 8.40,
      camExDur: 208,
      springs: "std",
      valveIn: 31,           // мм, диаметр тарелки впускного клапана
      valveEx: 25,
      stackL: 0,             // мм, удлинитель раструба карбюратора
      portIn: 34,            // мм, наименьший диаметр впускного канала (у направляющей)
      // Натяжитель цепи ГРМ: автоматический (пружина + храповик) или ручной (винт).
      tensioner: "auto",
      tensionerSpring: "std",
      tensionerTurns: 2,     // ручной натяжитель: оборотов винта от упора (штатный натяг — 2)
      oilType: "10w40",
      starterType: "electric",
      riderMass: 75,
      simplified: false,
    };
  }

  function createEngine() {
    const st = {
      settings: defaultSettings(),
      P0: P_SEA,
      T0: 293,
      th: 90 * DEG,       // угол цикла 0..4π (0 — ВМТ такта сжатия/рабочего хода)
      omega: 0,
      time: 0,
      // Диностенд: fixedOmega (рад/с) держит обороты; totals — накопительные счётчики с пуска
      // (эффективная/индикаторная работа, угол, время, воздух через карбюратор, топливо).
      fixedOmega: null,
      totals: { brakeWork: 0, indicatedWork: 0, angle: 0, time: 0, air: 0, fuel: 0 },
      vols: {},
      links: [],
      vin: makeValveTrain("in"),
      vex: makeValveTrain("ex"),
      decomp: { w: 1, lift: 0 },
      // Цепь ГРМ: вылет плунжера натяжителя, провис, перетяг, рассеяние фаз, перескок на зубья.
      chain: { ext: 2.5, slack: 0, preload: 0, need: 0, jitAmp: 0, jit: 0, skip: 0, slapT: 0, fric: 0, frozen: null },
      comb: { active: false, t: 0, dur: 1e-3, xb: 0, Tu: 300, pS: 1e5, I: 0, knocked: false, phi: 0, xr: 0, misfire: false, glow: 0, sparkFlash: 0, pre: false },
      ecu: { pulseMass: 0, injLeft: 0, injecting: false, lastAir: 0, map: P_SEA, accel: 0, lastTps: 0, afterStart: 0, cut: false, adv: 0, afrTarget: 13.5, crankCount: 0 },
      film: 0,                 // плёнка топлива на стенке канала
      // Карбюратор: поплавковая камера, краник, расход по каналам, ускорительный насос.
      carb: Object.assign(CM.createCarbState(), { avgFlow: 0, apFlow: 0, bellFuel: 0 }),
      thermal: null,
      oil: null,
      wear: null,
      dt: { e: 0, locked: false, gear: 0, v: 0, clutchSlip: 0 },
      starter: { on: false, wm: 0, I: 0, soc: 1, V: 13.1, relay: false },
      kick: { active: false, t: 0, rev0: 0 },
      seized: false,
      events: [],
      fx: [],                  // события для эффектов на рисунке (поломки, искры, удары) — разбирает fs-fx.js
      cyc: makeCycleStats(),
      last: makeCycleResult(),
      rec: { pv: [new Float32Array(720), new Float32Array(720)], lift: [new Float32Array(720), new Float32Array(720)], n: 0, idx: 0, ready: false, pvDone: null, liftDone: null },
      sound: null,
      inputs: { throttle: 0, start: false, kick: false, kill: false, clutch: 0, gear: 0, brake: 0, fastIdle: false, hotStart: false },
      tps: 0,
      ivcSeen: false,
      woschniRef: { p: 1e5, V: SPEC.Vd, T: 300 },
      revTotal: 0,
      soundSm: { a: 0, b: 0 },
      flowVis: { intake: 0, exhaust: 0, tail: 0, valveIn: 0, valveEx: 0, throttle: 0 },
      acc: { th: 0, in: 0, ex: 0, tail: 0, sim: 0 },
      frame: { maxP: 0, steps: 0 },
    };
    buildFlowNetwork(st);
    st.bigEnd = makeBigEnd(st);
    st.thermal = makeThermal(st);
    st.oil = makeOil(st);
    st.wear = makeWear();
    resetGas(st);
    computeValvePistonDatums(st);
    return st;
  }

  function makeCycleStats() {
    return { work: 0, brakeWork: 0, time: 0, fuel: 0, pmax: 0, thPmax: 0, knock: 0, kI: 0, misfire: false, fired: false };
  }
  function makeCycleResult() {
    return { imep: 0, bmep: 0, powerW: 0, torque: 0, ve: 0, lambda: 0, pmax: 0, thPmax: 0, knock: 0, misfire: false, afr: 0, trappedAir: 0, fuel: 0, rpm: 0, residual: 0, burnDeg: 0, adv: 0 };
  }

  /*
   * Газовый тракт — 1D-трубы (fs-pipe.js, как резонатор 2Т):
   *   впуск: срез раструба (атмосфера) → корпус карбюратора → [золотник — сужение] → патрубок
   *          → канал в головке → [2 впускных клапана] → цилиндр;
   *   выпуск: цилиндр → [2 выпускных клапана] → канал в головке → коллектор по профилю
   *          → [вход в глушитель] → глушитель (0D-объём) → [срез] → атмосфера.
   * Для рисунка и частиц из ячеек труб собираются «объёмы» u1, r1, r2, ip, ep, hdr[…] (как раньше),
   * а потоки через их границы — в псевдосвязи st.links (acc, md).
   */
  const INTAKE = {
    // s, м — от среза раструба; d, м (заводской впуск, без удлинителя)
    prof: [[0, 0.060], [0.022, 0.045], [0.045, 0.039], [0.07, 0.037], [0.115, 0.038], [0.16, 0.036], [0.215, 0.034], [0.255, 0.039]],
    len: 0.255,
    sSlide: 0.07,    // золотник FCR
    sCarbOut: 0.115, // выход карбюратора → резиновый патрубок
    sPort: 0.16,     // фланец головки → канал
    dx: 0.014, dxSimple: 0.021,
  };
  /**
   * Впуск по настройкам: удлинитель раструба E (прямая труба Ø45→41 мм между раструбом и
   * карбюратором — длиннее столб воздуха, волна впуска приходит позже: настройка ниже по оборотам),
   * наименьший диаметр канала (у направляющей) и чаша над клапанами — по диаметру тарелок.
   */
  function intakeGeom(s) {
    const L = INTAKE_LIMITS;
    const E = clamp(Number(s.stackL) || 0, L.stackMin, L.stackMax) * 1e-3;
    const k = clamp(Number(s.portIn) || L.portStd, L.portMin, L.portMax) / L.portStd;
    const kv = clamp(Number(s.valveIn) || VALVE_STD.in, VALVE_LIMITS.inMin, VALVE_LIMITS.inMax) / VALVE_STD.in;
    const prof = [[0, 0.060], [0.022, 0.045]];
    if (E > 0.002) prof.push([0.022 + E, 0.041]);
    prof.push([0.045 + E, 0.039], [0.07 + E, 0.037], [0.115 + E, 0.038], [0.16 + E, 0.036 * (0.5 + 0.5 * k)], [0.215 + E, 0.034 * k], [0.255 + E, 0.039 * kv]);
    return { prof, E, len: INTAKE.len + E, sSlide: INTAKE.sSlide + E, sCarbOut: INTAKE.sCarbOut + E, sPort: INTAKE.sPort + E };
  }
  function intakeKey(st) {
    const s = st.settings;
    return [Number(s.stackL) || 0, Number(s.portIn) || 34, Number(s.valveIn) || 31, Boolean(s.simplified)].join("|");
  }
  function exhaustKey(st) {
    return JSON.stringify(st.settings.exhaust) + "|" + (Number(st.settings.valveEx) || 25) + "|" + Boolean(st.settings.simplified);
  }
  const EXH_PORT = { len: 0.07, d0: 0.032, dMid: 0.030 };
  const EXH_DX = 0.03, EXH_DX_SIMPLE = 0.045;  // как у резонатора 2Т
  const PIPE_G_IN = 1.4, PIPE_R_IN = 287;
  const PIPE_G_EX = 1.32, PIPE_R_EX = 290;
  const PORT_HEAT_MUL = 2.5;
  const SINK = (() => { const v = makeVol("sink", 1); v.inf = true; return v; })();

  function profileD(prof, s) {
    if (s <= prof[0][0]) return prof[0][1];
    for (let i = 1; i < prof.length; i += 1) {
      if (s <= prof[i][0]) return prof[i - 1][1] + (prof[i][1] - prof[i - 1][1]) * (s - prof[i - 1][0]) / (prof[i][0] - prof[i - 1][0]);
    }
    return prof[prof.length - 1][1];
  }

  function buildFlowNetwork(st) {
    const V = st.vols;
    V.atm = makeVol("atm", 1); V.atm.inf = true;
    V.cyl = makeVol("cyl", cylVolume(st.th));
    V.muf = makeVol("muf", 1e-3);
    for (const k of ["u1", "r1", "r2", "ip", "ep"]) V[k] = makeVol(k, 1e-5);
    buildIntake(st);
    buildExhaust(st);
  }

  function buildIntake(st) {
    const FPp = root.FourStrokePipe;
    const V = st.vols;
    const simple = Boolean(st.settings.simplified);
    const old = st.pin || null;
    const G = intakeGeom(st.settings);
    const P = FPp.create({
      len: G.len, dx: simple ? INTAKE.dxSimple : INTAKE.dx,
      dAt: (x) => profileD(G.prof, x),
      gamma: PIPE_G_IN, R: PIPE_R_IN, p: st.P0 || P_SEA, T: st.T0 || 293, ya: 1,
      left: { type: "open", recapture: 0.85 }, right: { type: "node", node: V.cyl },
      restrictions: [G.sSlide],
    });
    if (old) FPp.resample(P, old);
    const k = (x) => Math.round(x / P.dx);
    P.kSlide = k(G.sSlide); P.kCarb = k(G.sCarbOut); P.kPort = k(G.sPort);
    P.geom = G;
    P.key = intakeKey(st);
    // Канал в головке: струя у клапана, изгиб — теплоотдача в 2–3 раза выше, чем в гладкой трубе
    // (измерения Катона — Хейвуда для каналов головки).
    P.heatMul = new Float64Array(P.n).fill(1);
    for (let i = P.kPort; i < P.n; i += 1) P.heatMul[i] = PORT_HEAT_MUL;
    P.simplified = simple;
    st.pin = P;
    rebuildLinks(st);
  }

  /**
   * Выпуск по профилю (как резонатор 2Т: точки «от фланца, мм — Ø, мм»). Перед фланцем — канал в
   * головке. Для рисунка коллектор делится на ≈0.11 м «объёмы» hdr[…]. Перестройка сохраняет газ.
   */
  function buildExhaust(st) {
    const FPp = root.FourStrokePipe;
    const V = st.vols;
    const ex = (st.settings.exhaust = normalizeExhaust(st.settings.exhaust));
    const simple = Boolean(st.settings.simplified);
    const hdrLen = ex.pts[ex.pts.length - 1].s / 1000;
    const dFl = ex.pts[0].d / 1000;
    const portEnd = Math.min(0.036, dFl);
    // Чаша над выпускными клапанами — по диаметру тарелок.
    const kv = clamp(Number(st.settings.valveEx) || VALVE_STD.ex, VALVE_LIMITS.exMin, VALVE_LIMITS.exMax) / VALVE_STD.ex;
    const d0 = EXH_PORT.d0 * kv, dMid = EXH_PORT.dMid * (0.5 + 0.5 * kv);
    const dAt = (x) => {
      if (x < EXH_PORT.len) {
        const t = x / EXH_PORT.len;
        return t < 0.5 ? lerp(d0, dMid, t * 2) : lerp(dMid, portEnd, (t - 0.5) * 2);
      }
      return exhaustDiameterAt(ex, (x - EXH_PORT.len) * 1000) / 1000;
    };
    // Глушитель (прямоточный, с набивкой) — продолжение трубы: камера Ø по объёму и длине
    // как на рисунке, на выходе — патрубок Ø выхода и срез в атмосферу.
    const mufLen = clamp((ex.mufL * 1e6) / (Math.PI * 48 * 48), 160, 700) / 1000;
    const mufD = Math.sqrt((4 * ex.mufL * 1e-3) / (Math.PI * mufLen));
    const sMuf0 = EXH_PORT.len + hdrLen, sMuf1 = sMuf0 + mufLen;
    const outLen = 0.04, outD = ex.outD / 1000;
    const dEnd = exhaustDiameterAt(ex, hdrLen * 1000) / 1000;
    const dx0 = simple ? EXH_DX_SIMPLE : EXH_DX;
    const dAll = (x) => {
      if (x <= sMuf0) return dAt(x);
      // Торцы камеры — конусы на две ячейки (резкий переход в одной ячейке дробит шаг по Куранту).
      if (x <= sMuf0 + 2 * dx0) return lerp(dEnd, mufD, (x - sMuf0) / (2 * dx0));
      if (x <= sMuf1 - 2 * dx0) return mufD;
      if (x <= sMuf1) return lerp(mufD, outD, (x - sMuf1 + 2 * dx0) / (2 * dx0));
      return outD;
    };
    const old = st.pex || null;
    const len = sMuf1 + outLen;
    const P = FPp.create({
      len, dx: dx0, dAt: dAll,
      gamma: PIPE_G_EX, R: PIPE_R_EX, p: st.P0 || P_SEA, T: st.T0 || 293, ya: 1,
      left: { type: "node", node: V.cyl }, right: { type: "open" },
    });
    if (old) FPp.resample(P, old);
    P.kFlange = Math.max(1, Math.round(EXH_PORT.len / P.dx));
    P.kMuf0 = Math.round(sMuf0 / P.dx);
    P.kMuf1 = Math.round(sMuf1 / P.dx);
    // Набивка глушителя гасит волны: вязкие потери в камере сильнее, чем в гладкой трубе.
    P.heatMul = new Float64Array(P.n).fill(1);
    for (let i = 0; i < P.kFlange; i += 1) P.heatMul[i] = PORT_HEAT_MUL;
    P.dampMul = new Float64Array(P.n).fill(1);
    for (let i = P.kMuf0; i < P.kMuf1; i += 1) P.dampMul[i] = 6;
    const nH = clamp(Math.round(hdrLen / 0.11), 3, 14);
    P.hdrB = [];
    for (let i = 0; i <= nH; i += 1) P.hdrB.push(Math.round(P.kFlange + ((P.kMuf0 - P.kFlange) * i) / nH));
    P.simplified = simple;
    if (!V.muf || V.muf.name !== "muf") V.muf = makeVol("muf", 1e-3);
    if (!old || !V.hdr || V.hdr.length !== nH) V.hdr = Array.from({ length: nH }, (_, i) => makeVol("e" + (i + 1), 1e-5));
    st.pex = P;
    V.list = [V.cyl];
    st.exhaustKey = exhaustKey(st);
    rebuildLinks(st);
    syncViews(st);
  }

  /** Псевдосвязи между «объёмами»-видами: грань трубы, площадь, накопленная масса (для частиц). */
  function rebuildLinks(st) {
    const V = st.vols, pin = st.pin, pex = st.pex;
    const links = [];
    if (pin) {
      links.push({ a: V.r1, b: V.r2, pipe: pin, k: pin.kCarb, A: pin.Af[pin.kCarb], md: 0, acc: 0 });
      links.push({ a: V.r2, b: V.ip, pipe: pin, k: pin.kPort, A: pin.Af[pin.kPort], md: 0, acc: 0 });
    }
    if (pex && V.hdr) {
      const B = pex.hdrB;
      links.push({ a: V.ep, b: V.hdr[0], pipe: pex, k: B[0], A: pex.Af[B[0]], md: 0, acc: 0, exh: true });
      for (let i = 1; i < V.hdr.length; i += 1) links.push({ a: V.hdr[i - 1], b: V.hdr[i], pipe: pex, k: B[i], A: pex.Af[B[i]], md: 0, acc: 0, exh: true });
      links.push({ a: V.hdr[V.hdr.length - 1], b: V.muf, pipe: pex, k: pex.kMuf0, A: pex.Af[pex.kMuf0], md: 0, acc: 0, exh: true });
    }
    st.links = links;
  }

  /** Собрать «объёмы» для рисунка и частиц из ячеек труб. */
  function syncViews(st) {
    const FPp = root.FourStrokePipe, V = st.vols, pin = st.pin, pex = st.pex;
    if (pin) {
      FPp.view(pin, 0, pin.kSlide, V.u1);
      FPp.view(pin, pin.kSlide, pin.kCarb, V.r1);
      FPp.view(pin, pin.kCarb, pin.kPort, V.r2);
      FPp.view(pin, pin.kPort, pin.n, V.ip);
    }
    if (pex) {
      FPp.view(pex, 0, pex.kFlange, V.ep);
      const B = pex.hdrB;
      for (let i = 0; i < V.hdr.length; i += 1) FPp.view(pex, B[i], Math.max(B[i] + 1, B[i + 1]), V.hdr[i]);
      FPp.view(pex, pex.kMuf0, pex.n, V.muf);
    }
  }

  /** Поменять выпуск (из настроек): перестроить трубу, если профиль изменился. */
  function setExhaust(st, ex) {
    st.settings.exhaust = normalizeExhaust(ex);
    if (exhaustKey(st) !== st.exhaustKey) buildExhaust(st);
    return st.settings.exhaust;
  }

  function ambientK(st) { return st.settings.ambientC + 273.15; }

  function resetGas(st) {
    st.T0 = ambientK(st);
    st.P0 = P_SEA * Math.pow(1 - 2.25577e-5 * st.settings.altitude, 5.25588);
    const V = st.vols;
    V.atm.p = st.P0; V.atm.T = st.T0; V.atm.a = 1; V.atm.R = R_A; V.atm.U = hA(st.T0) - R_A * st.T0;
    for (const v of V.list) setVol(v, st.P0, st.T0);
    V.cyl.V = cylVolume(st.th);
    setVol(V.cyl, st.P0, st.T0);
    const FPp = root.FourStrokePipe;
    for (const P of [st.pin, st.pex]) {
      FPp.fill(P, st.P0, st.T0, 1, 0);
      P.tAcc = 0;
      for (const b of [P.left, P.right]) for (const k of Object.keys(b.acc)) b.acc[k] = 0;
    }
    syncViews(st);
    st.film = 0;
    initCarb(st);
    st.comb.active = false;
  }

  /** Температуры стенок труб и узлы, куда уходит их тепло. */
  function setPipeWalls(st) {
    const th = st.thermal, T0 = st.T0, pin = st.pin, pex = st.pex;
    for (let i = 0; i < pin.n; i += 1) {
      if (i < pin.kSlide) { pin.wallT[i] = T0; pin.wallTag[i] = null; }                  // раструб, корпус
      else if (i < pin.kCarb) { pin.wallT[i] = 0.35 * th.head + 0.65 * T0; pin.wallTag[i] = "head"; }
      else if (i < pin.kPort) { pin.wallT[i] = 0.6 * th.head + 0.4 * T0; pin.wallTag[i] = "head"; } // патрубок
      else { pin.wallT[i] = th.head; pin.wallTag[i] = "head"; }
    }
    pin.wallT[pin.n - 1] = th.inv; pin.wallTag[pin.n - 1] = "inv";       // у седла — тарелки клапанов
    for (let i = 0; i < pex.n; i += 1) {
      if (i < pex.kFlange) { pex.wallT[i] = th.head; pex.wallTag[i] = "head"; }
      else if (i < pex.kMuf0) { pex.wallT[i] = th.hdr; pex.wallTag[i] = "hdr"; }
      else { pex.wallT[i] = 0.8 * th.hdr + 0.2 * T0; pex.wallTag[i] = "hdr"; }
    }
    pex.wallT[0] = th.exv; pex.wallTag[0] = "exv";
  }

  /** Применить к 0D-объёму обмен с трубой (накопленный на её шагах). */
  function applyJunction(b) {
    const v = b.node, ac = b.acc;
    if (!v) return;
    if (ac.mOut > 0) transfer(v, SINK, ac.mOut);
    if (ac.mIn > 0) {
      const T = (ac.TmSum || 0) / ac.mIn;
      v.a += ac.a; v.f += ac.f; v.b += ac.b; v.l += ac.l; v.s += ac.s;
      v.U += ac.a * hA(T) + ac.f * hF(T) + ac.b * hB(T) + ac.l * hL(T) + ac.H;
    }
    ac.mOut = 0; ac.mIn = 0; ac.a = 0; ac.f = 0; ac.b = 0; ac.l = 0; ac.s = 0; ac.H = 0; ac.TmSum = 0;
  }

  /** Догорание в ячейках выпускной трубы (тепловой взрыв смеси с горячим газом). */
  function pipeAfterburn(st, P, dt) {
    let Q = 0, Qtail = 0;
    const g1 = P.g - 1;
    const tail0 = Math.floor(P.kFlange + 0.6 * (P.n - P.kFlange));
    for (let i = 0; i < P.n; i += 1) {
      const f = P.rf[i], a = P.ra[i];
      if (f < 1e-6 || a < 1e-6) continue;
      const r = P.rho[i], u = P.mom[i] / r;
      const T = g1 * (P.E[i] - 0.5 * r * u * u) / (r * P.R);
      const Teff = Math.max(T, 0.75 * T + 0.25 * P.wallT[i]);
      const rate = 4e7 * Math.exp(-17500 / Teff);
      if (rate * dt < 1e-6) continue;
      const burnable = Math.min(f, a / AFR_ST);
      const df = burnable * Math.min(0.6, rate * dt);    // кг/м³
      if (!(df > 0)) continue;
      P.rf[i] -= df; P.ra[i] -= df * AFR_ST;
      const q = df * LHV * 0.95;
      P.E[i] += q;
      Q += q * P.Vc[i];
      if (i >= tail0) Qtail += q * P.Vc[i];
    }
    return [Q, Qtail];
  }

  /** Опорный зазор клапан–поршень заводской сборки (заводская геометрия, кулачки, фазы, зазоры). */
  const D0_BASE = (() => {
    const out = {};
    for (const kind of ["in", "ex"]) {
      const vt = makeValveTrain(kind);
      let worst = -1;
      for (let d = 250; d <= 470; d += 0.5) {
        const th = d * DEG;
        const lift = Math.max(0, camLift(vt, th, 0, 0) - vt.lashCold);
        const need = lift * Math.cos(vt.angle) - pistonX(th);
        if (need > worst) worst = need;
      }
      out[kind] = worst + (kind === "in" ? 1.3e-3 : 1.6e-3);
    }
    return out;
  })();
  function computeValvePistonDatums(st) { applyBuild(st); }

  /* ───────────── Тепловая модель ───────────── */
  function makeThermal(st) {
    const T = st.T0;
    return {
      head: T, liner: T, crown: T, exv: T, inv: T, oil: T, hdr: T,
      q: { head: 0, liner: 0, crown: 0, exv: 0, inv: 0, oil: 0, hdr: 0 },
      finW: { head: 0, liner: 0, oil: 0 },  // теплоотвод рёбрами и картером в воздух, Вт
      airV: 0,                              // скорость обдува, м/с
    };
  }

  function addHeat(st, node, J) { st.thermal.q[node] += J; }

  /* ───────────── Смазка ───────────── */
  function makeOil(st) {
    return {
      level: 0.95,     // л
      hours: 0,        // моточасы с замены
      shear: 1,        // потеря вязкости от деструкции
      dirt: 0,
      fill: 0.6,       // заполнение магистралей 0..1 (часть масла стекает в картер на стоянке)
      p: 0,            // давление в главной магистрали, Па (избыточное)
      q: 0,            // подача насоса, м³/с
      qCons: 0,
      qRelief: 0,
      mu: oilViscosity("10w40", st.T0, 1),
      aer: 0,
      pumpAngle: 0,
      supply: { bigEnd: 1, cams: 1, piston: 1 },
      starve: 0,
    };
  }

  /*
   * Нижняя головка шатуна YZ250F — роликовый (игольчатый) подшипник на пальце кривошипа, а не
   * вкладыш скольжения: ему не нужно давление для масляного клина. Смазка — масло из сверления
   * пальца и туман в картере. Работоспособность — по ISO 281:
   *   • ресурс L10 = (C/P)³ млн оборотов (P — эквивалентная нагрузка: газ + инерция поршня и
   *     вращающейся части шатуна, кубическое среднее за цикл), с поправкой a_ISO по κ = ν/ν₁ —
   *     отношению вязкости масла к требуемой для этого диаметра и скорости (упругогидродинамическая
   *     плёнка между роликом и дорожкой); грязное масло — абразив и вмятины, ресурс ниже;
   *   • износ — выкрашивание дорожек: растёт радиальный зазор, появляется стук;
   *   • без смазки ролики идут в граничном трении: трение растёт, подшипник греется (охлаждает его
   *     только поток масла и теплоотвод в шатун и щёки); выше ≈300 °C отпускается и рвётся
   *     сепаратор — ролики заклинивают, мотор встаёт.
   */
  const BIG_END = {
    C: 32e3,          // динамическая грузоподъёмность, Н (сепаратор с иглами Ø3 на пальце Ø22)
    dm: 28,           // средний диаметр, мм
    mRot: 0.10,       // вращающаяся часть шатуна, кг
    rPitch: 0.014,    // м
    heatCap: 70,      // Дж/К (ролики, палец, головка шатуна)
    G0: 2.5,          // Вт/К — в шатун, щёки и туман без подачи масла
    Tfail: 573,       // К — разрушение сепаратора
  };
  function makeBigEnd(st) {
    return { T: st.T0, F3: 0, Fsum: 0, n: 0, Peq: 0, Fmean: 0, kappa: 1, aIso: 1, mu: 0.0012, heatW: 0, lifeH: 0 };
  }

  /* ───────────── Износ ───────────── */
  function makeWear() {
    const w = { hours: 0, parts: {} };
    for (const k of Object.keys(PART_NAMES)) w.parts[k] = { wear: 0, broken: false, damage: 0, cause: "" };
    return w;
  }

  /* ═════════════ Шаг физики ═════════════ */

  function rpmOf(st) { return (st.omega * 60) / TAU; }

  /* ───────────── Карбюратор Keihin FCR-MX37 ───────────── */
  /**
   * Физика — js/engine-core/carb-model.ts (общая с PWK38S у 2Т): бензин подсасывает разрежение у
   * среза распылителя (скорость воздуха под золотником и разрежение во впуске при открытом
   * золотнике), у выхода ХХ и пускового канала (разрежение за золотником); сколько течёт, решают
   * детали: главный жиклёр и игла в распылителе с главным воздушным жиклёром, жиклёр ХХ с
   * воздушным жиклёром ХХ и топливным винтом, байпас, поплавок. Ускорительный насос — диафрагма
   * с пружинным приводом от кулачка, обратный клапан форсунки и жиклёр утечки; подсос — пусковой
   * жиклёр с колодцем; горячий пуск — воздух в обход золотника. Сигнал у распылителя считается
   * по расходу через щель (грань трубы на золотнике) и давлениям в соседних ячейках 1D-впуска.
   */
  const CG = CM.FCR_MX37;
  const CARB = {
    geo: CG,
    slidePerTurn: 0.0061,  // подъём золотника на оборот винта упора (доля Ø): 2 оборота ≈ 0.45 мм
    cdSlide: 0.82,
    // Штатно YZ250F: главный #172, воздушный главный #200, ХХ #42, воздушный ХХ #100, винт 1¾,
    // клипса 4, утечка #70, пусковой #72, поплавок 8 мм; срез золотника 1.5 мм.
    defaults: { pilotJet: 42, mainJet: 172, mainAirJet: 200, pilotAirJet: 100, needleClip: 4, needleD: 2.695, needleTaper: 1.2, cutaway: 1.5, floatHeight: 8, fuelScrew: 1.75, leakJet: 70, starterJet: 72, pumpStart: 0.03 },
    get floatLevel() { return CG.bowl.closeLevelM; },
  };
  function slideSegArea(lift) { return CM.segArea(SPEC.carbBore, clamp(lift, 0, 1) * SPEC.carbBore); }
  function slideStop(st) { return CARB.slidePerTurn * clamp(st.settings.idleScrew, 0, 6); }
  /** Подъём золотника 0..1: ручка газа, но не ниже упора винта ХХ. */
  function slideLift(st) { return Math.max(clamp(st.tps, 0, 1), slideStop(st)); }
  /** Эффективное сечение для воздуха: щель под золотником + пусковой канал (подсос) + горячий пуск. */
  function throttleArea(st) {
    return CARB.cdSlide * slideSegArea(slideLift(st)) + CM.bypassAirArea(CG, { choke: st.inputs.fastIdle, hotStart: st.inputs.hotStart });
  }
  /** Настройки карбюратора для модели. */
  function carbTune(st) {
    const s = st.settings, D = CARB.defaults;
    const n = (v, d) => (Number.isFinite(v) ? v : d);
    return {
      pilotJet: n(s.pilotJet, D.pilotJet), mainJet: n(s.mainJet, D.mainJet), mainAirJet: n(s.mainAirJet, D.mainAirJet),
      pilotAirJet: n(s.pilotAirJet, D.pilotAirJet), needleClip: n(s.needleClip, D.needleClip), needleD: n(s.needleD, D.needleD),
      needleTaper: n(s.needleTaper, D.needleTaper), cutaway: n(s.cutaway, D.cutaway), floatHeight: n(s.floatHeight, D.floatHeight),
      fuelScrew: n(s.fuelScrew, D.fuelScrew), leakJet: n(s.leakJet, D.leakJet), starterJet: n(s.starterJet, D.starterJet), pumpStart: n(s.pumpStart, D.pumpStart),
    };
  }
  /** Номер жиклёра = диаметр в сотых мм. */
  function jetNumber(area) { return CM.areaToJetNumber(area); }
  function bowlLevel(st) { return CM.bowlLevel(CG, st.carb, CM.fuelProps(293).rho); }
  function initCarb(st) {
    CM.fillBowl(CG, carbTune(st), st.carb, CM.fuelProps(293).rho);
    st.carb.bellFuel = 0;
  }
  /**
   * Подшаг карбюратора: масса бензина (кг), ушедшая в диффузор за dt. mTh — расход воздуха
   * через щель золотника на этом подшаге (кг/с, + к мотору). Возвращает {dm, back}: back — бензин,
   * вытянутый обратным потоком (уходит в сторону раструба).
   */
  function stepCarb(st, dt, mTh) {
    const cb = st.carb;
    const FPp = root.FourStrokePipe, pin = st.pin;
    const up = FPp.cell(pin, pin.kSlide - 1);
    const pDn = FPp.cellP(pin, pin.kSlide);
    // Полное давление перед золотником и его температура.
    const p0 = up.p + 0.5 * up.rho * up.u * Math.abs(up.u);
    const th = st.thermal;
    // Бензин в камере греется от корпуса карбюратора (он на патрубке головки).
    const fuelT = st.T0 + 0.12 * Math.max(0, th.head - st.T0);
    // Через грань трубы на золотнике идёт и воздух пускового канала / горячего пуска; над распылителем —
    // только та доля, что проходит под золотником.
    const aSlide = CARB.cdSlide * slideSegArea(slideLift(st));
    const share = aSlide / Math.max(1e-12, throttleArea(st));
    const out = CM.carbStep(CG, carbTune(st), cb, { p0, T0: up.T, pMan: pDn, mAir: (mTh || 0) * share, lift: slideLift(st), fuelT, choke: st.inputs.fastIdle, hotStart: st.inputs.hotStart }, dt);
    cb.avgFlow += (out.fuel / dt - cb.avgFlow) * Math.min(1, dt / 0.05);
    cb.apFlow = cb.pumpFlow;
    return out.fuel;
  }

  function valveFlowArea(vt, y) {
    if (y <= 0) return 0;
    const ld = y / vt.Dv;
    const cd = clamp(0.74 - 0.62 * ld, 0.5, 0.74);
    const A = vt.n * cd * Math.PI * vt.Dv * y;
    const throat = vt.n * vt.cf * (Math.PI / 4) * vt.throat * vt.throat;
    return A < throat ? A : throat;
  }

  /** Угол коленвала, по которому стоят распредвалы (при оборванной цепи — застыл). */
  function camAngle(st) { return st.chain && st.chain.frozen != null ? st.chain.frozen : st.th; }
  const CAM_TOOTH = (360 / 38) * 2 * DEG; // 1 зуб звёздочки распредвала = 18.9° коленвала
  function camShift(st, kind) {
    const s = st.settings;
    const ch = st.chain;
    // Вытяжка цепи — запаздывание (ведущая ветвь удлиняется); перескок цепи — на целые зубья;
    // провисшая цепь хлещет — фазы «гуляют» от цикла к циклу.
    const chain = st.wear.parts.chain.wear * 7 * DEG + (ch ? ch.skip * CAM_TOOTH : 0);
    const jit = ch ? ch.jit : 0;
    if (kind === "in") return s.camShiftIn * CAM_TOOTH + s.camFineIn * DEG + chain * 1.0 + jit;
    return s.camShiftEx * CAM_TOOTH + s.camFineEx * DEG + chain * 0.85 + jit * 0.8;
  }

  /**
   * Цепь ГРМ и натяжитель. Требуемый вылет плунжера растёт с вытяжкой цепи и падает с нагревом:
   * алюминиевые цилиндр и головка удлиняются сильнее стальной цепи (≈0.6 мм на прогретом моторе).
   *  · Автоматический: пружина выдвигает плунжер, храповик не даёт ему вернуться (люфт храповика
   *    ≈0.5 мм). Слабая пружина не прижимает башмак против рывков цепи на оборотах — цепь хлопает.
   *    Ход плунжера ≈7 мм: дальше вытянутую цепь натягивать нечем.
   *  · Ручной: вылет задаёт винт. Слабо — цепь провисает и хлещет (рассеяние фаз, стук, при большом
   *    провисе — перескок на зуб); туго — лишнее трение, вой и быстрый износ цепи, башмака и кулачков.
   *    Цепь, натянутая на холодную «в натяг», на горячем моторе натягивается ещё сильнее.
   */
  const TENS = { ext0: 2.5, travel: 8, backlash: 0.5, mmPerTurn: 0.8 };
  function updateChain(st, dt) {
    const ch = st.chain;
    const s = st.settings;
    const th = st.thermal;
    const P = st.wear.parts;
    const rpm = Math.abs(rpmOf(st));
    const stretch = P.chain.wear * 6;                                   // мм
    const thermal = 0.44 * (23e-6 - 11.5e-6) * 1000 * Math.max(0, 0.5 * (th.liner + th.head) - st.T0);
    const need = stretch - thermal;                                     // нужный ход плунжера сверх штатного
    ch.need = need;
    // Рывки ведомых звёздочек: момент кулачков растёт с оборотами и жёсткостью пружин клапанов.
    const sprK = (SPRING_TYPES[s.springs] || SPRING_TYPES.std).F;
    const Fdyn = 85 * sprK * Math.pow(rpm / 10000, 2) + 15;
    let slack, preload = 0;
    if (s.tensioner === "manual") {
      ch.ext = clamp(TENS.ext0 + (s.tensionerTurns - 2) * TENS.mmPerTurn, 0.5, TENS.travel);
      // Свободный ход ±0.3 мм — нормальный лёгкий провис, на него цепь не реагирует.
      const d = need - (ch.ext - TENS.ext0);
      slack = Math.max(0, d - 0.3);
      preload = Math.max(0, -d - 0.3);
      // Без пружины провисшая ветвь хлещет тем сильнее, чем выше обороты.
      slack *= 1 + 0.5 * Math.min(2, rpm / 8000);
    } else {
      const Fs = (TENSIONER_SPRINGS[s.tensionerSpring] || TENSIONER_SPRINGS.std) * (1 - 0.5 * P.tensioner.wear);
      // Пружина выдвигает плунжер (храповик держит), пока хватает хода.
      const target = clamp(TENS.ext0 + need, TENS.ext0, TENS.travel);
      if (ch.ext < target) ch.ext = Math.min(target, ch.ext + dt * 2);
      const over = Math.max(0, TENS.ext0 + need - TENS.travel);    // плунжер упёрся — дальше провис
      // Рывки сильнее пружины отжимают плунжер на люфт храповика.
      const push = clamp((Fdyn - Fs) / Fs, 0, 1.5);
      slack = over + TENS.backlash * push;
      // Остывший мотор (цилиндр короче), а храповик не пускает плунжер назад — небольшой перетяг.
      preload = Math.max(0, ch.ext - TENS.ext0 - need - TENS.backlash);
    }
    ch.slack = slack;
    ch.preload = preload;
    // Рассеяние фаз: провис × частота рывков.
    ch.jitAmp = slack > 0.05 ? (0.8 * slack * (0.4 + rpm / 9000)) * DEG : 0;
    ch.jit += ((ch.jitAmp ? ch.jitAmp * gauss() : 0) - ch.jit) * Math.min(1, dt * 40);
    // Перетяг: трение цепи по башмаку и в шарнирах, Н·м на коленвале.
    ch.fric = preload * 0.22 + slack * 0.03;
    if (rpm > 300) {
      // Стук провисшей цепи по успокоителю и картеру.
      if (st.sound && slack > 0.6) {
        ch.slapT -= dt * (rpm / 60) * Math.min(1, slack / 3);
        if (ch.slapT <= 0) { ch.slapT = 0.5 + Math.random(); st.sound.impulse(0, Math.min(3, 0.4 + slack * 0.5)); }
      }
      if (slack > 2) pushEvent(st, "Цепь ГРМ провисла и хлещет — натяните цепь (вкладка «ГРМ»)", "warn");
      if (preload > 1.6) pushEvent(st, "Цепь ГРМ перетянута: воет, греется и быстро изнашивается", "warn");
      // Перескок на зуб звёздочки распредвала: большой провис и рывок на оборотах.
      if (slack > 3.8 && ch.skip < 3) {
        const rate = (slack - 3.8) * 0.15 * Math.pow(rpm / 7000, 2);
        if (PhysicsRng.random() < rate * dt) {
          ch.skip += 1;
          pushFx(st, "chainSkip");
          if (st.sound) st.sound.impulse(4, 4);
          pushEvent(st, "Цепь ГРМ перескочила на зуб — фазы сбиты на 19°! Выставьте фазы по меткам", "danger");
        }
      }
    }
  }

  function valveLash(st, vt) {
    const th = st.thermal;
    const T0 = st.T0;
    const recession = st.wear.parts[vt.kind === "in" ? "valvesIn" : "valvesEx"].wear * 0.22e-3;
    const Tv = vt.kind === "in" ? th.inv : th.exv;
    const stemT = T0 + 0.35 * (Tv - T0);
    // Ti-клапан удлиняется, алюминиевая головка (постели — седло) растёт сильнее.
    const dTh = 8.6e-6 * 0.095 * (stemT - T0) - 23e-6 * 0.072 * (th.head - T0);
    const base = (vt.kind === "in" ? st.settings.lashIn : st.settings.lashEx) * 1e-3;
    return base - dTh - recession;
  }

  /** Динамика клапанов за шаг dt. Возвращает момент на коленвале от этой пары. */
  function stepValve(st, vt, dt, th0, omega, pPort, pCyl, xP0, xP1) {
    const shift = camShift(st, vt.kind);
    const camWear = st.wear.parts.cams.wear;
    // Цепь оборвана — распредвалы стоят там, где остановились; клапаны висят открытыми.
    const frozen = st.chain.frozen;
    const thc0 = frozen != null ? frozen : th0;
    const h0 = camLift(vt, thc0, shift, camWear);
    const dth = frozen != null ? 0 : omega * dt;
    const h1 = camLift(vt, thc0 + dth, shift, camWear);
    const springKey = vt.kind === "in" ? "springsIn" : "springsEx";
    const sw = st.wear.parts[springKey].wear;
    const sBroken = st.wear.parts[springKey].broken;
    const F0 = vt.F00 * (1 - 0.18 * sw) * (sBroken ? 0.12 : 1);   // лопнувшая пружина почти не держит
    const k = vt.k0 * (1 - 0.08 * sw) * (sBroken ? 0.3 : 1);
    const lash = vt.lashEff = valveLash(st, vt);
    const n = Math.max(1, Math.ceil(dt / 4e-6));
    const ds = dt / n;
    const dh = (h1 - h0) / dt;
    const Aface = (Math.PI / 4) * vt.Dv * vt.Dv;
    const fGas = (pPort - pCyl) * Aface * (vt.y < 0.6e-3 ? 1 : 0.35);
    let torqueSum = 0;
    let FcSum = 0;
    let impact = 0;
    let tick = 0;
    const cosA = Math.cos(vt.angle);
    let hitPiston = 0;
    for (let i = 0; i < n; i += 1) {
      const f = (i + 0.5) / n;
      const h = h0 + (h1 - h0) * f;
      const s = h - lash - vt.y;
      let F = -(F0 + k * vt.y) - vt.cg * vt.v + fGas;
      let Fc = 0;
      if (s > 0) {
        Fc = vt.kc * s + vt.cc * (dh - vt.v);
        if (Fc < 0) Fc = 0;
        if (vt.s <= 0) tick = Math.max(tick, Math.abs(dh - vt.v));
      }
      vt.s = s;
      F += Fc;
      if (vt.y < 0) {
        const Fs = -vt.ks * vt.y - vt.cs * vt.v;
        if (Fs > 0) F += Fs;
      }
      const yPrev = vt.y;
      vt.v += (F / vt.mass) * ds;
      vt.y += vt.v * ds;
      if (yPrev > 0 && vt.y <= 0 && vt.v < 0) impact = Math.max(impact, -vt.v);
      // Встреча с поршнем: зазор вдоль оси клапана.
      const xP = xP0 + (xP1 - xP0) * f;
      const gap = xP + vt.d0 - vt.y * cosA;
      if (gap < vt.gapMin) vt.gapMin = gap;
      if (gap < 0) {
        const pen = -gap;
        hitPiston = Math.max(hitPiston, pen);
        vt.y = (xP + vt.d0) / cosA;
        if (vt.v > 0) vt.v = 0;
      }
      Fc *= vt.n;
      FcSum += Fc;
      // Момент: кулачок давит на стакан — нагрузка на распредвал (dh/dθ коленвала).
      if (Math.abs(dth) > 1e-12) torqueSum += -Fc * ((h1 - h0) / dth);
    }
    vt.Fc = FcSum / n;
    vt.contact = vt.s > 0;
    vt.liftCam = Math.max(0, h1 - lash);
    vt.separated = !vt.contact && vt.y > 0.15e-3 && h1 > lash + 0.15e-3;
    if (vt.separated) vt.floatMax = Math.max(vt.floatMax, vt.y - (h1 - lash));
    // Трение кулачок–стакан: μ·F·r·(ω_р/ω_к).
    const fr = 0.055 * vt.Fc * vt.baseR * 0.5 * (omega >= 0 ? 1 : -1);
    vt.seatVel = impact;
    return { torque: torqueSum / n - fr, impact, tick, hitPiston };
  }

  /* ───────────── Сгорание ───────────── */
  function laminarFlameSpeed(phi, Tu, p, xr) {
    const ph = clamp(phi, 0.5, 1.7);
    const SL0 = 0.263 - 0.847 * (ph - 1.13) * (ph - 1.13);
    const a = 2.18 - 0.8 * (ph - 1);
    const b = -0.16 + 0.22 * (ph - 1);
    const dil = Math.max(0.05, 1 - 2.06 * Math.pow(Math.max(0, xr), 0.77));
    return Math.max(0.02, SL0) * Math.pow(Tu / 298, a) * Math.pow(Math.max(0.05, p / P_SEA), b) * dil;
  }

  function gauss() {
    let u = 0, v = 0;
    while (u === 0) u = PhysicsRng.random();
    while (v === 0) v = PhysicsRng.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }

  function startCombustion(st, preIgn) {
    const c = st.vols.cyl;
    const cb = st.comb;
    const mg = c.a + c.f + c.b;
    const phi = c.a > 1e-12 ? ((c.f + 0.6 * c.l) / c.a) * AFR_ST : 0;
    const xr = mg > 0 ? c.b / mg : 1;
    cb.phi = phi;
    cb.xr = xr;
    cb.sparkFlash = 1;
    const rpm = Math.abs(rpmOf(st));
    // Пределы воспламенения: на бедной смеси и с большим остатком газов — пропуски.
    const lean = 0.58 + 0.9 * Math.max(0, xr - 0.15);
    const rich = 2.0 - 1.2 * Math.max(0, xr - 0.18);
    let pMis = 0;
    if (phi < lean) pMis = 1;
    else if (phi < lean + 0.12) pMis = (lean + 0.12 - phi) / 0.12;
    if (phi > rich) pMis = 1;
    else if (phi > rich - 0.25) pMis = Math.max(pMis, (phi - (rich - 0.25)) / 0.25);
    // Предел разбавления: 4-клапанная шатровая камера с центральной свечой и сильным вихрем
    // (tumble) держит до ~35% остаточных газов без заметных пропусков; дальше — всё чаще.
    if (xr > 0.5) pMis = 1;
    else if (xr > 0.36) pMis = Math.max(pMis, (xr - 0.36) / 0.14);
    if (c.T < 400 && rpm < 100) pMis = 1;
    if (PhysicsRng.random() < pMis) {
      cb.misfire = true;
      st.cyc.misfire = true;
      return;
    }
    cb.misfire = false;
    const SL = laminarFlameSpeed(phi, c.T, c.p, xr);
    const Sp = (2 * SPEC.stroke * rpm) / 60;
    const uT = 0.75 * Sp + 0.4;
    let dur = 0.0161 / (SL + 1.05 * uT);
    const sigma = 0.05 + 0.5 * Math.max(0, xr - 0.12) + 0.45 * Math.max(0, 0.9 - phi) + 0.2 * Math.max(0, phi - 1.3);
    dur *= Math.exp(sigma * gauss());
    cb.active = true;
    cb.pre = Boolean(preIgn);
    cb.t = 0;
    cb.dur = clamp(dur, 2e-4, 0.03);
    // Развитие очага от искры до заметного тепловыделения (≈¼ длительности, дольше на бедной).
    cb.delay = cb.dur * (0.25 + 0.4 * Math.max(0, 0.95 - phi)) * Math.exp(0.5 * sigma * gauss());
    cb.xb = 0;
    // Заряд на момент искры: от него считается выгорание (капли, испарившиеся позже, не горят).
    cb.f0 = c.f; cb.a0 = c.a;
    cb.phiBurn = c.a > 1e-12 ? (c.f / c.a) * AFR_ST : 0;
    cb.Tu = c.T;
    cb.pS = c.p;
    cb.I = 0;
    cb.knocked = false;
    cb.knockBoost = 1;
    st.woschniRef = { p: c.p, V: c.V, T: c.T };
    st.cyc.fired = true;
  }

  function stepCombustion(st, dt) {
    const cb = st.comb;
    const c = st.vols.cyl;
    if (!cb.active) return 0;
    if (cb.delay > 0) {
      cb.delay -= dt;
      cb.pPrev = c.p;
      cb.Tu = c.T;
      return 0;
    }
    cb.t += dt;
    // Несгоревшая часть сжимается фронтом пламени адиабатически.
    cb.Tu = cb.Tu * Math.pow(Math.max(1e-3, c.p) / Math.max(1e-3, cb.pPrev || c.p), 0.26);
    cb.pPrev = c.p;
    // Детонация: Ливенгуд — Ву, задержка самовоспламенения по Дуо — Эйзату.
    if (cb.xb < 0.97 && !cb.knocked) {
      const ON = st.settings.octane;
      const tau = 1.8 * 0.01869 * Math.pow(ON / 100, 3.4107) * Math.pow(Math.max(0.1, c.p / P_SEA), -1.7) * Math.exp(3800 / cb.Tu);
      cb.I += dt / tau;
      if (cb.I > st.cyc.kI) st.cyc.kI = cb.I;
      if (cb.I >= 1 && cb.xb > 0.05) {
        cb.knocked = true;
        cb.knockI = (1 - cb.xb) * (c.p / 1e6);
        st.cyc.knock = Math.max(st.cyc.knock, cb.knockI);
        if (st.sound) st.sound.impulse(2, Math.min(6, cb.knockI * 1.2));
        cb.knockBoost = 1 + 4 * (1 - cb.xb);
        // Остаток смеси сгорает почти мгновенно.
        cb.dur = Math.min(cb.dur, cb.t / Math.max(0.3, Math.cbrt(-Math.log(Math.max(1e-6, 1 - cb.xb)) / 6.9)) * 0.9);
        cb.t = Math.max(cb.t, cb.dur * 0.98);
      }
    }
    const tau = cb.t / cb.dur;
    const xbNew = tau >= 1.6 ? 1 : 1 - Math.exp(-6.9 * tau * tau * tau);
    const xbOld = cb.xb;
    const frac = cb.xb < 1 ? Math.min(1, (xbNew - cb.xb) / (1 - cb.xb)) : 1;
    cb.xb = xbNew;
    let Q = 0;
    if (frac > 0) {
      const phi = cb.phiBurn;
      // Бедная смесь: сгорает всё топливо (η_сг ≈ 0.97 — HC из щелей и пристеночного слоя).
      // Богатая: кислорода хватает не на всё — тепловыделение на кг ВОЗДУХА почти постоянно
      // (g(φ): +2% при φ 1.15, максимум ≈+2.5% около 1.2, дальше падает). Недоокисленная часть
      // (CO, H₂) уходит в продукты — её энергия теряется (в остаточных газах как «бензин» она
      // не считается: иначе на сбросе газа, где остатка 35–40%, смесь богатела бы сама собой).
      const ETA_C = 0.97;
      const dxb = Math.max(0, xbNew - xbOld);
      const df = Math.min(c.f, cb.f0 * dxb);
      if (df > 0) {
        let da, Qfull;
        if (phi <= 1) {
          da = Math.min(c.a, df * AFR_ST);
          Qfull = df * LHV;
        } else {
          const x = phi - 1;
          const gph = Math.max(0.6, 1 + 0.25 * x - 0.6 * x * x);
          da = Math.min(c.a, cb.a0 * dxb);
          Qfull = Math.min(df * LHV, (da / AFR_ST) * LHV * gph);
        }
        Q = Qfull * ETA_C;
        c.f -= df;
        c.a -= da;
        c.b += df + da;
        c.U += Q;
        // Богатая смесь (λ < ≈0.82): кислорода не хватает — сажа и CO, чёрный дым из глушителя.
        if (phi > 1.22) c.s += df * 0.25 * clamp((phi - 1.22) / 0.45, 0, 1);
        st.cyc.fuelBurn = (st.cyc.fuelBurn || 0) + df;
      }
    }
    if (cb.xb >= 0.999 || cb.t > 0.06) cb.active = false;
    return Q;
  }

  /** Догорание в выпуске: тепловой взрыв смеси пропущенного цикла с горячим газом. */
  function afterburn(st, v, dt, Twall) {
    if (v.f < 1e-9 || v.a < 1e-9) return 0;
    const Teff = Math.max(v.T, 0.75 * v.T + 0.25 * Twall);
    const rate = 4e7 * Math.exp(-17500 / Teff);
    if (rate * dt < 1e-6) return 0;
    const burnable = Math.min(v.f, v.a / AFR_ST);
    const df = burnable * Math.min(0.6, rate * dt);
    if (df <= 0) return 0;
    const Q = df * LHV * 0.95;
    v.f -= df;
    v.a -= df * AFR_ST;
    v.b += df * (1 + AFR_ST);
    v.U += Q;
    return Q;
  }

  /** Воспламенение кармана смеси в коллекторе и глушителе: сгорает почти всё, на что хватает воздуха. */
  function exhaustPop(st, Tpipe) {
    const P = st.pex;
    let fuel = 0;
    for (let i = P.kFlange; i < P.n; i += 1) fuel += Math.min(P.rf[i], P.ra[i] / AFR_ST) * P.Vc[i];
    if (fuel < 3e-6) return 0;
    const pIgn = clamp((Tpipe - 420) / 400, 0.05, 0.5) * clamp(fuel / 1.2e-5, 0.3, 1);
    if (PhysicsRng.random() > pIgn) return 0;
    let Q = 0;
    for (let i = P.kFlange; i < P.n; i += 1) {
      const df = Math.min(P.rf[i], P.ra[i] / AFR_ST) * 0.85;
      if (!(df > 0)) continue;
      P.rf[i] -= df; P.ra[i] -= df * AFR_ST;
      P.E[i] += df * LHV * 0.9;
      Q += df * LHV * 0.9 * P.Vc[i];
    }
    st.pops = (st.pops || 0) + 1;
    return Q;
  }

  /* ───────────── Теплообмен ───────────── */
  // Множитель Вошни: шатровая камера с тумблом и плоским куполом поршня — теплоотдача не ниже
  // корреляции (у ранней версии было 0.85 — в стенки уходило вдвое меньше тепла, чем у реальных моторов).
  const WOSCHNI_K = 1.25;
  function woschniH(st, c, rpm, gasExchange, burning) {
    const Sp = (2 * SPEC.stroke * Math.abs(rpm)) / 60;
    let w = (gasExchange ? 6.18 : 2.28) * Sp;
    if (burning || (st.comb.xb > 0 && !gasExchange)) {
      const ref = st.woschniRef;
      const pm = ref.p * Math.pow(ref.V / c.V, 1.32);
      w += 3.24e-3 * ((SPEC.Vd * ref.T) / (ref.p * ref.V)) * Math.max(0, c.p - pm);
    }
    w = Math.max(0.6, w);
    return WOSCHNI_K * 3.26 * Math.pow(SPEC.bore, -0.2) * Math.pow(c.p / 1000, 0.8) * Math.pow(c.T, -0.55) * Math.pow(w, 0.8);
  }

  function portH(md, D) {
    const G = Math.abs(md) / ((Math.PI / 4) * D * D);
    return 18 + 15 * Math.pow(G, 0.8);
  }

  function wallExchange(v, h, A, Tw, dt) {
    let q = h * A * (v.T - Tw) * dt;
    const cap = 0.4 * Math.abs(v.U);
    if (q > cap) q = cap; else if (q < -cap) q = -cap;
    v.U -= q;
    return q;
  }

  /* ───────────── Главный подшаг ───────────── */
  function physicsStep(st, dt) {
    const V = st.vols;
    const c = V.cyl;
    const s = st.settings;
    const th = st.thermal;
    const omega = st.omega;
    const rpm = rpmOf(st);
    const th0 = st.th;
    const th1 = th0 + omega * dt;
    const xP0 = pistonX(th0), xP1 = pistonX(th1);
    const Vnew = SPEC.Vc + SPEC.Ap * xP1;

    // 1. Клапаны.
    const rin = stepValve(st, st.vin, dt, th0, omega, V.ip.p, c.p, xP0, xP1);
    const rex = stepValve(st, st.vex, dt, th0, omega, V.ep.p, c.p, xP0, xP1);
    let torqueCam = rin.torque + rex.torque;
    if (st.sound) {
      const seat = rin.impact + rex.impact;
      if (seat > 0) st.sound.impulse(0, Math.min(4, seat * 1.4));
      const tick = rin.tick + rex.tick;
      if (tick > 0.05) st.sound.impulse(0, Math.min(4, tick * 0.9));
    }
    for (const [vt, r] of [[st.vin, rin], [st.vex, rex]]) {
      if (r.hitPiston > 0) {
        const vel = Math.abs(pistonDxDth(th0) * omega) + Math.abs(vt.v);
        const bend = r.hitPiston * 1000 * 0.4 + Math.max(0, vel - 1.5) * 0.08;
        if (bend > 0.02) {
          vt.bent = Math.min(2.5, vt.bent + bend);
          if (!breakPart(st, vt.kind === "in" ? "valvesIn" : "valvesEx", "встретились с поршнем — тарелки погнуты", "valveHit", { side: vt.kind })) {
            pushFx(st, "valveHit", { side: vt.kind });
          }
        } else pushFx(st, "valveTouch", { side: vt.kind });
        if (st.sound) st.sound.impulse(4, Math.min(8, 1 + vel));
      }
    }
    // Декомпрессор: грузик на звёздочке выпускного вала, пока обороты малы.
    const dc = st.decomp;
    // Грузик отпускает рычажок чуть выше оборотов прокрутки стартером (≈350–450): первые же вспышки
    // его выключают, иначе слабые первые циклы стравливаются в выпуск.
    const dcTarget = s.decompressor && Math.abs(rpm) < 550 ? 1 : 0;
    dc.w += (dcTarget - dc.w) * Math.min(1, dt * 30);
    const thc = ((th0 % (4 * Math.PI)) + 4 * Math.PI) % (4 * Math.PI);
    const win = thc > 610 * DEG && thc < 705 * DEG ? Math.sin(((thc - 610 * DEG) / (95 * DEG)) * Math.PI) : 0;
    dc.lift = dc.w * win * 0.45e-3;

    // 2. Потоки: трубы впуска и выпуска (1D), щели клапанов и золотника.
    const FPp = root.FourStrokePipe;
    const pin = st.pin, pex = st.pex;
    const A_th = throttleArea(st);
    const leakIn = st.vin.bent > 0 ? st.vin.bent * 1e-3 * Math.PI * st.vin.Dv * 0.3 : 0;
    const leakEx = (st.vex.bent > 0 ? st.vex.bent * 1e-3 * Math.PI * st.vex.Dv * 0.3 : 0) + st.vex.burnt * 6e-6;
    const A_in = valveFlowArea(st.vin, st.vin.y) + leakIn;
    const A_ex = valveFlowArea(st.vex, st.vex.y) + leakEx + (dc.lift > 0 ? 0.4 * Math.PI * st.vex.Dv * dc.lift : 0);
    pin.restr[pin.kSlide] = A_th;
    pin.right.At = A_in;
    pex.left.At = A_ex;
    const amb = { p: st.P0, T: st.T0 };
    const ringW = st.wear.parts.rings.wear;
    // Прорыв газов: кольца, пробитая прокладка головки, прогоревшее днище поршня.
    const Pw = st.wear.parts;
    const aBlow = 1.2e-7 * (1 + 6 * ringW * ringW) + (Pw.gasket.broken ? 9e-6 : Pw.gasket.damage * 4e-7) + (Pw.rings.broken && Pw.rings.cause.includes("днище") ? 2.5e-5 : 0);
    const mBlow = orificeFlow(aBlow, c, V.atm, dt);
    const stepIn = FPp.step(pin, dt, amb);
    const stepEx = FPp.step(pex, dt, amb);
    if (stepIn) applyJunction(pin.right);
    if (stepEx) applyJunction(pex.left);
    // Расходы (средние за последний шаг трубы): + к мотору на впуске, + из цилиндра на выпуске.
    const mAir = pin.faceMd[0];
    const mTh = pin.faceMd[pin.kSlide];
    const mIn = pin.faceMd[pin.n];
    const mEx = pex.faceMd[0];
    const mTail = pex.faceMd[pex.n];
    const tr = (md, a, b) => { if (md > 0) transfer(a, b, md * dt); else if (md < 0) transfer(b, a, -md * dt); };
    tr(mBlow, c, V.atm);
    // Перенесённая масса за кадр — по ней частицы рисования едут через границы объёмов (fs-particles.js).
    {
      const A = st.acc;
      A.th += pin.faceAcc[pin.kSlide]; A.in += pin.faceAcc[pin.n]; A.ex += pex.faceAcc[0];
      A.tail += pex.faceAcc[pex.n]; A.sim += dt;
      for (const lk of st.links) { lk.acc = (lk.acc || 0) + lk.pipe.faceAcc[lk.k]; lk.md = lk.pipe.faceMd[lk.k]; }
      pin.faceAcc.fill(0);
      pex.faceAcc.fill(0);
    }

    // 4. Топливо: карбюратор (распылитель, канал ХХ, подсос, насос), плёнка, испарение капель.
    st.ecu.map += (FPp.cellP(pin, pin.n - 1) - st.ecu.map) * Math.min(1, dt / 0.04);
    {
      const dm = stepCarb(st, dt, mTh);
      if (st.totals) { st.totals.air += mTh * dt; st.totals.fuel += Math.max(0, dm); }
      if (dm > 0) {
        // Часть капель оседает на стенках патрубка и канала (тем больше, чем холоднее стенки).
        const Tw = 0.5 * th.head + 0.5 * th.liner;
        const X = clamp(0.1 + 0.0025 * (360 - Tw), 0.08, 0.4);
        st.film += dm * X;
        // Бензин, вытянутый обратным потоком, уходит к раструбу (облако stand-off): 1D-труба сама
        // унесёт его наружу или вернёт следующим прямым потоком.
        FPp.addMass(pin, mTh < 0 ? Math.max(0, pin.kSlide - 2) : pin.kSlide, 2, dm * (1 - X), st.T0);
        st.cyc.fuel += dm;
      }
    }
    if (st.film > 0) {
      const Tw = 0.55 * th.head + 0.45 * th.liner;
      const tauF = 0.12 * Math.exp(3500 * (1 / Tw - 1 / 360));
      const evap = st.film * Math.min(1, dt / tauF);
      const strip = st.film * Math.min(1, dt * 25 * Math.min(2, Math.abs(st.flowVis.valveInRaw || 0) / 0.03));
      st.film -= evap + strip;
      FPp.addMass(pin, pin.n - 2, 1, evap, Tw);
      FPp.addMass(pin, pin.n - 1, 2, strip, Tw);
    }
    for (const v of V.list) {
      if (v.l > 1e-12) {
        const tauE = (v === c ? 0.5 : 1) * 0.004 * Math.exp(2600 * (1 / Math.max(200, v.T) - 1 / 350));
        const dl = v.l * Math.min(1, dt / tauE);
        v.l -= dl;
        v.f += dl;
      }
    }

    // 5. Цилиндр: работа, сгорание, теплообмен.
    const pW = c.p;
    c.U -= pW * (Vnew - c.V);
    c.V = Vnew;
    const qComb = stepCombustion(st, dt);
    const gasEx = st.vin.y > 0.3e-3 || st.vex.y > 0.3e-3;
    const hCyl = woschniH(st, c, rpm, gasEx, st.comb.active) * (st.comb.knockBoost || 1);
    if (st.comb.knockBoost > 1) st.comb.knockBoost = 1 + (st.comb.knockBoost - 1) * Math.exp(-dt / 0.004);
    const Ap = SPEC.Ap;
    const Aexv = 2 * (Math.PI / 4) * 0.025 * 0.025;
    const Ainv = 2 * (Math.PI / 4) * 0.031 * 0.031;
    const Ahead = 1.28 * Ap - Aexv - Ainv;
    const Aliner = Math.PI * SPEC.bore * (xP1 + 0.002);
    {
      const hA = hCyl * dt;
      let qH = hA * Ahead * (c.T - th.head);
      let qC = hA * 1.08 * Ap * (c.T - th.crown);
      let qL = hA * Aliner * (c.T - th.liner);
      let qE = hA * Aexv * (c.T - th.exv);
      let qI = hA * Ainv * (c.T - th.inv);
      let sum = qH + qC + qL + qE + qI;
      const cap = 0.4 * c.U;
      if (Math.abs(sum) > cap) {
        const k = cap / Math.abs(sum);
        qH *= k; qC *= k; qL *= k; qE *= k; qI *= k; sum *= k;
      }
      c.U -= sum;
      th.q.head += qH; th.q.crown += qC; th.q.liner += qL; th.q.exv += qE; th.q.inv += qI;
    }
    // Выпускная система: догорание в трубе и глушителе (теплообмен каналов и коллектора — в трубах).
    // Догорание в трубе — на шагах трубы (за время, прошедшее с прошлого шага).
    let [qAfter, qTail] = stepEx ? pipeAfterburn(st, pex, pex.lastDt) : [0, 0];
    // Отстрел: несгоревшая смесь пропущенного цикла (или переобогащённый заряд с подсосом воздуха)
    // лежит в трубе «карманом»; горячий выхлоп следующего рабочего цикла при открытии выпуска её поджигает.
    {
      const exOpen = st.vex.y > 0.1e-3;
      if (exOpen && !st.exWasOpen && c.T > 1100) {
        const qp = exhaustPop(st, th.hdr);
        if (qp > 0 && st.sound) st.sound.impulse(5, qp);         // хлопок: энергия кармана, Дж
        qAfter += qp;
        qTail += qp;
      }
      st.exWasOpen = exOpen;
    }
    st.flowVis.popJ = (st.flowVis.popJ || 0) + qTail;
    if (qAfter > 0 && st.sound) st.sound.impulse(1, Math.min(3, (qAfter / dt) / 4e5));

    // 6. Состояния.
    for (const v of V.list) updateVol(v);

    // Детекция закрытия впуска — запертый заряд (сводки) и Вошни.
    if (st.vin.y > 0.5e-3) st.ivcSeen = true;
    else if (st.ivcSeen && st.vin.y <= 0) {
      st.ivcSeen = false;
      const mg = c.a + c.f + c.b;
      st.cyc.trappedAir = c.a;
      st.cyc.residual = mg > 0 ? c.b / mg : 0;
      st.woschniRef = { p: c.p, V: c.V, T: c.T };
    }

    // 7. Моменты и коленвал.
    const torqueGas = (c.p - st.P0) * SPEC.Ap * pistonDxDth(th0);
    {
      // Нагрузка на нижнюю головку: газ минус инерция поршневой группы (по оси цилиндра) плюс
      // центробежная сила вращающейся части шатуна (по кривошипу).
      const Fa = (c.p - st.P0) * SPEC.Ap - SPEC.recipMass * omega * omega * pistonD2xDth2(th0);
      const Fr = BIG_END.mRot * omega * omega * SPEC.r;
      const F = Math.sqrt(Math.max(0, Fa * Fa + Fr * Fr + 2 * Fa * Fr * Math.cos(th0)));
      const be = st.bigEnd;
      const w = Math.abs(omega) * dt;
      be.F3 += F * F * F * w; be.Fsum += F * w; be.n += w;
    }
    const torqueInertia = -SPEC.recipMass * omega * omega * pistonD2xDth2(th0) * pistonDxDth(th0);
    const oil = st.oil;
    const muRef = oilViscosity(s.oilType, 373, 1);
    const muRatio = Math.max(0.5, oil.mu / muRef);
    const Sp = (2 * SPEC.stroke * Math.abs(rpm)) / 60;
    const bearingW = st.wear.parts.bigEnd.wear;
    const fmepMech = (0.32 + 0.045 * Sp + 0.0018 * Sp * Sp) * 1e5 * Math.pow(muRatio, 0.2)
      + (0.5 * oil.starve) * 1e5 + bearingW * bearingW * 0.6e5 + ringW * 0.15e5;
    const torqueFric = (fmepMech * SPEC.Vd) / (4 * Math.PI) + (oil.q * oil.p) / 0.55 / Math.max(20, Math.abs(omega)) + st.chain.fric;
    let torqueDrive = torqueGas + torqueInertia + torqueCam;
    let Jextra = 0;
    // Электростартер / кик.
    const stt = st.starter;
    if (stt.on) {
      const ratio = 33;
      const Ke = 0.0092, Rm = 0.075, Jm = 1.6e-5;
      // Обгонная муфта: мотор ведёт вал, пока его скорость не ниже скорости вала (через редуктор)
      // и он ещё даёт момент; заведшийся мотор обгоняет стартер, и тот раскручивается вхолостую.
      const coupled = stt.wm >= omega * ratio - 1;
      const wm = coupled ? Math.max(0, omega * ratio) : stt.wm;
      const Vb = (12.4 + 1.0 * stt.soc) - 0.028 * stt.I;
      const I = Math.max(0, (Vb - Ke * wm) / Rm);
      stt.I += (I - stt.I) * Math.min(1, dt / 0.002);
      stt.V = Vb;
      const Tm = Ke * stt.I - 0.004;
      if (coupled && Tm > 0) {
        stt.wm = wm;
        torqueDrive += Tm * ratio * 0.82;
        Jextra += Jm * ratio * ratio;
      } else {
        stt.wm = Math.max(0, wm + (Tm / Jm) * dt);
        if (stt.wm < omega * ratio) stt.wm = Math.min(stt.wm, omega * ratio - 1.5);
      }
      stt.soc = Math.max(0, stt.soc - (stt.I * dt) / (2.4 * 3600));
    } else {
      stt.I *= Math.exp(-dt / 0.002);
      stt.wm *= Math.exp(-dt / 0.15);
      if (Math.abs(rpm) > 2000) stt.soc = Math.min(1, stt.soc + dt / (3600 * 0.8));
    }
    if (st.kickTorqueFn) torqueDrive += st.kickTorqueFn(dt, omega);
    if (st.kick.active) {
      const kk = st.kick;
      kk.t += dt;
      const turned = (st.revTotal - kk.rev0) / TAU;
      if (turned > 1.7 || kk.t > 0.6) kk.active = false;
      else torqueDrive += Math.min(32, 1100 / Math.max(5, omega));
    }
    const J = SPEC.crankInertia + Jextra;
    let newOmega = drivetrainStep(st, dt, omega, torqueDrive, torqueFric, J);
    if (st.seized) newOmega = 0;
    if (st.fixedOmega != null) newOmega = st.fixedOmega;
    st.omega = newOmega;
    const dTh = newOmega * dt;
    st.th = th0 + dTh;
    st.revTotal += dTh;
    st.time += dt;

    // Работа цикла и мощность.
    const cyc = st.cyc;
    cyc.work += (c.p - st.P0) * (Vnew - (SPEC.Vc + SPEC.Ap * xP0));
    cyc.brakeWork += (torqueGas + torqueCam - torqueFric) * dTh;
    if (st.totals) {
      const tot = st.totals;
      tot.brakeWork += (torqueGas + torqueCam - torqueFric) * dTh;
      tot.indicatedWork += torqueGas * dTh;
      tot.angle += dTh;
      tot.time += dt;
    }
    cyc.time += dt;
    if (c.p > cyc.pmax) { cyc.pmax = c.p; cyc.thPmax = thc; }
    oil.pumpAngle += dTh * 0.5;

    // Флаги для звука и рисования.
    const fv = st.flowVis;
    fv.valveInRaw = mIn;
    const rhoAmb = st.P0 / (R_A * st.T0);
    fv.intake = mAir; fv.throttle = mTh; fv.valveIn = mIn; fv.valveEx = mEx; fv.tail = mTail;

    // 8. События цикла (искра, ВМТ).
    cycleEvents(st, th0, st.th);

    // Звук: срез глушителя, раструб, струя под дросселем, давление в цилиндре.
    if (st.sound) {
      const ks = 1 - Math.exp(-TAU * 4500 * dt);
      const sm = st.soundSm;
      const rhoOut = Math.max(0.05, pex.rho[pex.n - 1]);
      sm.a += (mTail / rhoOut - sm.a) * ks;
      sm.b += (sm.a - sm.b) * ks;
      const uTh = A_th > 0 ? Math.min(340, Math.abs(mTh) / (rhoAmb * A_th)) : 0;
      const scrape = oil.starve > 0.3 ? oil.starve * Sp * 0.5 : 0;
      st.sound.step(dt, sm.b, -mAir / rhoAmb, uTh * 0.6, c.p - st.P0, scrape);
      if (st.sound.setStarter) st.sound.setStarter(stt.wm / TAU, stt.I, stt.on ? clamp(stt.I / 120, 0, 1.2) : 0);
    }
  }

  /* Трансмиссия: сцепление (трение/сцепка), 5 передач, мотоцикл. */
  function drivetrainStep(st, dt, omega, Tdrive, Tfric, J) {
    const d = st.dt;
    const g = d.gear;
    const e = d.e; // 0 — выжато, 1 — отпущено
    const clutchW = st.wear.parts.clutch.wear;
    const Tcap = 95 * e * e * (1 - 0.5 * clutchW);
    const M = 106 + st.settings.riderMass + 4.5;
    const rw = GEARBOX.wheelR;
    const v = d.v;
    const Fres = 0.035 * M * 9.81 * Math.sign(v) * Math.min(1, Math.abs(v) / 0.3) + 0.5 * 1.2 * 0.72 * v * Math.abs(v)
      + st.inputs.brake * 0.95 * M * 9.81 * Math.sign(v) * Math.min(1, Math.abs(v) / 0.5);
    const friction = (w, T) => {
      // Трение гасит вращение до нуля, но не раскручивает назад.
      if (w > 0) return Math.max(0, w - (T / J) * dt);
      if (w < 0) return Math.min(0, w + (T / J) * dt);
      return 0;
    };
    if (g === 0 || Tcap < 0.05) {
      d.locked = false;
      d.clutchSlip = 0;
      d.v = v - (Fres / M) * dt;
      if (Math.abs(d.v) < 0.05 && Math.abs(Fres) < 1e-3) d.v = 0;
      if (v > 0 && d.v < 0) d.v = 0;
      return Math.max(0, friction(omega + (Tdrive / J) * dt, Tfric));
    }
    const i = GEARBOX.primary * GEARBOX.gears[g] * GEARBOX.final;
    const wc = (v / rw) * i;
    const Jb = (M * rw * rw) / (i * i);
    const Tres = (Fres * rw) / i;
    if (d.locked) {
      const fr = omega > 0 ? Tfric : 0;
      const alpha = (Tdrive - fr - Tres) / (J + Jb);
      const Tneed = Tdrive - fr - J * alpha;
      if (Math.abs(Tneed) <= Tcap) {
        let w = omega + alpha * dt;
        if (w < 0) w = 0;
        d.v = (w / i) * rw;
        d.clutchSlip = 0;
        return w;
      }
      d.locked = false;
    }
    const slip = omega - wc;
    const Tcl = Tcap * Math.sign(slip);
    let w = friction(omega + ((Tdrive - Tcl) / J) * dt, Tfric);
    if (w < 0) w = 0;
    d.v = v + ((Tcl * i) / rw - Fres) / M * dt;
    if (v >= 0 && d.v < 0 && Tcl <= 0) d.v = 0;
    const wc2 = (d.v / rw) * i;
    if (Math.sign(w - wc2) !== Math.sign(slip) || Math.abs(w - wc2) < 0.5) {
      d.locked = true;
      const wl = (J * w + Jb * wc2) / (J + Jb);
      w = wl;
      d.v = (wl / i) * rw;
    }
    d.clutchSlip = Math.abs(slip) * Tcap;
    return w;
  }

  /* ───────────── Коммутатор (зажигание), события ───────────── */
  // Заводская карта опережения (° до ВМТ) по оборотам: [об/мин, полный газ, частичный]
  const IGN_BASE = [
    [0, 8, 8], [1000, 10, 10], [1600, 11, 11], [2000, 12, 13], [3000, 19, 21], [4000, 25, 30], [5000, 28, 35],
    // На пике наполнения (настройка впуска и выпуска, 8–10 тыс.) опережение на полном газу
    // убрано на 2–3°: заряд плотнее всего, при 13.8:1 там ближе всего к детонации.
    [6000, 28, 37], [7000, 28, 38], [8000, 27.5, 39], [9000, 29, 40], [10000, 32, 40],
    [11000, 34, 40], [12000, 34.5, 40], [13000, 35, 40], [14000, 34, 39], [16000, 33, 38],
  ];
  function tableLookup(tab, rpm, tps) {
    let i = 0;
    while (i < tab.length - 2 && rpm > tab[i + 1][0]) i += 1;
    const a = tab[i], b = tab[i + 1];
    const t = clamp((rpm - a[0]) / (b[0] - a[0]), 0, 1);
    const wot = lerp(a[1], b[1], t);
    const part = lerp(a[2], b[2], t);
    const load = clamp((tps - 0.15) / 0.55, 0, 1);
    return lerp(part, wot, load);
  }

  /** Сетка 3×3 как в Yamaha Power Tuner: строки — газ (мало/средне/много), столбцы — обороты. */
  function trimLookup(grid, rpm, tps) {
    const rr = clamp(rpm / 6500 - 0.3, 0, 2);   // 2000 → 0, 8500 → 1, 15000 → 2
    const tt = clamp(tps * 2, 0, 2);
    const ri = Math.min(1, Math.floor(rr)), ti = Math.min(1, Math.floor(tt));
    const fr = rr - ri, ft = tt - ti;
    const g = (a, b) => grid[a][b];
    return lerp(lerp(g(ti, ri), g(ti, ri + 1), fr), lerp(g(ti + 1, ri), g(ti + 1, ri + 1), fr), ft);
  }

  function getAdvanceDeg(st, rpm) {
    const base = tableLookup(IGN_BASE, Math.abs(rpm), st.tps);
    return base + trimLookup(st.settings.ignTrim, Math.abs(rpm), st.tps);
  }

  function crossed(a, b, target) {
    // Пересечение угла target (в цикле 0..4π) на отрезке [a, b) суммарного угла.
    const P = 4 * Math.PI;
    const k = Math.floor((b - target) / P);
    const t = target + k * P;
    return t > a && t <= b;
  }

  function cycleEvents(st, a, b) {
    if (b <= a) return;
    const rpm = Math.abs(rpmOf(st));
    const s = st.settings;
    const ecu = st.ecu;
    const powered = rpm > 120 || st.starter.on;
    const limiter = s.revLimiterOn && rpm > s.revLimit;
    // Коммутатор (CDI): отсечка по оборотам и кнопкой глушения — только искра, смесь из
    // карбюратора продолжает идти (несгоревшая улетает в выпуск).
    ecu.cut = limiter || st.inputs.kill || !powered;
    // Искра.
    const adv = getAdvanceDeg(st, rpm);
    ecu.adv = adv;
    const sparkTh = 4 * Math.PI - adv * DEG;
    if (crossed(a, b, sparkTh)) {
      const plug = st.wear.parts.plug;
      // Свеча в нагаре: ток утекает по изолятору мимо зазора — искра слабее, на залитой её нет.
      const plugMiss = plug.broken ? 1 : Math.pow(plug.damage, 2) * 0.7 + Math.max(0, plug.wear - 0.6) * 0.5;
      const cut = limiter || st.inputs.kill || !powered || rpm < 60;
      if (!cut && !st.comb.active) {
        if (PhysicsRng.random() < plugMiss) { st.cyc.misfire = true; } else startCombustion(st, false);
      }
      st.cyc.adv = adv;
    }
    // Калильное зажигание: горячий выпускной клапан или днище поршня.
    if (!st.comb.active && crossed(a, b, 4 * Math.PI - (adv + 25) * DEG)) {
      const th = st.thermal;
      const hot = Math.max((th.exv - 1080) / 120, (th.crown - 610) / 60);
      if (hot > 0 && PhysicsRng.random() < clamp(hot, 0, 0.9)) {
        startCombustion(st, true);
        pushEvent(st, "Калильное зажигание — смесь вспыхнула до искры", "warn");
      }
    }
    // ВМТ рабочего хода — итоги цикла.
    if (crossed(a, b, 0)) finishCycle(st);
    // Запись диаграмм.
    recordDiagrams(st);
  }

  function recordDiagrams(st) {
    const th = ((st.th % (4 * Math.PI)) + 4 * Math.PI) % (4 * Math.PI);
    const idx = Math.min(719, Math.floor(th / DEG));
    const r = st.rec;
    if (idx !== r.idx) {
      const c = st.vols.cyl;
      // заполняем пропущенные градусы
      let i = (r.idx + 1) % 720;
      let guard = 0;
      while (guard < 720) {
        r.pv[0][i] = c.V; r.pv[1][i] = c.p;
        r.lift[0][i] = Math.max(0, st.vin.y); r.lift[1][i] = Math.max(0, st.vex.y);
        if (i === idx) break;
        i = (i + 1) % 720;
        guard += 1;
      }
      r.idx = idx;
    }
  }

  function finishCycle(st) {
    const cyc = st.cyc;
    const res = st.last;
    const t = cyc.time;
    if (t > 0) {
      res.imep = cyc.work / SPEC.Vd;
      res.powerW = cyc.brakeWork / t;
      res.torque = cyc.brakeWork / (4 * Math.PI);
      res.bmep = (cyc.brakeWork) / SPEC.Vd;
      res.rpm = 120 / t;
    }
    const rhoA = st.P0 / (R_A * st.T0);
    res.trappedAir = cyc.trappedAir || 0;
    res.ve = res.trappedAir / (rhoA * SPEC.Vd);
    res.fuel = cyc.fuel;
    res.afr = cyc.fuel > 1e-9 ? res.trappedAir / cyc.fuel : 0;
    res.lambda = st.comb.phi > 0 ? 1 / st.comb.phi : 0;
    res.pmax = cyc.pmax;
    res.thPmax = cyc.thPmax / DEG;
    res.knock = cyc.knock;
    res.kI = cyc.kI;
    res.misfire = cyc.misfire || !cyc.fired;
    res.residual = cyc.residual || 0;
    res.burnDeg = st.comb.dur * Math.abs(st.omega) / DEG;
    res.adv = cyc.adv || 0;
    // Буферы диаграмм для рисования.
    st.rec.pvDone = [st.rec.pv[0].slice(), st.rec.pv[1].slice()];
    st.rec.liftDone = [st.rec.lift[0].slice(), st.rec.lift[1].slice()];
    st.vin.gapMinCycle = st.vin.gapMin; st.vex.gapMinCycle = st.vex.gapMin;
    st.vin.gapMin = 1; st.vex.gapMin = 1;
    st.vin.floatCycle = st.vin.floatMax; st.vex.floatCycle = st.vex.floatMax;
    st.vin.floatMax = 0; st.vex.floatMax = 0;
    if (cyc.knock > 0) st.wear.knockDose = (st.wear.knockDose || 0) + cyc.knock;
    st.cyc = makeCycleStats();
  }

  /** Сломать деталь: причина, сообщение, событие для эффектов (вспышка, обломки, баннер). */
  function breakPart(st, key, cause, fx, extra) {
    const p = st.wear.parts[key];
    if (!p || p.broken) return false;
    p.broken = true;
    p.cause = cause;
    pushEvent(st, PART_NAMES[key] + ": " + cause, "danger");
    st.fx.push(Object.assign({ kind: fx || key, part: key, title: PART_NAMES[key], cause, big: true }, extra || {}));
    if (st.fx.length > 40) st.fx.shift();
    return true;
  }
  /** Эффект без поломки (искры от удара, перескок цепи) — не чаще раза в 0.15 с на вид. */
  function pushFx(st, kind, extra) {
    st.fxT = st.fxT || {};
    if (st.time - (st.fxT[kind] || -1) < 0.15) return;
    st.fxT[kind] = st.time;
    st.fx.push(Object.assign({ kind }, extra || {}));
    if (st.fx.length > 40) st.fx.shift();
  }

  function pushEvent(st, text, level) {
    const now = st.time;
    for (let i = st.events.length - 1; i >= Math.max(0, st.events.length - 6); i -= 1) {
      const e = st.events[i];
      if (e.text === text && now - e.t < 3) return;
    }
    st.events.push({ text, level, t: now });
    if (st.events.length > 20) st.events.shift();
  }

  /* ───────────── Медленные процессы (раз в кадр) ───────────── */
  function updateOil(st, dtSim) {
    const oil = st.oil;
    const s = st.settings;
    const th = st.thermal;
    const rpm = Math.abs(rpmOf(st));
    oil.mu = oilViscosity(s.oilType, th.oil, oil.shear);
    const pumpW = st.wear.parts.pump.wear;
    // Насос: трохоидная пара 4/5, ½ оборотов коленвала, 2.5 см³/об.
    const nPump = rpm * 0.5 / 60;
    const Qth = 2.5e-6 * nPump * (1 - 0.3 * pumpW);
    // Аэрация: уровень ниже маслоприёмника + плескание при разгоне/торможении.
    const accel = Math.abs(st.dt.accelG || 0);
    const lowLevel = clamp((0.72 - oil.level) / 0.25, 0, 1);
    const slosh = accel > 0.4 && oil.level < 0.9 ? clamp((accel - 0.4) * (0.9 - oil.level) * 4, 0, 0.5) : 0;
    oil.aer = clamp(lowLevel * 0.9 + slosh, 0, 1);
    if (oil.level < 0.35) oil.aer = 1;
    const Qin = Qth * (1 - oil.aer);
    const beW = st.wear.parts.bigEnd.wear;
    const camW = st.wear.parts.cams.wear;
    const Gc = 6.8e-12 * (1 + 1.8 * beW + 0.8 * camW);
    const Gslip = 1.0e-12 * (1 + 3 * pumpW);
    const pRelief = 4.9e5;
    const Krel = 6e-10;
    // Магистрали заполняются после пуска (сеть каналов — fs-oil.js; без неё — упрощённая доля заполнения).
    const net = st.oilNet && root.FourStrokeOil ? st.oilNet : null;
    if (!net && rpm < 30) oil.fill = Math.max(0.35, oil.fill - dtSim / 3600);
    let p;
    const Gt = (Gc + Gslip) / oil.mu;
    p = Qin / Gt;
    if (p > pRelief) p = (Qin + Krel * pRelief) / (Gt + Krel);
    const qCons = (p * Gc) / oil.mu;
    if (net) {
      p *= oil.fill * oil.fill;
    } else if (oil.fill < 1) {
      oil.fill = Math.min(1, oil.fill + (qCons * dtSim) / 25e-6);
      p *= oil.fill * oil.fill;
    }
    oil.p += (p - oil.p) * Math.min(1, dtSim / 0.05);
    oil.q = Qin;
    oil.qCons = (oil.p * Gc) / oil.mu;
    oil.qRelief = oil.p > pRelief ? Krel * (oil.p - pRelief) : 0;
    // Обеспеченность смазкой узлов: подача против потребности (растёт с оборотами).
    let qBig = oil.qCons * 0.45, qCam = oil.qCons * 0.25, qJet = oil.qCons * 0.12;
    if (net) {
      // В сеть уходит подача насоса за вычетом перепускного клапана и утечек в самом насосе.
      const qNet = Math.max(0, Qin - oil.qRelief - (oil.p * Gslip) / oil.mu);
      root.FourStrokeOil.step(net, oil, dtSim, qNet, rpm);
      oil.fill = net.fill;
      const o = net.out;
      qBig = o.bigEnd || 0;
      qCam = (o.camIn || 0) + (o.camEx || 0) + (o.lobes || 0);
      qJet = o.jet || 0;
    }
    // Роликовому подшипнику шатуна масла нужно немного (туман и сверление пальца).
    const needBig = 0.12e-6 + 0.25e-9 * rpm;
    const sBig = rpm > 50 ? clamp(qBig / needBig, 0, 2) : 1;
    let sCam = rpm > 50 ? clamp(qCam / (0.3e-6 + 0.5e-9 * rpm), 0, 2) : 1;
    // Кулачки окунаются в ванночку головки: пока в ней есть масло, они не сухие, даже если подача ещё не дошла.
    if (net) sCam = Math.max(sCam, 0.95 * clamp(net.tray / net.trayCap, 0, 1));
    oil.supply.bigEnd = sBig;
    oil.supply.cams = sCam;
    oil.supply.piston = clamp(qJet / 0.24e-6, 0, 1);
    oil.starve = rpm > 200 ? clamp(1 - Math.min(sBig, sCam), 0, 1) : 0;
    updateBigEnd(st, dtSim, qBig, rpm);
    // Старение масла.
    const hours = dtSim / 3600;
    oil.hours += hours * (st.settings.wearAccel || 1) * (rpm > 100 ? 1 : 0);
    oil.shear = 1 - 0.14 * clamp(oil.hours / 15, 0, 1.4);
    oil.dirt = clamp(oil.hours / 20, 0, 1);
    // Расход масла через кольца (угар) — растёт с износом колец и оборотами.
    const burnRate = (0.004 + 0.05 * st.wear.parts.rings.wear ** 2) * (rpm / 10000) ** 1.5; // л/ч
    oil.level = Math.max(0, oil.level - burnRate * hours * (st.settings.wearAccel || 1));
  }

  /** Нижняя головка шатуна: нагрузка, κ, ресурс, нагрев. Раз в кадр. */
  function updateBigEnd(st, dtSim, qBig, rpm) {
    const be = st.bigEnd, oil = st.oil, th = st.thermal;
    if (be.n > 0) {
      be.Peq = Math.cbrt(be.F3 / be.n);
      be.Fmean = be.Fsum / be.n;
    }
    be.F3 = 0; be.Fsum = 0; be.n = 0;
    // κ = ν/ν₁ (ISO 281): ν₁ — требуемая кинематическая вязкость при этих оборотах и диаметре.
    const n = Math.max(100, rpm);
    const nu1 = n < 1000 ? 45000 * Math.pow(n, -0.83) / Math.sqrt(BIG_END.dm) : 4500 / Math.sqrt(n * BIG_END.dm);
    const rho = 870 * (1 - 0.00065 * (be.T - 288));
    const nuOil = (oilViscosity(st.settings.oilType, be.T, oil.shear) / rho) * 1e6;   // сСт при температуре подшипника
    const wet = clamp(oil.supply.bigEnd, 0, 1);
    be.kappa = (nuOil / nu1) * (0.15 + 0.85 * wet);                                  // без масла плёнки нет
    // a_ISO (упрощённо): κ < 1 — смешанное трение, ресурс падает; грязь — вмятины от частиц.
    const k = clamp(be.kappa, 0.05, 4);
    const dirt = 1 - 0.75 * oil.dirt;
    be.aIso = clamp((k < 1 ? Math.pow(k, 1.8) : 1 + 0.6 * (k - 1)) * dirt, 0.02, 3);
    const P = Math.max(500, be.Peq);
    const L10rev = Math.pow(BIG_END.C / P, 3) * 1e6 * be.aIso;
    be.lifeH = rpm > 100 ? L10rev / (rpm * 60) : 0;
    // Трение качения: граничное без плёнки, плюс выкрашенные дорожки.
    const W = st.wear.parts.bigEnd.wear;
    be.mu = 0.0012 * (1 + 3.5 * clamp(1 - be.kappa, 0, 1)) + 0.008 * W * W;
    be.heatW = be.mu * be.Fmean * BIG_END.rPitch * Math.abs(st.omega);
    const G = BIG_END.G0 + 1.65e6 * Math.max(0, qBig);   // ρ·c масла ≈ 1.65 МДж/(м³·К)
    const acc = Math.max(1, st.settings.thermalAccel || 1);
    const steps = Math.max(1, Math.ceil((dtSim * acc) / 0.05));
    const h = (dtSim * acc) / steps;
    for (let i = 0; i < steps; i += 1) be.T += ((be.heatW - G * (be.T - th.oil)) / BIG_END.heatCap) * h;
    be.revs = (be.revs || 0) + (rpm / 60) * dtSim * (st.settings.wearAccel || 1);
    be.dRev = (rpm / 60) * dtSim;
    be.L10rev = L10rev;
  }

  /*
   * Воздушное охлаждение (как у 2Т: рёбра головки и цилиндра обдуваются набегающим потоком).
   * Узлы: головка, цилиндр (гильза с рёбрами), днище поршня, выпускные/впускные клапаны, масло
   * (картер с коробкой), коллектор. Наружу — конвекция h = 6 + 7·v^0.75 (v — скорость мотоцикла)
   * и излучение рёбер; эффективные площади — с КПД рёбер. На месте мотор держится излучением и
   * естественной конвекцией — долгий холостой ход перегревает головку, в движении обдув её остужает.
   */
  const AIR_COOL = {
    head: { A: 0.30, eps: 0.85 },     // рёбра головки (самые горячие — у выпуска)
    liner: { A: 0.36, eps: 0.85 },    // рёбра цилиндра
    oil: { A: 0.55, eps: 0.6, hk: 0.7 }, // картер с крышками, частично в тени рамы и двигателя
  };
  function finLoss(spec, T, Ta, hConv) {
    return spec.A * (hConv * (spec.hk || 1) * (T - Ta) + spec.eps * SIGMA * (T ** 4 - Ta ** 4));
  }
  function updateThermal(st, dtSim) {
    const th = st.thermal;
    const s = st.settings;
    const acc = Math.max(1, s.thermalAccel || 1);
    const T0 = st.T0;
    const v = Math.abs(st.dt.v);
    th.airV = v;
    const hConv = 6 + 7 * Math.pow(v, 0.75);
    const seatedEx = st.vex.y <= 0.05e-3 && st.vex.bent < 0.05;
    const seatedIn = st.vin.y <= 0.05e-3 && st.vin.bent < 0.05;
    const oilLvl = clamp(st.oil.level / 0.95, 0.2, 1.2);
    const C = {
      head: 1350, liner: 1050, crown: 95, exv: 18, inv: 22,
      oil: 1550 * oilLvl + 1400, hdr: 480,
    };
    // Время на шаг тепловой модели: ускорение сжимает время.
    let left = dtSim * acc;
    const q = th.q;
    const steps = Math.max(1, Math.ceil(left / 0.05));
    const h = left / steps;
    const gasHeatRate = {};
    for (const k of Object.keys(q)) { gasHeatRate[k] = q[k] / Math.max(1e-6, dtSim); q[k] = 0; }
    th.gasW = gasHeatRate;
    // Тепло трения: доля в масло, доля в гильзу/головку.
    const rpm = Math.abs(rpmOf(st));
    const Sp = (2 * SPEC.stroke * rpm) / 60;
    const fricW = ((0.32 + 0.045 * Sp + 0.0018 * Sp * Sp) * 1e5 * SPEC.Vd / (4 * Math.PI)) * Math.abs(st.omega);
    const fin = { head: 0, liner: 0, oil: 0 };
    for (let i = 0; i < steps; i += 1) {
      const G_hl = 9;                                   // головка ↔ цилиндр через прокладку и шпильки
      const G_cl = 24;                                  // днище → кольца → гильза
      const G_co = 6 + 10 * st.oil.supply.piston;       // днище → масло (форсунка)
      const G_eh = seatedEx ? 5.0 : 1.1;
      const G_ih = seatedIn ? 6.5 : 1.2;
      const G_ol = 5;                                   // масло ↔ низ цилиндра и головка (разбрызгивание, слив)
      const G_ha = 4 + 1.6 * Math.pow(v, 0.8);
      const radH = 0.75 * SIGMA * 0.13 * (th.hdr ** 4 - T0 ** 4);
      const lossH = finLoss(AIR_COOL.head, th.head, T0, hConv);
      const lossL = finLoss(AIR_COOL.liner, th.liner, T0, hConv);
      const lossO = finLoss(AIR_COOL.oil, th.oil, T0, hConv);
      const f = {
        head: gasHeatRate.head + 0.2 * fricW - G_hl * (th.head - th.liner) + G_eh * (th.exv - th.head) + G_ih * (th.inv - th.head) - 0.4 * G_ol * (th.head - th.oil) - lossH,
        liner: gasHeatRate.liner + 0.3 * fricW + G_hl * (th.head - th.liner) + G_cl * (th.crown - th.liner) - 0.6 * G_ol * (th.liner - th.oil) - lossL,
        crown: gasHeatRate.crown - G_cl * (th.crown - th.liner) - G_co * (th.crown - th.oil),
        exv: gasHeatRate.exv - G_eh * (th.exv - th.head),
        inv: gasHeatRate.inv - G_ih * (th.inv - th.head),
        oil: 0.5 * fricW + G_co * (th.crown - th.oil) + G_ol * (0.4 * th.head + 0.6 * th.liner - th.oil) - lossO + (st.dt.clutchSlip || 0) * 0.9,
        hdr: gasHeatRate.hdr - G_ha * (th.hdr - T0) - radH,
      };
      fin.head += lossH / steps; fin.liner += lossL / steps; fin.oil += lossO / steps;
      // Быстрые узлы (клапаны, днище) реально быстрые — ускорение для них не нужно, но и не вредит.
      for (const k of Object.keys(f)) {
        let dT = (f[k] / C[k]) * h;
        const lim = 40;
        if (dT > lim) dT = lim; else if (dT < -lim) dT = -lim;
        th[k] += dT;
      }
    }
    th.finW = fin;
    if (th.head > 520 && rpm > 300) pushEvent(st, "Перегрев головки: рёбрам не хватает обдува", "warn");
  }

  function updateWear(st, dtSim) {
    const w = st.wear;
    const P = w.parts;
    const rpm = Math.abs(rpmOf(st));
    const acc = Math.max(0, st.settings.wearAccel || 1);
    const hrs = (dtSim / 3600) * acc;
    if (rpm > 100) w.hours += dtSim / 3600 * acc;
    const oil = st.oil;
    const th = st.thermal;
    const r = Math.pow(Math.max(0.15, rpm / 10000), 2);
    const dirty = 1 + 1.5 * oil.dirt;
    const starveCam = 1 + 40 * Math.pow(Math.max(0, 1 - oil.supply.cams), 2);
    const add = (k, rate) => { P[k].wear = clamp(P[k].wear + rate, 0, 1); };
    if (rpm > 100) {
      add("rings", (hrs / 18) * r * dirty * (1 + Math.max(0, th.crown - 560) / 40));
      // Роликовый подшипник: выкрашивание по ресурсу L10 (износ 1 — дорожки разрушены). Ресурс уже
      // учитывает нагрузку, вязкость (κ) и грязь; L10 — 10% отказов, средний ресурс ≈ 5·L10.
      const be = st.bigEnd;
      if (be.L10rev > 0) add("bigEnd", (be.dRev * acc) / (5 * be.L10rev));
      const ch = st.chain;
      const sprF = (SPRING_TYPES[st.settings.springs] || SPRING_TYPES.std).F;
      const tight = 1 + 1.2 * ch.preload + 0.4 * ch.slack;          // перетяг и хлёст цепи
      add("cams", (hrs / 80) * r * dirty * starveCam * sprF * sprF * (1 + 0.5 * ch.preload));
      add("chain", (hrs / 35) * r * dirty * tight);
      add("tensioner", (hrs / 60) * r * tight);
      add("springsIn", (hrs / 28) * r * (st.vin.floatCycle > 0.2e-3 ? 6 : 1));
      add("springsEx", (hrs / 28) * r * (st.vex.floatCycle > 0.2e-3 ? 6 : 1) * (1 + Math.max(0, th.head - 420) / 30));
      add("valvesIn", (hrs / 30) * r * (1 + (st.vin.lashEff < 0.03e-3 ? 3 : 0)));
      add("valvesEx", (hrs / 40) * r * (1 + Math.max(0, th.exv - 1000) / 100));
      add("pump", (hrs / 200) * r * dirty);
      add("clutch", (st.dt.clutchSlip || 0) * dtSim * 2e-7 * acc);
    }
    // Острые повреждения (реальное время).
    if (oil.supply.cams < 0.25 && rpm > 3000) {
      // Шейки распредвалов — подшипники скольжения в алюминиевой головке: без масла задир быстро.
      P.cams.wear = clamp(P.cams.wear + dtSim * 0.03 * (1 - oil.supply.cams), 0, 1);
      pushEvent(st, "Масляное голодание! Шейки распредвалов работают всухую", "danger");
    }
    {
      const be = st.bigEnd;
      // Перегрев роликов: выше ≈200 °C масло на дорожках коксуется, металл отпускается — дорожки
      // выкрашиваются быстро; выше ≈300 °C рвётся сепаратор.
      if (be.T > 473) P.bigEnd.wear = clamp(P.bigEnd.wear + dtSim * 0.004 * (be.T - 473) / 50, 0, 1);
      if (be.T > 500 && rpm > 1000) pushEvent(st, "Перегрев подшипника нижней головки шатуна — мало масла", "danger");
      if ((be.T > BIG_END.Tfail || P.bigEnd.wear >= 1) && !P.bigEnd.broken) {
        st.seized = true;
        breakPart(st, "bigEnd", be.T > BIG_END.Tfail
          ? "перегрелся без масла — разорвало сепаратор, ролики заклинило"
          : "выкрошились дорожки — ролики заклинило", "bigEnd");
      }
    }
    if (P.cams.wear >= 1 && !P.cams.broken) {
      st.seized = true;
      breakPart(st, "cams", "шейку распредвала заклинило в постели без масла", "cams");
    }
    if ((w.knockDose || 0) > 0) {
      // Детонация: удары по днищу и кольцам, пиковое давление выбивает прокладку.
      const dose = w.knockDose;
      add("rings", dose * 0.002);
      P.rings.damage = clamp(P.rings.damage + dose * 0.0016, 0, 1);
      const crK = 1 + Math.max(0, SPEC.cr - 14) * 0.8 + Math.max(0, 0.6e-3 - (st.settings.gasket || 0.6) * 1e-3) * 3000;
      P.gasket.damage = clamp(P.gasket.damage + dose * 0.0004 * crK, 0, 1);
      if (rpm > 300) pushFx(st, "knock");
      w.knockDose = 0;
      if (P.rings.damage >= 1) breakPart(st, "rings", "прогорело днище поршня от детонации", "pistonHole");
    }
    if (th.head > 540) P.gasket.damage = clamp(P.gasket.damage + dtSim * 0.004 * (th.head - 540) / 20, 0, 1);
    if (P.gasket.damage >= 1) breakPart(st, "gasket", "пробило — газы прорываются через стык головки", "gasket");
    // Шатун: усталость от инерционных нагрузок выше предела (~14 800 об/мин со штатным поршнем).
    if (rpm > 12000) {
      const Lr = (SPEC.recipMass / GEO0.recipMass) * (SPEC.r / (GEO0.stroke / 2)) * Math.pow(rpm / 14800, 2) * (1 + 0.5 * P.bigEnd.wear);
      if (Lr > 1) {
        P.rod.damage = clamp(P.rod.damage + dtSim * 0.6 * (Lr - 1) * (Lr - 1) * (1 + 3 * P.rod.wear), 0, 1);
        pushEvent(st, "Перекрут! Шатун работает выше предела выносливости", "danger");
      }
      if (P.rod.damage >= 1) {
        st.seized = true;
        breakPart(st, "rod", "оборвался на перекруте — обломки пробили картер", "rod");
      }
    }
    // Свеча: нагар на богатой холодной смеси (подсос, богатый ХХ), выгорает на горячем моторе под нагрузкой.
    if (rpm > 300 && st.last.lambda > 0) {
      const lam = st.last.lambda;
      const cold = th.head < 370 ? 2 : 1;
      if (lam < 0.82) P.plug.damage = clamp(P.plug.damage + dtSim * 0.004 * cold * (0.82 - lam) / 0.1, 0, 1);
      else if (th.head > 400 && rpm > 4000) P.plug.damage = clamp(P.plug.damage - dtSim * 0.012, 0, 1);
      if (P.plug.damage > 0.6) pushEvent(st, "Свеча в нагаре — пропуски искры. Уберите подсос, прогазуйте", "warn");
      if (P.plug.damage >= 1) breakPart(st, "plug", "залита и закоксована — искры нет", "plug");
    }
    if (rpm > 100) add("plug", (hrs / 50) * r);
    // Пружины клапанов: зависание бьёт витки; усталость до конца — пружина лопается.
    for (const [key, vt] of [["springsIn", st.vin], ["springsEx", st.vex]]) {
      if ((vt.floatCycle || 0) > 0.8e-3 && rpm > 8000) P[key].wear = clamp(P[key].wear + dtSim * 0.02 * (vt.floatCycle / 1e-3), 0, 1);
      if (P[key].wear >= 1) breakPart(st, key, "лопнула пружина — клапан не успевает закрываться", "spring", { side: vt.kind });
    }
    // Цепь ГРМ: вытянутая до конца или сильно хлещущая на оборотах — рвётся.
    {
      const ch = st.chain;
      const snapRate = ch.slack > 5 ? (ch.slack - 5) * 0.2 * Math.pow(rpm / 9000, 2) : 0;
      if (!P.chain.broken && rpm > 500 && (P.chain.wear >= 1 || (ch.skip >= 3 && ch.slack > 4) || PhysicsRng.random() < snapRate * dtSim)) {
        ch.frozen = st.th;
        breakPart(st, "chain", "оборвалась — распредвалы встали, клапаны бьются о поршень", "chainSnap");
      }
    }
    // Поршень достаёт до головки: вытеснитель меньше, чем вытягиваются шатун и зазоры подшипников.
    if (rpm > 300) {
      const dyn = 0.15e-3 + 0.3e-3 * Math.pow(rpm / 12000, 2) + 0.2e-3 * P.bigEnd.wear;
      const hit = dyn - SPEC.deckClr;
      if (hit > 0) {
        add("rings", dtSim * hit * 60);
        pushFx(st, "headHit");
        if (st.sound && Math.random() < 0.5) st.sound.impulse(4, Math.min(6, 1 + hit * 4000));
        pushEvent(st, "Поршень бьёт в головку — мал вытеснитель (прокладка или шатун/ход)", "danger");
      }
    }
    // Прогар выпускного клапана: не садится (нулевой зазор) и перегрет.
    if (th.exv > 1180 && st.vex.lashEff < 0) {
      st.vex.burnt = Math.min(1, st.vex.burnt + dtSim * 0.05);
      if (st.vex.burnt > 0.3) breakPart(st, "valvesEx", "прогорела тарелка: без зазора клапан не садился и не остывал", "burnt");
    }
    if (th.liner > 520 || th.crown > 690) {
      P.rings.wear = clamp(P.rings.wear + dtSim * 0.02, 0, 1);
      pushEvent(st, "Перегрев: задир поршня", "danger");
      pushFx(st, "scuff");
      if (th.crown > 720) { st.seized = true; breakPart(st, "rings", "задир — поршень прихватило в цилиндре от перегрева", "scuff"); }
    }
    // Стук разбитого подшипника.
    if (st.sound && P.bigEnd.wear > 0.55 && rpm > 500 && Math.random() < 0.3) st.sound.impulse(4, (P.bigEnd.wear - 0.5) * 2 * Math.min(1, rpm / 6000));
  }

  /* ───────────── Кадр ───────────── */
  const MAX_STEPS = 4500;

  function update(st, dtReal, timeScale) {
    const s = st.settings;
    // Сеть маслоканалов (fs-oil.js) — с первого тика, независимо от отрисовки.
    if (!st.oilNet && root.FourStrokeOil && root.FourStrokeOilDef) st.oilNet = root.FourStrokeOil.create(root.FourStrokeOilDef, st.oil);
    const inp = st.inputs;
    // Ручка газа → дроссель (тросик, без задержки).
    st.tps = clamp(inp.throttle, 0, 1);
    // Сцепление: 0 — рычаг отпущен (сцепление включено).
    st.dt.e = clamp(1 - inp.clutch, 0, 1);
    // Передачи
    if (inp.gear !== st.dt.gear) {
      st.dt.gear = clamp(inp.gear | 0, 0, 5);
      st.dt.locked = false;
    }
    // Стартер.
    const stt = st.starter;
    const wantStart = inp.start && s.starterType === "electric" && !st.seized;
    const inGearLocked = st.dt.gear > 0 && st.dt.e > 0.3;
    const relayOn = wantStart && !inGearLocked && stt.soc > 0.03;
    if (relayOn !== stt.on) {
      stt.on = relayOn;
      if (st.sound) st.sound.impulse(3, 1);
    }
    if (inp.kick && s.starterType === "kick" && !st.kick.active && Math.abs(st.omega) < 60 && !st.seized) {
      st.kick.active = true;
      st.kick.t = 0;
      st.kick.rev0 = st.revTotal;
    }
    inp.kick = false;
    // Трубы: перестройка при смене «упрощённой физики», температуры стенок по тепловой модели.
    if (Boolean(s.simplified) !== st.pin.simplified) buildIntake(st);
    if (Boolean(s.simplified) !== st.pex.simplified) buildExhaust(st);
    setPipeWalls(st);
    // Излучение срезов труб — только на стоящем/еле крутящемся моторе (гасит «вой» горячего
    // впуска при открытом газе); на ходу трубы работают как раньше.
    st.pin.radK = st.pex.radK = clamp(1 - Math.abs(rpmOf(st)) / 300, 0, 1);
    // Шаги физики.
    let simLeft = Math.min(0.05, dtReal) * timeScale;
    const stepDeg = s.simplified ? 1.2 : 0.6;
    let steps = 0;
    const v0 = st.dt.v;
    let simDone = 0;
    while (simLeft > 1e-9 && steps < MAX_STEPS) {
      const w = Math.abs(st.omega);
      let dt = w > 1 ? (stepDeg * DEG) / w : 2.5e-5;
      dt = clamp(dt, 2e-6, 2.5e-5);
      if (dt > simLeft) dt = simLeft;
      physicsStep(st, dt);
      simLeft -= dt;
      simDone += dt;
      steps += 1;
    }
    st.frame.steps = steps;
    st.frame.lag = simLeft > 1e-6;
    syncViews(st);
    // Тепло стенок труб → узлы тепловой модели.
    for (const P of [st.pin, st.pex]) {
      for (const k of Object.keys(P.heatOut)) {
        if (st.thermal.q[k] != null) st.thermal.q[k] += P.heatOut[k];
        P.heatOut[k] = 0;
      }
    }
    if (simDone > 0) {
      st.dt.accelG = (st.dt.v - v0) / simDone / 9.81;
      updateOil(st, simDone);
      updateThermal(st, simDone);
      updateWear(st, simDone);
      updateChain(st, simDone);
    }
    const c = st.comb;
    if (c.sparkFlash > 0) c.sparkFlash = Math.max(0, c.sparkFlash - dtReal * 6);
    return simDone;
  }

  /* ───────────── Прочее API ───────────── */
  function applyAmbient(st) {
    st.T0 = ambientK(st);
    st.P0 = P_SEA * Math.pow(1 - 2.25577e-5 * st.settings.altitude, 5.25588);
    const a = st.vols.atm;
    a.p = st.P0; a.T = st.T0;
  }

  function setAllTemps(st, Tk) {
    const th = st.thermal;
    for (const k of ["head", "liner", "crown", "exv", "inv", "oil", "hdr"]) th[k] = Tk;
    if (st.bigEnd) st.bigEnd.T = Tk;
  }

  function warmUp(st) {
    const th = st.thermal;
    th.head = 425; th.liner = 395; th.crown = 500; th.exv = 840; th.inv = 480; th.oil = 365; th.hdr = 600;
    if (st.bigEnd) st.bigEnd.T = 385;
  }

  function changeOil(st, level) {
    const o = st.oil;
    o.hours = 0; o.shear = 1; o.dirt = 0;
    o.level = level == null ? 0.95 : level;
    o.fill = Math.min(o.fill, 0.2);
    o.netReset = true;
  }

  function repairPart(st, key) {
    const p = st.wear.parts[key];
    if (!p) return;
    p.wear = 0;
    p.broken = false;
    p.damage = 0;
    p.cause = "";
    if (key === "valvesIn") { st.vin.bent = 0; }
    if (key === "valvesEx") { st.vex.bent = 0; st.vex.burnt = 0; }
    if (key === "bigEnd") st.bigEnd.T = st.thermal.oil;
    if (key === "chain") { st.chain.skip = 0; st.chain.ext = 2.5; st.chain.frozen = null; }
    if (key === "rod" || key === "chain") st.seized = st.wear.parts.bigEnd.broken || st.wear.parts.cams.broken || st.wear.parts.rod.broken;
    if (key === "tensioner") st.chain.ext = 2.5;
    if (key === "bigEnd" || key === "cams" || key === "rings") st.seized = false;
    if (!st.wear.parts.bigEnd.broken && !st.wear.parts.cams.broken && !st.wear.parts.rod.broken) st.seized = false;
  }

  function engineSnapshot(st) {
    return {
      wear: st.wear,
      oil: { level: st.oil.level, hours: st.oil.hours },
      soc: st.starter.soc,
      bent: [st.vin.bent, st.vex.bent, st.vex.burnt],
      seized: st.seized,
      chain: { ext: st.chain.ext, skip: st.chain.skip, frozen: st.chain.frozen },
    };
  }

  function restoreSnapshot(st, snap) {
    if (!snap) return;
    try {
      if (snap.wear && snap.wear.parts) {
        for (const k of Object.keys(st.wear.parts)) if (snap.wear.parts[k]) Object.assign(st.wear.parts[k], snap.wear.parts[k]);
        st.wear.hours = snap.wear.hours || 0;
      }
      if (snap.oil) { st.oil.level = snap.oil.level; st.oil.hours = snap.oil.hours; }
      if (snap.soc != null) st.starter.soc = snap.soc;
      if (snap.bent) { st.vin.bent = snap.bent[0] || 0; st.vex.bent = snap.bent[1] || 0; st.vex.burnt = snap.bent[2] || 0; }
      st.seized = Boolean(snap.seized);
      if (snap.chain) { st.chain.ext = Number(snap.chain.ext) || 2.5; st.chain.skip = Number(snap.chain.skip) || 0; st.chain.frozen = snap.chain.frozen == null ? null : Number(snap.chain.frozen); }
    } catch (e) {
      // повреждённое сохранение — начинаем с новым мотором
    }
  }

  root.FourStroke = {
    SPEC, GEARBOX, OIL_TYPES, PART_NAMES, IGN_BASE,
    createEngine, update, physicsStep, resetGas, applyAmbient, setAllTemps, warmUp, changeOil, repairPart,
    engineSnapshot, restoreSnapshot, defaultSettings,
    pistonX, cylVolume, camLift, camShift, rpmOf, getAdvanceDeg, throttleArea, oilViscosity, valveLash,
    computeValvePistonDatums, applyBuild, camAngle, engineBuild, staticValveGap, GEO0, GEO_LIMITS, PISTONS, CAM_PROFILES, SPRING_TYPES, TENSIONER_SPRINGS, CAM_TOOTH, trimLookup, CARB, carbTune, jetNumber, bowlLevel, slideLift, slideStop, slideSegArea,
    defaultExhaust, normalizeExhaust, exhaustDiameterAt, setExhaust, EXH_LIMITS,
    camShape, camCheck, camMaxLift, camSpecs, valveFit, intakeGeom, VALVE_STD, VALVE_LIMITS, INTAKE_LIMITS, CAM_RB, BUCKET_R,
    DEG, TAU, AFR_ST,
  };
})(typeof window !== "undefined" ? window : globalThis);
