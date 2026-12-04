/**
 * Масляная система 4Т как сеть реальных каналов (дерево от насоса к узлам трения).
 * Каждый канал — объём V = A·L, заполнен на долю f от входа: масло идёт фронтом, пока канал
 * не заполнится, потом пропускает поток дальше. На развилках поток делится по долям потребителей
 * ниже по дереву (жиклёры подшипников, форсунка, постели распредвалов). Когда насос стоит,
 * каналы выше картера (стояк в ГБЦ, галерея крышки распредвалов) стекают обратно — сверху вниз.
 * В головке масло из постелей собирается в ванночку у кулачков (порожек), излишек и утечка
 * сливаются по туннелю цепи в картер.
 *
 * Сеть описывает рисовальщик (геометрия каналов — его), физика шагает её в updateOil.
 */
(function (root) {
  "use strict";
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  /**
   * def: [{ id, parent, len (м), d (м), elev, keep, cons: { key, share } }] — родитель раньше детей.
   * elev — канал выше картера (стекает на стоянке); keep — за обратным клапаном (не стекает).
   */
  function create(def, oil) {
    const segs = def.map((d) => {
      const A = (Math.PI / 4) * d.d * d.d;
      return { ...d, A, V: A * d.len, f: 1, Qin: 0, Qout: 0, kids: [], wt: 0 };
    });
    const byId = {};
    for (const s of segs) byId[s.id] = s;
    for (const s of segs) if (s.parent) byId[s.parent].kids.push(s);
    for (let i = segs.length - 1; i >= 0; i -= 1) {
      const s = segs[i];
      s.wt = (s.cons ? s.cons.share : 0) + s.kids.reduce((a, k) => a + k.wt, 0);
    }
    const Vtot = segs.reduce((a, s) => a + s.V, 0);
    const net = {
      segs, byId, Vtot,
      out: {},              // поток к потребителям, м³/с
      fill: 1,
      tray: 0,              // масло в ванночке головки, м³
      trayCap: 14e-6,       // до порожка
      drainQ: 0,            // слив из головки по туннелю цепи, м³/с
      headIn: 0,            // приток в полость головки, м³/с
      pumpQ: 0,
    };
    for (const s of segs) if (s.cons) net.out[s.cons.key] = 0;
    resetFill(net, oil ? oil.fill : 1);
    return net;
  }

  /** Начальное заполнение по старой «доле заполнения»: после стоянки ГБЦ пустая. */
  function resetFill(net, fill) {
    const full = fill >= 0.99;
    for (const s of net.segs) {
      if (full) s.f = 1;
      else if (s.elev) s.f = 0;
      else if (s.spin) s.f = 0.4;
      else s.f = s.keep || fill > 0.5 ? 1 : 0;
    }
    net.tray = full ? net.trayCap : net.trayCap * 0.6;
    updateFill(net);
  }

  function updateFill(net) {
    let v = 0;
    for (const s of net.segs) v += s.f * s.V;
    net.fill = clamp(v / net.Vtot, 0, 1);
  }

  /**
   * Шаг сети. Qin — подача насоса в магистраль за вычетом перепуска и утечек насоса, м³/с.
   * rpm — для слива канала в щеке (центробежная сила держит масло, пока вал крутится).
   */
  function step(net, oil, dt, Qin, rpm) {
    if (!(dt > 0)) return;
    if (oil.netReset) {
      // свежее масло / новый фильтр: всё сухо, кроме маслоприёмника
      for (const s of net.segs) s.f = s.keep ? 0.3 : 0;
      net.tray = 0;
      oil.netReset = false;
    }
    for (const k in net.out) net.out[k] = 0;
    for (const s of net.segs) { s.Qin = 0; s.Qout = 0; }
    const root0 = net.segs[0];
    root0.Qin = Math.max(0, Qin);
    net.pumpQ = root0.Qin;
    for (const s of net.segs) {
      let q = s.Qin;
      if (s.f < 1 && q > 0) {
        const dv = q * dt, room = (1 - s.f) * s.V;
        if (dv <= room) { s.f += dv / s.V; q = 0; } else { s.f = 1; q = (dv - room) / dt; }
      }
      s.Qout = q;
      if (q <= 0 || s.wt <= 0) continue;
      if (s.cons) net.out[s.cons.key] += (q * s.cons.share) / s.wt;
      for (const k of s.kids) k.Qin += (q * k.wt) / s.wt;
    }
    // Слив на стоянке: столб в стояке и галерее ГБЦ опускается (воздух входит через постели).
    if (Qin < 2e-8) {
      let drain = 0.12e-6 * dt;
      for (let i = net.segs.length - 1; i >= 0 && drain > 0; i -= 1) {
        const s = net.segs[i];
        if (!s.elev || s.f <= 0) continue;
        const dv = Math.min(drain, s.f * s.V);
        s.f -= dv / s.V;
        drain -= dv;
      }
    }
    for (const s of net.segs) {
      if (s.spin && rpm < 60 && s.f > 0.2) s.f = Math.max(0.2, s.f - (0.08e-6 * dt) / s.V);
    }
    // Ванночка головки: приток из постелей и форсунок кулачков, перелив через порожек + утечка.
    let qHead = 0;
    for (const s of net.segs) if (s.cons && s.cons.head) qHead += net.out[s.cons.key];
    net.headIn = qHead;
    net.tray += qHead * dt;
    let over = 0;
    if (net.tray > net.trayCap) { over = net.tray - net.trayCap; net.tray = net.trayCap; }
    const leak = Math.min(net.tray, net.tray * 0.0015 * dt); // медленная утечка мимо порожка
    net.tray -= leak;
    const dq = (over + leak) / dt;
    net.drainQ += (dq - net.drainQ) * Math.min(1, dt / 0.4);
    updateFill(net);
  }

  root.FourStrokeOil = { create, step, resetFill };
})(typeof window !== "undefined" ? window : globalThis);
