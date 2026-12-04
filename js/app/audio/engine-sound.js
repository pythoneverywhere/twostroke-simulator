import { REG } from "../../engine-core/registry.ts";
import { engineAudio } from "../core.js";
import { connectSoundSink } from "../../engine-core/sound-sink.ts";

/**
 * Звук двигателя, порождённый физической моделью (а не нарисованный осцилляторами).
 *
 * Физика (gas-model.js) на каждом подшаге (10–25 мкс, ≈0.6° коленвала) отдаёт сюда источники:
 *   0  Q_вых  — объёмный расход газа из среза выхлопной трубы, м³/с (волна p+ из акустики трубы,
 *              пришедшая к открытому концу через L/c; ṁ = (1 − R)·p+/Z);
 *   1  Q_вп   — объёмный расход воздуха из раструба карбюратора наружу, м³/с (всасывание < 0);
 *   2  u_др   — скорость струи в щели под золотником, м/с (шипение впуска);
 *   3  p_цил  — избыточное давление в цилиндре, Па (через стенки → шум сгорания);
 *   4  трение — интенсивность сухого трения задира × скорость поршня;
 *   5  обороты якоря стартера, об/с; 6 — ток стартера, А; 7 — нагрузка на зубья стартера (0..1);
 *   8  удар лепестка о седло/упор (импульс), 9 — перекладка поршня (ВМТ/НМТ), 10 — детонация,
 *   11 щелчок тягового реле стартера, 12 — удар обгонной муфты стартера,
 *   13 отстрел — вспышка кармана смеси в трубе (энергия, Дж), 14 — резерв.
 *
 * Здесь они передискретизируются в частоту звуковой карты (усреднение по интервалу отсчёта),
 * а звуковой процессор (AudioWorklet) считает давление у слушателя:
 *   • срез трубы и раструб — монопольные источники: p = ρ₀/(4πr)·dQ/dt, выше ka ≈ 1
 *     излучение насыщается (фильтр 1-го порядка на c/(2πa));
 *   • турбулентный шум струи: p_rms ∝ ρ₀·u³·D/(c·r), спектр — пик Струхаля f ≈ 0.2·u/D;
 *   • удары и давление сгорания возбуждают собственные моды оребрённого цилиндра (резонаторы);
 *   • детонация звенит на первой окружной моде камеры f = 1.84·c/(π·B);
 *   • отстрел: объём газа ΔV = Q·(γ−1)/(γ·p₀), выброшенный из среза за время горения кармана, —
 *     монопольный «удар» (p ∝ d²ΔV/dt²) и звон стального коллектора и банки; ровное догорание
 *     в трубе звучит как раньше — через удар по конструкции (канал 9);
 *   • отражение от земли и короткий «уличный» хвост, поглощение в воздухе.
 * Ни одного генератора тона: высота, тембр, «бульканье» на ХХ и пропуски — следствие физики.
 */

/* Код DSP — самодостаточная функция: её текст переносится в AudioWorklet через Blob. */
function engineSoundDspFactory() {
  const NCH = 15;
  const CONT = 8; // непрерывные каналы, остальные — импульсы
  const TWO_PI = Math.PI * 2;

  /**
   * Мода с частотой f и временем затухания tau. peak = false: единичный импульс → звон амплитудой g;
   * peak = true: синус на резонансе проходит с усилением g (для непрерывного возбуждения).
   */
  function makeResonator(f, tau, g, sr, peak = false) {
    const r = Math.exp(-1 / (tau * sr));
    const th = (TWO_PI * Math.min(f, sr * 0.45)) / sr;
    const b = peak ? 2 * g * (1 - r) * Math.sin(th) : g * Math.sin(th);
    return { a1: 2 * r * Math.cos(th), a2: r * r, b, y1: 0, y2: 0 };
  }
  function runResonator(m, x) {
    const y = m.a1 * m.y1 - m.a2 * m.y2 + m.b * x;
    m.y2 = m.y1;
    m.y1 = y;
    return y;
  }
  function onePoleCoef(fc, sr) {
    return 1 - Math.exp((-TWO_PI * fc) / sr);
  }

  class EngineSoundDSP {
    constructor(sr) {
      this.sr = sr;
      this.size = 1 << 16; // ≈1.3 с при 48 кГц
      this.fifo = new Float32Array(this.size * NCH);
      this.writeIdx = 0;   // абсолютный счётчик записанных отсчётов
      this.readPos = 0;    // дробная позиция чтения
      this.primed = false;
      this.target = Math.round(0.07 * sr);
      this.hold = new Float32Array(NCH);
      this.cur = new Float32Array(NCH);
      this.starve = 0;
      this.params = {
        rho0: 1.2, c0: 343,
        rEx: 2.2, rIn: 1.6,      // расстояние до среза трубы и до раструба, м
        aEx: 0.019, aIn: 0.017,  // радиус среза трубы и раструба
        dEx: 0.038, dHiss: 0.004,
        exRadK: 2.2, inRadK: 1,
        // Калибровка (стенд, 2.2 м): полный газ ≈ 116 дБ; струя −15 дБ от пульсаций, впуск −20 дБ,
        // конструкция ≈−10 дБ от выпуска на полном газу. exRadK пересчитан под резонатор со
        // стингером Ø22 (раньше — прямая труба Ø38, exRadK 1): камера сглаживает пульсации на срезе
        // (фильтр Гельмгольца ≈70 Гц), и тот же уровень на полном газу даёт ×2.2. ХХ с резонатором
        // ≈92 дБ — тише прямой трубы, звук «ринг-динг», а не «бух».
        jetK: 0.014, hissK: 0.005,
        structK: 3.2e-5, slapK: 60, reedK: 0.6, knockK: 5, scrapeK: 0.03,
        knockHz: 9000,
        starterK: 1, clunkK: 25,
        popK: 1, crackleK: 1,
        timeScale: 1,
        fullScalePa: 60
      };
      this.dEx = 0; this.dIn = 0;
      this.prevQEx = 0; this.prevQIn = 0;
      this.lpEx = 0; this.lpIn = 0;
      this.kEx = onePoleCoef(343 / (TWO_PI * 0.019), sr);
      this.kIn = onePoleCoef(343 / (TWO_PI * 0.017), sr);
      // Шум: xorshift, полосовые фильтры с подстройкой (Чемберлен).
      this.seed = 0x9e3779b9;
      const band = () => ({ ic1: 0, ic2: 0, a1: 1, a2: 0, a3: 0, k: 1, norm: 0 });
      this.jet = band();
      this.hiss = band();
      this.scr = band();
      this.tuneBand(this.jet, 1000, 0.75);
      this.tuneBand(this.hiss, 3000, 0.8);
      this.tuneBand(this.scr, 2800, 1.1);
      this.envJet = 0; this.envHiss = 0;
      this.ctr = 0;
      // Конструкция: моды оребрённого алюминиевого цилиндра с головкой.
      const block = [
        [520, 0.022, 0.5], [980, 0.016, 0.8], [1650, 0.011, 1], [2450, 0.008, 0.9],
        [3350, 0.006, 0.75], [4700, 0.0045, 0.55], [6400, 0.003, 0.35]
      ];
      this.block = block.map(([f, t, g]) => makeResonator(f, t, g, sr, true));
      this.reed = [makeResonator(1450, 0.0035, 1, sr), makeResonator(3900, 0.0014, 0.6, sr)];
      this.knockMode = makeResonator(9000, 0.0012, 1, sr);
      this.knockHzSet = 9000;
      // Шум сгорания через стенки: ВЧ-часть давления в цилиндре (2 полюса на 900 Гц).
      this.hpA = 0; this.hpB = 0; this.hpX1 = 0; this.hpX2 = 0;
      const w = Math.tan((Math.PI * 900) / sr);
      const k = 1 / (1 + Math.SQRT2 * w + w * w);
      this.hp = { b0: k, b1: -2 * k, b2: k, a1: 2 * (w * w - 1) * k, a2: (1 - Math.SQRT2 * w + w * w) * k };
      // Отражение от земли (≈1.4 мс), межушная задержка и воздух.
      this.gLen = 2048;
      this.gBufL = new Float32Array(this.gLen);
      this.gBufR = new Float32Array(this.gLen);
      this.gIdx = 0;
      this.groundDelay = Math.round(0.0014 * sr);
      this.itd = Math.round(0.00028 * sr);
      this.exHist = new Float32Array(64);
      this.inHist = new Float32Array(64);
      this.hIdx = 0;
      this.groundLp = 0; this.groundLpR = 0;
      this.kGround = onePoleCoef(4500, sr);
      this.kAir = onePoleCoef(15000, sr);
      this.airL = 0; this.airR = 0;
      this.fade = 0;
      this.initStarter(sr);
      this.initPops(sr);
    }

    /**
     * Отстрел. Карман смеси сгорает за τ ≈ 1–4 мс; продукты (ΔV = Q·(γ−1)/(γ·p₀)) выталкивают газ
     * из среза — монопольный импульс p = ρ₀/(4πr)·d²ΔV/dt². Форма ΔV(t) — гладкая ступенька
     * (полуволна ускорения + отрицательная фаза, когда труба «выдыхает» лишнее и подсасывает).
     * Сверху — шум турбулентного фронта пламени (треск) и звон тонкостенной стали коллектора и
     * банки глушителя, по которой ударила волна. Каждый хлопок со своими τ и долями — «живые».
     */
    initPops(sr) {
      this.pops = [];   // активные хлопки: {t, tau, E, ring, boom}
      // Моды стального коллектора и банки глушителя (тонкая сталь/алюминий — долгий звон).
      this.shell = [
        [310, 0.060, 0.55], [585, 0.045, 0.8], [960, 0.034, 1], [1480, 0.026, 0.85],
        [2240, 0.018, 0.6], [3350, 0.012, 0.4], [5100, 0.007, 0.25]
      ].map(([f, t, g]) => makeResonator(f, t, g, sr));
      // «Бочка»: полость глушителя и столб газа в трубе — глухой низ хлопка.
      this.boom = [makeResonator(72, 0.045, 1, sr), makeResonator(148, 0.03, 0.6, sr)];
      this.popCrack = { ic1: 0, ic2: 0, a1: 1, a2: 0, a3: 0, k: 1, norm: 0 };
      this.tuneBand(this.popCrack, 2600, 0.45);
      this.popCrackLo = { ic1: 0, ic2: 0, a1: 1, a2: 0, a3: 0, k: 1, norm: 0 };
      this.tuneBand(this.popCrackLo, 700, 0.6);
      this.crackleAcc = 0;
    }

    rand() { return (this.noise() + 1) * 0.5; }

    addPop(E, small) {
      if (!(E > 0)) return;
      const r = this.rand();
      // Фронт пламени проходит карман за время ∝ его размеру: τ ∝ E^(1/3), поэтому удар
      // (∝ E/τ²) растёт лишь как E^(1/3). Разброс — турбулентность и место кармана в трубе.
      const tau = (small ? 0.0005 + 0.0006 * r : 0.0011 + 0.0011 * r) * Math.cbrt(Math.max(0.02, E) / 200);
      if (this.pops.length > 24) this.pops.shift();
      this.pops.push({
        t: 0, tau, E,
        ring: small ? 0.3 + 0.3 * this.rand() : 0.6 + 0.8 * this.rand(),
        boom: small ? 0.35 + 0.3 * this.rand() : 0.7 + 0.6 * this.rand()
      });
    }

    /** Давление у слушателя от всех хлопков (Па), отсчёт. */
    renderPops(v, ts) {
      const P = this.params;
      if (v[13] > 0) this.addPop(v[13] * P.popK, false);
      if (this.pops.length === 0) return 0;
      const sr = this.sr;
      const dt = 1 / sr;
      // ΔV = Q·(γ−1)/(γ·p₀); монополь ρ₀/(4πr)·d²ΔV/dt², ускорение — импульс формы
      // s(x) = x·e^(1−x)·(1 − x/2) (вытолкнуть и чуть подсосать обратно), x = t/τ.
      const kV = 0.4 / (1.4 * 101325);
      const rad = P.rho0 / (4 * Math.PI * P.rEx);
      let pBoom = 0, ringX = 0;
      for (let i = this.pops.length - 1; i >= 0; i -= 1) {
        const p = this.pops[i];
        // Хлопок звучит в реальном времени и в замедлении: растянутый треск — это «шшш».
        p.t += dt;
        const x = p.t / p.tau;
        if (x > 14) { this.pops.splice(i, 1); continue; }
        const acc = (kV * p.E) / (p.tau * p.tau);           // масштаб d²ΔV/dt²
        const shape = x * Math.exp(1 - x) * (1 - 0.5 * x);
        // Глушитель срезает верх удара: на срезе — примерно 1/3 от «голой» трубы.
        const pb = rad * acc * shape * 0.33;
        pBoom += pb * p.boom;
        ringX += pb * p.ring;
      }
      // Без шумового «треска»: наложение шумовых вспышек слышно как «шшш».
      const y = pBoom * 0.55;
      // Сталь звенит и от удара, и от шершавого фронта пламени (он раскачивает верхние моды).
      let ring = 0;
      const rx = ringX * 0.25;
      for (const m of this.shell) ring += runResonator(m, rx);
      let boom = 0;
      for (const m of this.boom) boom += runResonator(m, pBoom * 0.05);
      return y + ring + boom;
    }

    /**
     * Стартер — коллекторный мотор с постоянными магнитами и двумя ступенями шестерён.
     *   • пульсации момента и тока на частоте пластин коллектора (12 пластин) — через корпус
     *     мотора (свои моды тонкостенного стального стакана) и картер;
     *   • вой зацепления: шестерня мотора 9 зуб. и малая промежуточная 12 зуб. — частоты зубцов,
     *     громкость растёт с нагрузкой на зуб, погрешности шага дают боковые полосы на частоте
     *     вращения промежуточной шестерни;
     *   • шорох щёток по коллектору — полосовой шум, растёт со скоростью и током;
     *   • дисбаланс якоря на оборотной частоте;
     *   • щелчок реле (под сиденьем — глуше) и удар обгонной муфты (возбуждает и картер).
     * Все частоты — из оборотов якоря, которые считает физика; «вжи-вжи» на прокрутке —
     * следствие того, что якорь проседает на каждом такте сжатия.
     */
    initStarter(sr) {
      this.stPh = 0;      // фаза якоря, обороты
      this.stPhIdl = 0;   // фаза промежуточной шестерни
      this.stCommPrev = 0;
      this.stEnv = 0;
      this.stTail = 0;
      this.stI = 0;
      this.stLoad = 0;
      // Моды стального корпуса мотора и крышки редуктора.
      this.stHousing = [
        [1180, 0.010, 0.7], [2350, 0.008, 1], [3720, 0.006, 0.8], [5300, 0.004, 0.55], [7900, 0.0025, 0.3]
      ].map(([f, t, g]) => makeResonator(f, t, g, sr, true));
      this.stRelay = [makeResonator(2900, 0.0045, 1, sr), makeResonator(5200, 0.0028, 0.7, sr), makeResonator(1500, 0.006, 0.4, sr)];
      this.stClunk = [makeResonator(640, 0.014, 1, sr), makeResonator(1380, 0.009, 0.8, sr), makeResonator(2650, 0.006, 0.5, sr)];
      this.stBrush = { ic1: 0, ic2: 0, a1: 1, a2: 0, a3: 0, k: 1, norm: 0 };
      this.tuneBand(this.stBrush, 6500, 0.9);
      this.stHumLp = 0;
    }

    renderStarter(v, ts) {
      const rps = Math.max(0, v[5]) * ts;   // слышимая частота вращения якоря (в замедлении ниже)
      const amps = Math.max(0, v[6]);
      const load = Math.max(0, Math.min(1.5, v[7]));
      const relay = v[11];
      const clunk = v[12];
      // Тишина: после последней активности даём отзвенеть резонаторам 0.1 с и выключаемся.
      if (rps < 0.05 && amps < 0.5 && relay === 0 && clunk === 0) {
        if (this.stTail <= 0) return 0;
        this.stTail -= 1;
      } else this.stTail = Math.round(0.1 * this.sr);
      const sr = this.sr;
      const K = this.params.starterK;
      this.stI += (amps - this.stI) * 0.02;
      this.stLoad += (load - this.stLoad) * 0.01;
      const speedN = Math.min(1.4, rps / 225); // ≈1 — без нагрузки (13 500 об/мин)
      this.stEnv += (speedN - this.stEnv) * 0.002;
      // Фазы: якорь и промежуточная шестерня (9/42 оборота якоря).
      this.stPh += rps / sr;
      if (this.stPh > 1e6) this.stPh -= 1e6;
      const ph = this.stPh;
      const TWO = TWO_PI;
      // Пульсации коллектора: 12 пластин, 2 щётки — 24 коммутации на оборот, пилообразный ток.
      const comm = ph * 12;
      const saw = (comm - Math.floor(comm)) * 2 - 1;
      const iN = this.stI / 120;
      const commX = saw * (0.35 + iN) * speedN;
      // Вой шестерён: зубцовые частоты 9·f (шестерня мотора) и 12·f·9/42 (промежуточная).
      const idl = ph * (9 / 42);
      const mesh1 = ph * 9;
      const mesh2 = idl * 12;
      const ecc = 1 + 0.35 * Math.sin(TWO * idl) + 0.15 * Math.sin(TWO * ph); // погрешность шага/биение
      const gearAmp = (0.25 + 1.6 * this.stLoad) * speedN * ecc;
      const gear = gearAmp * (Math.sin(TWO * mesh1) + 0.5 * Math.sin(2 * TWO * mesh1 + 0.7)
        + 0.45 * Math.sin(TWO * mesh2) + 0.25 * Math.sin(2 * TWO * mesh2 + 1.3));
      // Дисбаланс якоря и магнитный гул.
      const hum = Math.sin(TWO * ph) * 0.06 * speedN * speedN + Math.sin(2 * TWO * ph) * 0.08 * iN;
      // Щётки: шорох растёт со скоростью скольжения и током (искрение).
      const brush = this.runBand(this.stBrush, this.noise()) * (0.2 * speedN + 0.25 * iN * Math.min(1, speedN * 3));
      // Возбуждение корпуса мотора.
      let exc = commX * 0.8 + gear * 0.5 + brush;
      let y = 0;
      for (const m of this.stHousing) y += runResonator(m, exc);
      y += gear * 0.45 + hum + brush * 0.5 + commX * 0.15;
      // Реле и муфта.
      let click = 0;
      for (const m of this.stRelay) click += runResonator(m, relay);
      let clk = 0;
      for (const m of this.stClunk) clk += runResonator(m, clunk);
      void sr;
      return K * (1.15 * y + 0.5 * click + 0.9 * clk);
    }

    setParams(p) {
      Object.assign(this.params, p);
      const P = this.params;
      this.kEx = onePoleCoef(P.c0 / (TWO_PI * P.aEx), this.sr);
      this.kIn = onePoleCoef(P.c0 / (TWO_PI * P.aIn), this.sr);
      if (Math.abs(P.knockHz - this.knockHzSet) > 50) {
        const old = this.knockMode;
        this.knockMode = makeResonator(P.knockHz, 0.0012, 1, this.sr);
        this.knockMode.y1 = old.y1; this.knockMode.y2 = old.y2;
        this.knockHzSet = P.knockHz;
      }
    }

    push(buf) {
      const n = Math.floor(buf.length / NCH);
      const size = this.size;
      for (let i = 0; i < n; i += 1) {
        const dst = ((this.writeIdx + i) & (size - 1)) * NCH;
        for (let c = 0; c < NCH; c += 1) this.fifo[dst + c] = buf[i * NCH + c];
      }
      this.writeIdx += n;
      // Слишком большая очередь (вкладка была в фоне) — догоняем.
      if (this.writeIdx - this.readPos > 0.35 * this.sr) this.readPos = this.writeIdx - this.target;
    }

    noise() {
      let x = this.seed;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.seed = x >>> 0;
      return (this.seed / 4294967296) * 2 - 1;
    }

    /** Полосовой фильтр с переменной частотой (SVF в топологии TPT — устойчив при любой частоте). */
    tuneBand(st, fc, q) {
      const sr = this.sr;
      const f = Math.max(60, Math.min(sr * 0.45, fc));
      const g = Math.tan((Math.PI * f) / sr);
      const k = 1 / q;
      st.k = k;
      st.a1 = 1 / (1 + g * (g + k));
      st.a2 = g * st.a1;
      st.a3 = g * st.a2;
      // Белый шум единичной дисперсии → полоса с единичным пиком; выравниваем дисперсию к 1.
      st.norm = k * Math.sqrt((sr * 0.5) / (1.57 * Math.max(30, f / q)));
    }

    runBand(st, x) {
      const v3 = x - st.ic2;
      const v1 = st.a1 * st.ic1 + st.a2 * v3;
      const v2 = st.ic2 + st.a2 * st.ic1 + st.a3 * v3;
      st.ic1 = 2 * v1 - st.ic1;
      st.ic2 = 2 * v2 - st.ic2;
      return v1 * st.norm;
    }

    readFrame() {
      const fill = this.writeIdx - this.readPos;
      if (!this.primed) {
        if (fill < this.target) return false;
        this.primed = true;
        this.readPos = this.writeIdx - this.target;
      }
      if (fill < 2) {
        this.starve += 1;
        if (this.starve > this.sr * 0.25) this.primed = false;
        return false;
      }
      this.starve = 0;
      // Мягкая подстройка скорости чтения держит задержку около целевой (±2%).
      const err = Math.max(-1, Math.min(1, (fill - this.target) / this.target));
      const rate = 1 + err * 0.02;
      const i0 = Math.floor(this.readPos);
      const frac = this.readPos - i0;
      const size = this.size;
      const a = (i0 & (size - 1)) * NCH;
      const b = ((i0 + 1) & (size - 1)) * NCH;
      for (let c = 0; c < CONT; c += 1) this.cur[c] = this.fifo[a + c] + (this.fifo[b + c] - this.fifo[a + c]) * frac;
      const next = this.readPos + rate;
      const i1 = Math.floor(next);
      for (let c = CONT; c < NCH; c += 1) this.cur[c] = 0;
      for (let i = i0 + 1; i <= i1; i += 1) {
        const k = (i & (size - 1)) * NCH;
        for (let c = CONT; c < NCH; c += 1) this.cur[c] += this.fifo[k + c];
      }
      this.readPos = next;
      return true;
    }

    render(outL, outR, n) {
      const P = this.params;
      const sr = this.sr;
      const radEx = P.rho0 / (4 * Math.PI * P.rEx);
      const radIn = P.rho0 / (4 * Math.PI * P.rIn);
      const ts = Math.max(0, Math.min(1, P.timeScale));
      const noiseScale = ts * ts;
      const aExArea = Math.PI * 0.25 * P.dEx * P.dEx;
      const jetGain = P.jetK * P.rho0 * P.dEx / (P.c0 * P.rEx);
      const hissGain = P.hissK * P.rho0 / (P.c0 * P.rIn);
      const invFs = 1 / P.fullScalePa;
      const hp = this.hp;
      for (let i = 0; i < n; i += 1) {
        const ok = this.readFrame();
        const v = this.cur;
        if (ok) {
          for (let c = 0; c < CONT; c += 1) this.hold[c] = v[c];
          for (let c = CONT; c < NCH; c += 1) v[c] *= ts; // в замедлении удары тоже тише
          this.fade = Math.min(1, this.fade + 1 / (0.02 * sr));
        } else {
          for (let c = 0; c < CONT; c += 1) v[c] = this.hold[c];
          for (let c = CONT; c < NCH; c += 1) v[c] = 0;
          this.fade = Math.max(0, this.fade - 1 / (0.05 * sr));
        }
        const qEx = v[0];
        const qIn = v[1];
        // Монопольное излучение среза трубы и раструба.
        const dqEx = (qEx - this.prevQEx) * sr;
        const dqIn = (qIn - this.prevQIn) * sr;
        this.prevQEx = qEx;
        this.prevQIn = qIn;
        this.lpEx += this.kEx * (dqEx - this.lpEx);
        this.lpIn += this.kIn * (dqIn - this.lpIn);
        let pEx = radEx * this.lpEx * P.exRadK;
        let pIn = radIn * this.lpIn * P.inRadK;

        // Отстрелы — со стороны выхлопа.
        pEx += this.renderPops(v, ts);

        // Турбулентный шум струй. Частоту полосы подстраиваем раз в 16 отсчётов.
        const uJet = Math.max(0, qEx) / aExArea;
        const uHiss = Math.max(0, v[2]);
        if ((this.ctr++ & 15) === 0) {
          this.tuneBand(this.jet, (0.2 * uJet) / P.dEx + 120, 0.75);
          this.tuneBand(this.hiss, (0.2 * uHiss) / Math.max(0.002, P.dHiss) + 400, 0.8);
        }
        const envJ = jetGain * uJet * uJet * uJet * noiseScale;
        const envH = hissGain * uHiss * uHiss * uHiss * Math.max(0.002, P.dHiss) * noiseScale;
        this.envJet += (envJ - this.envJet) * 0.2;
        this.envHiss += (envH - this.envHiss) * 0.2;
        pEx += this.runBand(this.jet, this.noise()) * this.envJet;
        pIn += this.runBand(this.hiss, this.noise()) * this.envHiss;

        // Лепестки: удар о седло — короткий стук со стороны впуска.
        const reedX = v[8] * P.reedK;
        pIn += runResonator(this.reed[0], reedX) + runResonator(this.reed[1], reedX);

        // Конструкция: ВЧ-часть давления сгорания + перекладка поршня + сухое трение задира.
        const x = v[3];
        const yhp = hp.b0 * x + hp.b1 * this.hpX1 + hp.b2 * this.hpX2 - hp.a1 * this.hpA - hp.a2 * this.hpB;
        this.hpX2 = this.hpX1; this.hpX1 = x;
        this.hpB = this.hpA; this.hpA = yhp;
        let exc = yhp * P.structK + v[9] * P.slapK + v[12] * P.clunkK;
        const scrape = v[4] * noiseScale;
        if (scrape > 0) exc += this.runBand(this.scr, this.noise()) * scrape * P.scrapeK;
        let pMech = 0;
        for (const m of this.block) pMech += runResonator(m, exc);
        pMech += exc * 0.15;
        // Детонация: звон газа в камере на окружной моде, через головку наружу.
        pMech += runResonator(this.knockMode, v[10] * P.knockK);
        // Электростартер: мотор, шестерни, щётки, реле, обгонная муфта.
        pMech += this.renderStarter(v, ts);

        // Пространство: справа — выхлоп, слева — карбюратор; отражение от земли.
        const h = this.hIdx;
        this.exHist[h] = pEx;
        this.inHist[h] = pIn;
        this.hIdx = (h + 1) & 63;
        const exLate = this.exHist[(h - this.itd + 64) & 63];
        const inLate = this.inHist[(h - this.itd + 64) & 63];
        let l = 0.72 * exLate + pIn + pMech;
        let r = pEx + 0.72 * inLate + pMech;
        const gi = this.gIdx;
        const gj = (gi - this.groundDelay + this.gLen) % this.gLen;
        this.groundLp += this.kGround * (this.gBufL[gj] - this.groundLp);
        this.groundLpR += this.kGround * (this.gBufR[gj] - this.groundLpR);
        this.gBufL[gi] = l;
        this.gBufR[gi] = r;
        this.gIdx = (gi + 1) % this.gLen;
        l += 0.5 * this.groundLp;
        r += 0.5 * this.groundLpR;
        this.airL += this.kAir * (l - this.airL);
        this.airR += this.kAir * (r - this.airR);
        // Мягкое ограничение вместо цифрового клиппинга.
        const sl = this.airL * invFs * this.fade;
        const sr2 = this.airR * invFs * this.fade;
        outL[i] = sl / Math.sqrt(1 + sl * sl * 0.35);
        outR[i] = sr2 / Math.sqrt(1 + sr2 * sr2 * 0.35);
      }
    }
  }
  return EngineSoundDSP;
}

const ENGINE_SOUND_NCH = 15;
const ENGINE_SOUND_CONT = 8;

const engineSound = {
  active: false,
  sr: 48000,
  node: null,
  dsp: null,          // запасной путь ScriptProcessor
  timeScale: 1,
  out: new Float32Array(ENGINE_SOUND_NCH * 8192),
  n: 0,
  frac: 0,
  acc: new Float64Array(ENGINE_SOUND_CONT),
  cur: new Float64Array(ENGINE_SOUND_CONT),
  prev: new Float64Array(ENGINE_SOUND_CONT),
  imp: new Float64Array(ENGINE_SOUND_NCH - ENGINE_SOUND_CONT),
  starter: { rps: 0, amps: 0, load: 0 },
  params: {},
  paramsDirty: true,

  setParam(name, value) {
    if (this.params[name] !== value) {
      this.params[name] = value;
      this.paramsDirty = true;
    }
  },

  /** Состояние стартера на текущем подшаге (обороты якоря об/с, ток А, нагрузка на зубья). */
  setStarter(rps, amps, load) {
    const st = this.starter;
    st.rps = rps;
    st.amps = amps;
    st.load = load;
  },

  beginFrame(timeScale) {
    this.timeScale = Math.max(1e-4, timeScale);
    this.setParam("timeScale", Math.round(Math.min(1, timeScale) * 1000) / 1000);
  },

  /**
   * Один подшаг физики длительностью dtSim (модельное время). Значения источников линейно
   * интерполируются от прошлого подшага, а каждый звуковой отсчёт — среднее по своему интервалу
   * (в замедлении подшаг растягивается на много отсчётов, и ступеньки дали бы жужжание).
   */
  step(dtSim, qEx, qIn, uTh, pCyl, scrape) {
    if (!this.active) return;
    const total = (dtSim / this.timeScale) * this.sr;
    const cur = this.cur;
    const prev = this.prev;
    cur[0] = qEx; cur[1] = qIn; cur[2] = uTh; cur[3] = pCyl; cur[4] = scrape;
    cur[5] = this.starter.rps; cur[6] = this.starter.amps; cur[7] = this.starter.load;
    const acc = this.acc;
    let done = 0;
    while (done < total) {
      const part = Math.min(total - done, 1 - this.frac);
      const w = (done + part * 0.5) / total;
      for (let c = 0; c < ENGINE_SOUND_CONT; c += 1) acc[c] += (prev[c] + (cur[c] - prev[c]) * w) * part;
      this.frac += part;
      done += part;
      if (this.frac >= 1 - 1e-9) this.emit();
    }
    prev.set(cur);
  },

  impulse(kind, amp) {
    if (!this.active || !(amp > 0)) return;
    this.imp[kind] += amp;
  },

  emit() {
    if ((this.n + 1) * ENGINE_SOUND_NCH > this.out.length) {
      const bigger = new Float32Array(this.out.length * 2);
      bigger.set(this.out);
      this.out = bigger;
    }
    const o = this.n * ENGINE_SOUND_NCH;
    for (let c = 0; c < ENGINE_SOUND_CONT; c += 1) {
      this.out[o + c] = this.acc[c];
      this.acc[c] = 0;
    }
    for (let c = 0; c < ENGINE_SOUND_NCH - ENGINE_SOUND_CONT; c += 1) {
      this.out[o + ENGINE_SOUND_CONT + c] = this.imp[c];
      this.imp[c] = 0;
    }
    this.n += 1;
    this.frac = 0;
  },

  flush() {
    if (!this.active) return;
    const params = this.paramsDirty ? { ...this.params } : null;
    this.paramsDirty = false;
    if (this.n === 0 && !params) return;
    const buf = this.out.slice(0, this.n * ENGINE_SOUND_NCH);
    this.n = 0;
    if (this.node && this.node.port) {
      this.node.port.postMessage({ buf, params }, [buf.buffer]);
    } else if (this.dsp) {
      if (params) this.dsp.setParams(params);
      this.dsp.push(buf);
    }
  }
};

/** Короткая «уличная» реверберация: несколько ранних отражений и затухающий диффузный хвост. */
function createOutdoorImpulse(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.9);
  const ir = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch += 1) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      // Высокие частоты затухают быстрее: сглаживание растёт со временем.
      const k = Math.max(0.04, 0.7 * Math.exp(-t / 0.18));
      lp += k * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t / 0.16) * (t < 0.012 ? t / 0.012 : 1);
    }
    // Ранние отражения: стена дома, забор, машина рядом.
    const taps = ch === 0 ? [[0.019, 0.5], [0.041, 0.3], [0.067, 0.22]] : [[0.023, 0.45], [0.036, 0.32], [0.074, 0.2]];
    for (const [t, g] of taps) d[Math.floor(t * sr)] += g;
  }
  return ir;
}

function initEngineAudio() {
  if (engineAudio.initialized) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  engineAudio.initialized = true;
  const ctx = new AudioCtx({ latencyHint: "interactive" });
  engineAudio.ctx = ctx;
  engineSound.sr = ctx.sampleRate;

  const master = ctx.createGain();
  master.gain.value = REG.getMasterVolumeGain();
  // Как у микрофона с автоуровнем: сжимает разницу ХХ ↔ полный газ, но не «плющит» удары.
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 18;
  comp.ratio.value = 3;
  comp.attack.value = 0.004;
  comp.release.value = 0.25;
  const dry = ctx.createGain();
  dry.gain.value = 1;
  const wet = ctx.createGain();
  wet.gain.value = 0.16;
  const verb = ctx.createConvolver();
  verb.buffer = createOutdoorImpulse(ctx);
  dry.connect(comp);
  verb.connect(wet);
  wet.connect(comp);
  comp.connect(master);
  master.connect(ctx.destination);
  engineAudio.masterGain = master;
  engineAudio.compressor = comp;

  const connectSource = (node) => {
    node.connect(dry);
    node.connect(verb);
  };

  const DSP = engineSoundDspFactory();
  const useScriptProcessor = () => {
    const sp = ctx.createScriptProcessor(1024, 0, 2);
    const dsp = new DSP(ctx.sampleRate);
    sp.onaudioprocess = (e) => {
      const L = e.outputBuffer.getChannelData(0);
      const R = e.outputBuffer.getChannelData(1);
      dsp.render(L, R, L.length);
    };
    connectSource(sp);
    engineSound.dsp = dsp;
    engineSound.node = null;
    engineSound.scriptNode = sp;
    engineSound.paramsDirty = true;
    engineSound.active = true;
  };

  if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
    const src = `const EngineSoundDSP = (${engineSoundDspFactory.toString()})();
class EngineSoundProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dsp = new EngineSoundDSP(sampleRate);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.params) this.dsp.setParams(d.params);
      if (d.buf) this.dsp.push(d.buf);
    };
  }
  process(inputs, outputs) {
    const o = outputs[0];
    this.dsp.render(o[0], o[1] || o[0], o[0].length);
    return true;
  }
}
registerProcessor("engine-sound", EngineSoundProcessor);`;
    const url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
    ctx.audioWorklet.addModule(url).then(() => {
      const node = new AudioWorkletNode(ctx, "engine-sound", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      connectSource(node);
      engineSound.node = node;
      engineSound.paramsDirty = true;
      engineSound.active = true;
    }).catch(useScriptProcessor);
  } else {
    useScriptProcessor();
  }
}

connectSoundSink(engineSound);
globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.engineSound = engineSound;

export { ENGINE_SOUND_CONT, ENGINE_SOUND_NCH, createOutdoorImpulse, engineSound, engineSoundDspFactory, initEngineAudio };
