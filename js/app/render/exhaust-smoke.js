import { REG } from "../../engine-core/registry.ts";
import { ctx } from "../core.js";
import { engineGeom } from "../../engine-core/two-stroke/engine-state.ts";
import { engineThermal } from "../../engine-core/two-stroke/thermal.js";
import { exhaustPipe, getExhaustPipeDiameterAt } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { getTimeScale } from "../../engine-core/two-stroke/gas-model.js";

// Регистрация в общем реестре (ссылки «вперёд», подмены, записи из других файлов).
Object.defineProperty(REG, "exhaustSmoke", { get: () => exhaustSmoke, configurable: true, enumerable: true });
REG.updateExhaustSmoke = updateExhaustSmoke;

/**
 * Шлейф выхлопа из стингера резонатора.
 *
 * Сколько и какого газа вышло из среза, берётся из 1D-модели трубы (exhaustPipe.smoke: масса,
 * доли воздуха и бензина, средние температура и скорость на срезе за кадр). Шлейф —
 * «клубы» в координатах мира (без наклона цилиндра: дым поднимается вверх, а не вдоль цилиндра):
 *   • число клубов ∝ вышедшей массе: на полном газу шлейф густой, на ХХ — редкие пухи по вспышкам;
 *   • свободная струя: начальная скорость — скорость газа на срезе, дальше струя подмешивает
 *     воздух — расширяется (полуугол ≈12°) и тормозится до скорости ветра;
 *   • ветер — встречный поток (скорость мотоцикла) сносит шлейф назад;
 *   • горячий газ всплывает (архимедова сила ∝ (T − T_атм)/T), остывая по мере разбавления;
 *   • видимость: масло двухтактной смеси (синевато-серый дым), несгоревший бензин выброшенного
 *     заряда (белёсый, гуще на богатой смеси и при пропусках), пар на холодной трубе;
 *     газ горячее ≈950 K на срезе светится — язык пламени из стингера.
 * Движение — в реальном времени (на настоящей скорости струя улетела бы за кадр), в замедлении
 * скорости масштабируются как √(замедления), чтобы клубы были видны.
 */

const SMOKE_PUFFS_PER_KG = 14000;
const SMOKE_MAX_PUFFS = 520;
const SMOKE_SPREAD = 0.22;          // рост радиуса струи на единицу пройденного пути (полуугол ≈12°)
const SMOKE_MIX_LEN_PX = 170;       // путь, на котором струя заметно тормозится подмешиванием воздуха
const SMOKE_BUOYANCY = 420;         // px/с² при (T − T_атм)/T = 1

const exhaustSmoke = { puffs: [], carry: 0, sprites: null };

function worldFromEngineLocal(x, y) {
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  if (!tilt) return { x, y };
  const cx = engineGeom.crankcaseCx;
  const cy = engineGeom.crankcaseCy;
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
}

/** Мягкие круглые спрайты: несколько оттенков дыма и пламя. */
function getSmokeSprites() {
  if (exhaustSmoke.sprites) return exhaustSmoke.sprites;
  const make = (rgb) => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 1)`);
    gr.addColorStop(0.45, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.55)`);
    gr.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return c;
  };
  exhaustSmoke.sprites = {
    // Горячий масляный дым (синевато-серый) → остывший разбавленный (светло-серый),
    // белёсый пар/бензиновый туман, пламя.
    smoke: [make([120, 128, 145]), make([150, 158, 172]), make([182, 188, 198]), make([210, 213, 218])],
    white: make([226, 228, 232]),
    flame: make([255, 150, 60])
  };
  return exhaustSmoke.sprites;
}

/** Срез стингера в мире: точка и направление оси. */
function getStingerExitWorld() {
  // Резонатор снят (engine-assembly.js): выхлоп бьёт прямо из фланца цилиндра.
  if (exhaustPipe.removed && typeof REG.getExhaustPipeBounds === "function") {
    const b = REG.getExhaustPipeBounds();
    const w = worldFromEngineLocal(b.exitX, 0.5 * (b.top + b.bottom));
    const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
    return { x: w.x, y: w.y, tx: Math.cos(tilt), ty: Math.sin(tilt), rPx: 0.5 * (b.bottom - b.top) };
  }
  const R = REG.buildExhaustPipeRoute();
  const tmp = {};
  const e = REG.getExhaustPipePoint(R.lengthMm, 0, tmp);
  const w = worldFromEngineLocal(e.x, e.y);
  const tilt = typeof REG.getCylinderTiltRad === "function" ? REG.getCylinderTiltRad() : 0;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return {
    x: w.x,
    y: w.y,
    tx: e.tx * c - e.ty * s,
    ty: e.tx * s + e.ty * c,
    rPx: 0.5 * getExhaustPipeDiameterAt(R.lengthMm) * REG.getExhaustPxPerMm()
  };
}

function updateExhaustSmoke(realDt) {
  if (!exhaustPipe.initialized) return;
  const S = exhaustSmoke;
  const sm = exhaustPipe.smoke;
  const ts = Math.max(0.01, Math.min(1, getTimeScale()));
  const speedK = Math.sqrt(ts);
  const Ta = engineThermal.ambientK;
  // Ветер относительно мотора: встречный поток (скорость мотоцикла) — назад (−x).
  const windPx = -Math.min(520, 16 * Math.max(0, engineThermal.airSpeed)) * speedK;

  // Рождение клубов по вышедшей массе.
  if (sm.m > 0) {
    const Texit = sm.mT / sm.m;
    const uExit = sm.mU / sm.m;
    const fuelFrac = sm.f / sm.m;
    const exit = getStingerExitWorld();
    // В замедлении за кадр выходит мало газа — клубов больше на килограмм, чтобы шлейф был виден.
    S.carry += sm.m * SMOKE_PUFFS_PER_KG * Math.min(12, 1 / speedK);
    let n = Math.floor(S.carry);
    S.carry -= n;
    // Густота дыма: масло (в смеси 1:50 ∝ подаче масла), белёсый туман несгоревшего бензина,
    // пар/конденсат на холодной трубе.
    const oil = 0.045 * Math.max(0.2, Math.min(1.6, engineThermal.oilSupply));
    const cold = engineThermal.T.pipe < 340 ? 0.07 * Math.min(1, (340 - engineThermal.T.pipe) / 50) : 0;
    const raw = Math.min(0.12, 1.2 * fuelFrac);
    const dens = Math.min(0.22, oil + raw + cold);
    const white = Math.min(1, (raw + cold) / Math.max(1e-3, dens));
    const v0 = Math.min(1100, 160 + 7 * Math.max(0, uExit)) * speedK;
    while (n-- > 0 && S.puffs.length < SMOKE_MAX_PUFFS) {
      const lat = (Math.random() * 2 - 1) * exit.rPx * 0.8;
      const spread = (Math.random() - 0.5) * 0.25;
      const v = v0 * (0.8 + 0.4 * Math.random());
      const back = Math.random() * v * realDt; // равномерно по кадру, а не пачкой у среза
      S.puffs.push({
        x: exit.x - exit.ty * lat + exit.tx * back,
        y: exit.y + exit.tx * lat + exit.ty * back,
        vx: (exit.tx - exit.ty * spread) * v,
        vy: (exit.ty + exit.tx * spread) * v,
        r0: exit.rPx,
        r: exit.rPx * (0.8 + 0.4 * Math.random()),
        T0: Texit,
        T: Texit,
        dens,
        white,
        life: 0,
        ttl: 1.6 + Math.random() * 1.2
      });
    }
  }
  sm.m = 0; sm.a = 0; sm.f = 0; sm.mT = 0; sm.mU = 0;

  // Движение клубов.
  const P = S.puffs;
  let w = 0;
  for (let i = 0; i < P.length; i += 1) {
    const p = P[i];
    p.life += realDt;
    const rx = p.vx - windPx;
    const ry = p.vy;
    const rel = Math.hypot(rx, ry);
    // Подмешивание воздуха: торможение относительно ветра и рост радиуса.
    const kMix = Math.min(1, (rel / SMOKE_MIX_LEN_PX) * realDt);
    p.vx -= rx * kMix;
    p.vy -= ry * kMix;
    p.r += (SMOKE_SPREAD * rel + 10 * speedK) * realDt;
    // Остывание при разбавлении (концентрация в струе ∝ (r0/r)²).
    p.T = Ta + (p.T0 - Ta) * Math.min(1, Math.pow(p.r0 / p.r, 1.6));
    p.vy -= SMOKE_BUOYANCY * speedK * Math.max(0, (p.T - Ta) / p.T) * realDt;
    p.vy -= 25 * speedK * realDt; // слабый остаточный подъём тёплого облака
    p.x += p.vx * realDt;
    p.y += p.vy * realDt;
    if (p.life < p.ttl && p.r < 420) P[w++] = p;
  }
  P.length = w;
}

function drawExhaustSmoke() {
  const P = exhaustSmoke.puffs;
  if (!P.length) return;
  const sp = getSmokeSprites();
  ctx.save();
  for (const p of P) {
    const fadeIn = Math.min(1, p.life / 0.05);
    const fadeOut = Math.max(0, 1 - p.life / p.ttl);
    // Поглощение сквозь клуб ∝ концентрация × толщина ∝ r0/r.
    const a = Math.min(0.32, p.dens * Math.pow(p.r0 / p.r, 0.9) * 1.1) * fadeIn * fadeOut;
    if (a < 0.006) continue;
    const coolK = Math.max(0, Math.min(1, (p.T - engineThermal.ambientK) / 500));
    const tone = sp.smoke[Math.min(3, Math.floor((1 - coolK) * 3.99))];
    const d = 2 * p.r;
    ctx.globalAlpha = a * (1 - 0.6 * p.white);
    ctx.drawImage(tone, p.x - p.r, p.y - p.r, d, d);
    if (p.white > 0.05) {
      ctx.globalAlpha = a * p.white;
      ctx.drawImage(sp.white, p.x - p.r, p.y - p.r, d, d);
    }
  }
  // Пламя: газ, вышедший горячее ≈950 K, светится, пока не разбавится.
  ctx.globalCompositeOperation = "lighter";
  for (const p of P) {
    if (p.T < 950) continue;
    const g = Math.min(1, (p.T - 950) / 600) * Math.max(0, 1 - p.life / 0.25);
    if (g < 0.02) continue;
    ctx.globalAlpha = 0.6 * g;
    const d = 2.4 * p.r;
    ctx.drawImage(sp.flame, p.x - 1.2 * p.r, p.y - 1.2 * p.r, d, d);
  }
  ctx.restore();
}

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};
globalThis.TwostrokeModules.exhaustSmoke = exhaustSmoke;

Object.defineProperty(REG, "exhaustSmoke", { value: exhaustSmoke, writable: false, configurable: true, enumerable: true });

export { SMOKE_BUOYANCY, SMOKE_MAX_PUFFS, SMOKE_MIX_LEN_PX, SMOKE_PUFFS_PER_KG, SMOKE_SPREAD, drawExhaustSmoke, exhaustSmoke, getSmokeSprites, getStingerExitWorld, updateExhaustSmoke, worldFromEngineLocal };
