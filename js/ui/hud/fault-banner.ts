/**
 * Сбои физики не прячутся (ТЗ Э1.12): каждый сбой — баннер поверх сцены и строка в консоли со
 * стеком. Общее для 2Т (app/bootstrap/orchestrator.js) и 4Т (fourstroke/fs-mode.js, до Э8).
 *
 * Сбои часто идут сериями (ошибка повторяется на каждом кадре). Серия — сбои с промежутком меньше
 * BURST_GAP_MS. Баннер обновляется на каждом сбое (номер и последняя ошибка). Консоль: на сервере
 * разработки — каждый сбой; в собранной версии — первый сбой серии полностью (со стеком), а дальше
 * не чаще раза в BURST_GAP_MS — строка «ещё N сбоев» (иначе 60 строк в секунду забивают консоль).
 */

const BURST_GAP_MS = 2000;

/** Сервер разработки (vite dev). В стенде Node и в эталонах import.meta.env нет — как собранная версия. */
const DEV_LOUD_FAULTS = Boolean(import.meta.env && import.meta.env.DEV);

interface FaultCounter {
  /** Всего сбоев с загрузки страницы. */
  faults: number;
  /** Номер сбоя в текущей серии (1 — первый). */
  burst: number;
  lastFaultMs: number;
  /** Когда последний раз писали в консоль (собранная версия). */
  lastLogMs: number;
  /** Сбоев с последней строки в консоли (собранная версия). */
  unlogged: number;
  lastMessage: string;
}

function createFaultCounter(): FaultCounter {
  return { faults: 0, burst: 0, lastFaultMs: -1e9, lastLogMs: -1e9, unlogged: 0, lastMessage: "" };
}

/** Сообщение поверх сцены (сбой и что с ним сделано). Клик закрывает. */
function showFaultBanner(text: string): void {
  let el = document.getElementById("faultBanner");
  if (!el) {
    el = document.createElement("div");
    el.id = "faultBanner";
    el.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99;max-width:min(720px,92vw);"
      + "padding:10px 14px;border-radius:10px;background:rgba(120,30,30,.92);color:#fff;font:13px/1.4 system-ui,sans-serif;"
      + "white-space:pre-line;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.4)";
    el.title = "Нажмите, чтобы закрыть";
    const banner = el;
    el.addEventListener("click", () => banner.remove());
    document.body.appendChild(el);
  }
  el.textContent = text;
}

function errorText(err: unknown): string {
  if (!err) return "";
  return err instanceof Error ? err.message : String(err);
}

/**
 * Учесть сбой: счётчики, консоль, баннер. Возвращает номер сбоя в серии.
 *  label  — чей сбой («Симуляция 2Т», «4Т»);
 *  reason — что случилось («исключение в шаге физики», «NaN в физике»);
 *  state  — для NaN без исключения (стека нет): что «взорвалось» (обороты, угол, ω);
 *  action — что сделано («симуляция сброшена»).
 */
function reportPhysicsFault(c: FaultCounter, label: string, reason: string, err: unknown, state: string, action: string): number {
  const now = performance.now();
  c.faults += 1;
  if (now - c.lastFaultMs > BURST_GAP_MS) c.burst = 0;
  c.burst += 1;
  c.lastFaultMs = now;
  const msg = err ? `${reason}: ${errorText(err)}` : reason;
  c.lastMessage = msg;
  const stack = err instanceof Error && err.stack ? err.stack : (err ? String(err) : "");
  const full = `${label}: сбой физики №${c.faults} — ${action}: ${reason}${state ? ` (${state})` : ""}\n${stack}`;
  if (DEV_LOUD_FAULTS || c.burst === 1) {
    console.error(full);
    c.lastLogMs = now;
    c.unlogged = 0;
  } else {
    c.unlogged += 1;
    if (now - c.lastLogMs > BURST_GAP_MS) {
      console.error(`${label}: ещё ${c.unlogged} сбоев физики подряд (всего ${c.faults}), последний — ${msg}\n${stack}`);
      c.lastLogMs = now;
      c.unlogged = 0;
    }
  }
  const series = c.burst > 1 ? `, ${c.burst}-й подряд` : "";
  showFaultBanner(`${label}: сбой физики №${c.faults}${series} — ${action}. Подробности — в консоли.\n${msg}`);
  return c.burst;
}

export { DEV_LOUD_FAULTS, createFaultCounter, reportPhysicsFault, showFaultBanner };
export type { FaultCounter };
