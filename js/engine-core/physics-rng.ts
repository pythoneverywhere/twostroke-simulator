/**
 * Генератор случайных чисел ФИЗИКИ (межцикловый разброс горения, пропуски, обратные вспышки,
 * поломки). Отдельный от Math.random, которым пользуются отрисовка, частицы и звук: иначе
 * физика зависела бы от того, что и сколько нарисовано (и включён ли звук), и один и тот же
 * заезд с одними и теми же входами давал бы разные результаты на клиенте и на сервере.
 *
 * PhysicsRng.random() — число в [0, 1); PhysicsRng.seed(n) — перезапуск последовательности
 * (например, в начале заезда — общим зерном для клиента и сервера).
 * Алгоритм mulberry32: быстрый, 32-битное состояние, одинаковый результат на любом движке JS.
 */
const DEFAULT_SEED = 0x2f6b1d3a;
let state = DEFAULT_SEED >>> 0;

export interface PhysicsRandom {
  random(): number;
  seed(n: number): void;
  getState(): number;
  setState(s: number): void;
}

function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function seed(n: number): void {
  state = (Number(n) >>> 0) || DEFAULT_SEED;
}
function getState(): number {
  return state;
}
function setState(s: number): void {
  state = s >>> 0;
}

export const PhysicsRng: PhysicsRandom = { random, seed, getState, setState };
(globalThis as unknown as { PhysicsRng: PhysicsRandom }).PhysicsRng = PhysicsRng;
