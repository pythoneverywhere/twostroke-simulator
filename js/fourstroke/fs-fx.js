
/**
 * Эффекты поломок 4Т (как js/app/render/wear-effects.js у 2Т): вспышки, искры (металл по металлу),
 * обломки с отскоками внутри картера, ролики подшипника шатуна, звенья цепи ГРМ, витки пружины,
 * пламя из пробитой прокладки и прогоревшего клапана, дым, масляный туман, тряска сцены, баннер.
 *
 * Координаты — мир рисунка 4Т (мм, ось y вверх, начало — ось коленвала). События приходят из физики
 * (st.fx: {kind, side, title, cause, big}); геометрию точек (днище, клапаны, шатунная шейка, стык
 * головки…) каждый кадр отдаёт fs-render. Обломки ложатся на дно картера и лежат там, пока
 * сломанную деталь не заменят.
 */
(function (root) {
  "use strict";
  const TAU = Math.PI * 2;
  const G_MM = 9810;
  const MAX = 900;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  const fx = { parts: [], flashes: [], shake: 0, contT: 0 };

  function spawn(p) {
    if (fx.parts.length >= MAX) {
      const i = fx.parts.findIndex((q) => !q.persist);
      fx.parts.splice(i >= 0 ? i : 0, 1);
    }
    fx.parts.push(Object.assign({ vx: 0, vy: 0, rot: rnd(0, TAU), vr: rnd(-20, 20), age: 0, life: 1, size: 1.5, g: G_MM, drag: 0.3, inside: false, persist: null, settled: false, color: null }, p));
  }
  function shardVerts(size) {
    const n = 3 + Math.floor(Math.random() * 3);
    const v = [];
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * TAU + rnd(-0.4, 0.4);
      const r = size * rnd(0.45, 1);
      v.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }
    return v;
  }
  function sparks(c, n, speed = 900, o = {}) {
    speed *= 0.55;
    for (let i = 0; i < n; i += 1) {
      const a = o.dir != null ? o.dir + rnd(-(o.spread ?? 0.8), o.spread ?? 0.8) : rnd(0, TAU);
      const v = speed * rnd(0.3, 1);
      spawn({ type: "spark", x: c.x, y: c.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(0.3, 0.9), g: G_MM * 0.5, drag: 3.2, inside: o.inside ?? true, zone: o.zone, size: rnd(0.7, 1.4) });
    }
  }
  function shards(c, n, o = {}) {
    for (let i = 0; i < n; i += 1) {
      const a = o.dir != null ? o.dir + rnd(-(o.spread ?? 1), o.spread ?? 1) : rnd(0, TAU);
      const v = (o.speed ?? 500) * rnd(0.3, 1);
      const size = (o.size ?? 2) * rnd(0.6, 1.2);
      spawn({
        type: o.type || "shard", x: c.x + rnd(-1, 1), y: c.y + rnd(-1, 1), vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        vr: rnd(-25, 25), size, verts: shardVerts(size), life: o.persist ? 1e9 : rnd(1.5, 3), drag: 0.25,
        inside: o.inside ?? true, zone: o.zone, persist: o.persist || null, color: o.color || [190, 196, 208],
      });
    }
  }
  function smoke(c, n, o = {}) {
    for (let i = 0; i < n; i += 1) {
      const a = o.dir != null ? o.dir + rnd(-0.7, 0.7) : rnd(0, TAU);
      const v = (o.speed ?? 60) * rnd(0.3, 1);
      spawn({ type: o.type || "smoke", x: c.x, y: c.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v + 20, life: o.life ?? rnd(1.2, 2.4), g: o.g ?? -60, drag: 1.2,  size: (o.size ?? 6) * rnd(1, 2), color: o.color || [70, 70, 76], inside: false });
    }
  }
  function flame(c, dir, n, speed = 420, spread = 0.35) {
    for (let i = 0; i < n; i += 1) {
      const a = dir + rnd(-spread, spread);
      const v = speed * rnd(0.4, 1);
      spawn({ type: "flame", x: c.x, y: c.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(0.25, 0.6), g: -900, drag: 7, size: rnd(4, 9), inside: false });
    }
  }
  function flash(c, r, k = 1) { fx.flashes.push({ x: c.x, y: c.y, r: r * 1.6, k, age: 0, life: 0.5 }); }
  function shake(mm) { fx.shake = Math.max(fx.shake, mm); }

  /** Событие физики → эффект. G — точки рисунка на этот кадр. */
  function trigger(ev, G) {
    const side = ev.side === "in" ? G.valveIn : G.valveEx;
    switch (ev.kind) {
      case "valveHit":
        flash(side, 28, 1.2);
        sparks(side, 45, 1100, { dir: -Math.PI / 2, spread: 1.4 });
        shards(side, 5, { size: 1.4, speed: 260, persist: ev.side === "in" ? "valvesIn" : "valvesEx", color: [200, 204, 214] });
        shards(G.crown, 4, { size: 1.2, speed: 380, color: [210, 214, 224] });
        shake(2.5);
        break;
      case "valveTouch":
        sparks(side, 6, 600, { dir: -Math.PI / 2, spread: 1.2 });
        break;
      case "knock":
        flash(G.crown, 14, 0.5);
        sparks(G.crown, 3, 500, { dir: Math.PI / 2, spread: 1.4 });
        shake(0.35);
        break;
      case "headHit":
        sparks(G.crownL, 8, 700); sparks(G.crownR, 8, 700);
        shake(0.8);
        break;
      case "scuff":
        sparks(G.wallL, 12, 600, { dir: 0, spread: 1 }); sparks(G.wallR, 12, 600, { dir: Math.PI, spread: 1 });
        smoke(G.crown, 3, { speed: 30, size: 4, color: [90, 86, 80] });
        if (ev.big) { flash(G.crown, 40, 1.2); shards(G.crown, 10, { size: 1.6, speed: 300, persist: "rings", color: [205, 205, 195] }); shake(6); }
        break;
      case "pistonHole":
        flash(G.crown, 36, 1.3);
        flame(G.crownUnder, -Math.PI / 2 + G.tilt, 50, 520, 0.4);
        shards(G.crownUnder, 12, { size: 1.6, speed: 420, persist: "rings", color: [230, 180, 130] });
        smoke(G.crownUnder, 14, { speed: 60, size: 7, color: [60, 58, 60] });
        shake(5);
        break;
      case "gasket":
        flash(G.jointL, 24, 1); flash(G.jointR, 24, 1);
        flame(G.jointL, Math.PI + G.tilt, 50, 700); flame(G.jointR, G.tilt, 50, 700);
        smoke(G.jointR, 10, { dir: 0, speed: 90, color: [80, 80, 86] });
        shake(4);
        break;
      case "bigEnd":
        flash(G.pin, 50, 1.4);
        shards(G.pin, 14, { type: "roller", size: 1.6, speed: 900, persist: "bigEnd", color: [196, 202, 214] });
        shards(G.pin, 8, { size: 1.4, speed: 600, persist: "bigEnd", color: [150, 120, 70] });
        sparks(G.pin, 80, 1300);
        smoke(G.crank, 10, { speed: 50, color: [60, 60, 66] });
        shake(10);
        break;
      case "rod":
        flash(G.rodMid, 70, 1.6);
        shards(G.rodMid, 18, { size: 2.4, speed: 1100, persist: "rod", color: [160, 168, 182] });
        shards(G.pin, 10, { type: "roller", size: 1.6, speed: 900, persist: "rod", color: [196, 202, 214] });
        sparks(G.rodMid, 120, 1600);
        smoke(G.caseHole, 20, { speed: 120, dir: G.caseHoleDir, size: 8, color: [56, 56, 62] });
        smoke(G.caseHole, 18, { type: "mist", speed: 260, dir: G.caseHoleDir, size: 3, life: 1.4, g: G_MM * 0.3, color: [150, 120, 60] });
        shake(16);
        break;
      case "cams":
        flash(G.camIn, 26, 1); flash(G.camEx, 26, 1);
        sparks(G.camIn, 30, 800); sparks(G.camEx, 30, 800);
        smoke(G.camIn, 12, { speed: 40, color: [70, 64, 60] });
        shards(G.camEx, 4, { zone: "head", size: 1.2, speed: 150, persist: "cams", color: [120, 100, 90] });
        shake(8);
        break;
      case "chainSnap":
        flash(G.sprocket, 40, 1.3);
        shards(G.sprocket, 22, { type: "link", size: 2.6, speed: 900, persist: "chain", color: [150, 158, 172] });
        sparks(G.sprocket, 70, 1200);
        shake(9);
        break;
      case "chainSkip":
        sparks(G.sprocket, 30, 900);
        shake(3);
        break;
      case "spring":
        flash(ev.side === "in" ? G.springIn : G.springEx, 20, 1);
        shards(ev.side === "in" ? G.springIn : G.springEx, 4, { type: "coil", zone: "head", size: 2.2, speed: 150, persist: ev.side === "in" ? "springsIn" : "springsEx", color: [143, 180, 212] });
        sparks(ev.side === "in" ? G.springIn : G.springEx, 20, 600);
        shake(3);
        break;
      case "burnt":
        flash(G.valveEx, 24, 1.2);
        flame(G.exPort, G.exDir, 40, 600);
        shards(G.valveEx, 3, { size: 1, speed: 150, persist: "valvesEx", color: [230, 170, 110] });
        shake(2);
        break;
      case "plug":
        smoke(G.plug, 8, { speed: 30, size: 3, color: [30, 30, 32] });
        break;
      default:
        break;
    }
  }

  /** Непрерывные проявления: пламя из пробитого стыка, туман из пробитого картера, искры от удара. */
  function continuous(st, G, dt, ts) {
    const P = st.wear.parts;
    const rpm = Math.abs(st.omega) * 60 / TAU;
    const running = rpm > 300;
    const k = dt * ts;
    if (!running || k <= 0) return;
    if (P.gasket.broken || P.gasket.damage > 0.6) {
      const rate = (P.gasket.broken ? 120 : 25) * (rpm / 6000) * k;
      for (let i = 0; i < rate; i += 1) {
        if (Math.random() < 0.5) flame(G.jointL, Math.PI + G.tilt, 1, 500, 0.5); else flame(G.jointR, G.tilt, 1, 500, 0.5);
      }
    }
    if (P.rings.broken && P.rings.cause.includes("днище") && Math.random() < 40 * k) smoke(G.breather, 1, { speed: 40, dir: Math.PI / 2, size: 6, color: [110, 110, 120] });
    if (st.vex.burnt > 0.1 && Math.random() < 30 * k) flame(G.exPort, G.exDir, 1, 500);
    if (P.bigEnd.wear > 0.6 && Math.random() < 20 * (P.bigEnd.wear - 0.6) * k) sparks(G.pin, 2, 500);
  }

  function step(dt, ts, G) {
    const k = dt * ts;
    fx.shake *= Math.exp(-dt * 6);
    if (fx.shake < 0.02) fx.shake = 0;
    for (let i = fx.flashes.length - 1; i >= 0; i -= 1) {
      const f = fx.flashes[i];
      f.age += dt;
      if (f.age > f.life) fx.flashes.splice(i, 1);
    }
    if (k <= 0) return;
    const R = G.caseR - 1.5;
    for (let i = fx.parts.length - 1; i >= 0; i -= 1) {
      const p = fx.parts[i];
      if (p.settled) continue;
      p.age += k;
      if (p.age > p.life) { fx.parts.splice(i, 1); continue; }
      const sub = Math.max(1, Math.ceil(k / 0.004));
      const h = k / sub;
      for (let s = 0; s < sub; s += 1) {
        p.vy -= p.g * h;
        const dr = Math.exp(-p.drag * h);
        p.vx *= dr; p.vy *= dr;
        p.x += p.vx * h; p.y += p.vy * h;
        p.rot += p.vr * h;
        if (!p.inside) continue;
        if (p.zone === "head") {
          // ванночка распредвалов в головке
          if (p.y < G.headFloorY + p.size * 0.5) {
            p.y = G.headFloorY + p.size * 0.5;
            p.vy = Math.abs(p.vy) * 0.25; p.vx *= 0.5; p.vr *= 0.5;
            if (Math.abs(p.vy) < 60 && Math.abs(p.vx) < 60) { if (p.persist) { p.settled = true; p.vx = p.vy = 0; } else p.life = Math.min(p.life, p.age + 0.6); }
          }
          if (p.x < G.headX0) { p.x = G.headX0; p.vx = Math.abs(p.vx) * 0.4; }
          if (p.x > G.headX1) { p.x = G.headX1; p.vx = -Math.abs(p.vx) * 0.4; }
          continue;
        }
        // дно поддона
        if (p.y < G.floorY + p.size * 0.5 && p.x > G.sumpX0 && p.x < G.sumpX1) {
          p.y = G.floorY + p.size * 0.5;
          if (p.type === "spark") { p.vy = Math.abs(p.vy) * 0.3; p.vx *= 0.6; continue; }
          p.vy = Math.abs(p.vy) * 0.25; p.vx *= 0.5; p.vr *= 0.5;
          if (Math.abs(p.vy) < 60 && Math.abs(p.vx) < 60) {
            if (p.persist) { p.settled = true; p.vx = p.vy = 0; } else p.life = Math.min(p.life, p.age + 0.6);
          }
          continue;
        }
        // стенки картера (круг) — отскок, пока частица ниже цилиндра
        const d = Math.hypot(p.x, p.y);
        if (p.y < 40 && d > R && p.y > G.floorY + 6) {
          const nxv = p.x / d, nyv = p.y / d;
          p.x = nxv * R; p.y = nyv * R;
          const vn = p.vx * nxv + p.vy * nyv;
          if (vn > 0) { p.vx -= 1.6 * vn * nxv; p.vy -= 1.6 * vn * nyv; }
        }
        if (p.x < G.sumpX0 + 1 && p.y < 0) { p.x = G.sumpX0 + 1; p.vx = Math.abs(p.vx) * 0.4; }
        if (p.x > G.sumpX1 - 1 && p.y < 0) { p.x = G.sumpX1 - 1; p.vx = -Math.abs(p.vx) * 0.4; }
      }
    }
  }

  function draw(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const f of fx.flashes) {
      const t = f.age / f.life;
      const a = (1 - t) * 0.85 * f.k;
      const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * (0.6 + 0.6 * t));
      g.addColorStop(0, `rgba(255,250,220,${Math.min(1, a)})`);
      g.addColorStop(0.35, `rgba(255,190,90,${a * 0.6})`);
      g.addColorStop(1, "rgba(255,120,40,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r * 1.2, 0, TAU);
      ctx.fill();
    }
    for (const p of fx.parts) {
      if (p.type !== "spark" && p.type !== "flame") continue;
      drawOne(ctx, p);
    }
    ctx.restore();
    for (const p of fx.parts) {
      if (p.type === "spark" || p.type === "flame") continue;
      drawOne(ctx, p);
    }
  }
  function drawOne(ctx, p) {
    {
      const life = p.persist ? 1 : clamp(1 - p.age / p.life, 0, 1);
      switch (p.type) {
        case "spark": {
          const v = Math.hypot(p.vx, p.vy) || 1;
          const L = Math.min(10, v * 0.01);
          ctx.strokeStyle = `rgba(255,${200 + 55 * life | 0},${120 * life | 0},${life})`;
          ctx.lineWidth = p.size;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - (p.vx / v) * L, p.y - (p.vy / v) * L);
          ctx.stroke();
          break;
        }
        case "flame": {
          const t = p.age / p.life;
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
          g.addColorStop(0, `rgba(255,240,180,${0.9 * (1 - t)})`);
          g.addColorStop(0.5, `rgba(255,140,40,${0.6 * (1 - t)})`);
          g.addColorStop(1, "rgba(200,40,10,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 + t), 0, TAU);
          ctx.fill();
          break;
        }
        case "smoke":
        case "mist": {
          const t = p.age / p.life;
          const c = p.color;
          ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${(p.type === "mist" ? 0.55 : 0.4) * (1 - t)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 + 1.5 * t), 0, TAU);
          ctx.fill();
          break;
        }
        case "roller": {
          ctx.save();
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.fillStyle = `rgb(${p.color.join(",")})`;
          ctx.fillRect(-p.size * 1.6, -p.size * 0.55, p.size * 3.2, p.size * 1.1);
          ctx.strokeStyle = "rgba(20,24,32,0.8)"; ctx.lineWidth = 0.25;
          ctx.strokeRect(-p.size * 1.6, -p.size * 0.55, p.size * 3.2, p.size * 1.1);
          ctx.restore();
          break;
        }
        case "link": {
          ctx.save();
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.fillStyle = `rgb(${p.color.join(",")})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * 1.3, p.size * 0.6, 0, 0, TAU);
          ctx.fill();
          ctx.fillStyle = "#2a2f39";
          ctx.beginPath(); ctx.arc(-p.size * 0.6, 0, p.size * 0.28, 0, TAU); ctx.arc(p.size * 0.6, 0, p.size * 0.28, 0, TAU); ctx.fill();
          ctx.restore();
          break;
        }
        case "coil": {
          ctx.save();
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.strokeStyle = `rgb(${p.color.join(",")})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          for (let i = 0; i <= 16; i += 1) { const a = (i / 16) * TAU * 1.3; const q = { x: (i / 16 - 0.5) * p.size * 2, y: Math.sin(a) * p.size * 0.7 }; if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); }
          ctx.stroke();
          ctx.restore();
          break;
        }
        default: {
          ctx.save();
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          const c = p.color;
          ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${life})`;
          ctx.beginPath();
          p.verts.forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = `rgba(20,24,32,${0.7 * life})`; ctx.lineWidth = 0.25;
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }

  /** Убрать обломки детали после её замены. */
  function clearPart(key) { fx.parts = fx.parts.filter((p) => p.persist !== key); }
  function clearAll() { fx.parts = fx.parts.filter((p) => !p.persist); }
  /** Тряска сцены, мм. */
  function shakeOffset() {
    const a = fx.shake;
    return a > 0 ? { x: rnd(-a, a), y: rnd(-a, a) } : { x: 0, y: 0 };
  }

  /** Кадр: разобрать события физики, непрерывные эффекты, движение. */
  function frame(st, G, dt, ts, onBig) {
    while (st.fx.length) {
      const ev = st.fx.shift();
      trigger(ev, G);
      if (ev.big && onBig) onBig(ev);
    }
    continuous(st, G, dt, ts);
    step(dt, ts, G);
  }

  root.FourStrokeFX = { frame, draw, clearPart, clearAll, shakeOffset, trigger, state: fx };
})(typeof window !== "undefined" ? window : globalThis);
