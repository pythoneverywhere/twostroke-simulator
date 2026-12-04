// Короткий прогон ядра 2Т в потоке — один и тот же в Chromium (Web Worker) и в Node
// (worker_threads): заполнение поплавковой камеры, прогрев, полный газ, кик, тормоз стенда на
// 9000 об/мин. Возвращает выход ядра после каждого шага — для сравнения браузер ↔ Node
// (детерминизм, ТЗ Э9.3). Функция самодостаточна: её текст передаётся в страницу.
export async function workerProbe(core) {
  const dt = 1 / 60;
  const frames = (n, inputs) => Array.from({ length: n }, (_, i) => (i === 0 && inputs ? { dt, inputs } : { dt }));
  const outs = [];
  await core.init(null, null, null);
  outs.push(await core.stepFrames(frames(30)));
  await core.warmUp();
  outs.push(await core.stepFrames(frames(60, { actions: [{ type: "quickKick", cadence: 0 }] })));
  outs.push(await core.stepFrames(frames(60, { controls: { throttleHold: true, throttleTarget: 1 } })));
  await core.connectLoad({ kind: "brake", rpm: 9000 });
  outs.push(await core.stepFrames(frames(60)));
  return outs;
}

/** Наибольшее относительное расхождение числовых полей двух списков выходов. */
export function maxOutputDeviation(a, b) {
  let worst = 0;
  let where = "";
  const walk = (x, y, key) => {
    if (typeof x === "number" && typeof y === "number") {
      const d = x === y ? 0 : Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-300);
      if (d > worst) { worst = d; where = key; }
    } else if (x && typeof x === "object") for (const k of Object.keys(x)) walk(x[k], y?.[k], key ? `${key}.${k}` : k);
  };
  a.forEach((o, i) => walk(o, b[i], `шаг ${i}`));
  return { worst, where };
}
