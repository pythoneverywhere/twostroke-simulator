/**
 * Разбор снимка износа (формат сохранения wear.js, версия 1 — WearSnapshot из api.ts): числа —
 * в 0…1 (наработка — не меньше 0), не числа — 0, lock только у сломанного узла, причина — до 120
 * знаков, журнал — до 20 записей. Один код для загрузки в физику (wear.js) и для переноса старых
 * сохранений в профиль игрока (game/save/migrations.ts) — поэтому перенос бит в бит.
 */
import type { WearPartSnapshot, WearSnapshot } from "./api.ts";

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Узел из сохранения. */
export function normalizeWearPart(src: Record<string, unknown>): WearPartSnapshot {
  const broken = Boolean(src.broken);
  return {
    wear: clamp01(num(src.wear)),
    damage: clamp01(num(src.damage)),
    scuff: clamp01(num(src.scuff)),
    broken,
    lock: Boolean(src.lock) && broken,
    cause: typeof src.cause === "string" ? src.cause.slice(0, 120) : ""
  };
}

/**
 * Снимок из сохранения; null — не снимок версии 1. В parts — только узлы nodeIds, которые есть в
 * сохранении (отсутствующие физика не трогает). log — null, если в сохранении его нет.
 */
export function normalizeWearSnapshot(data: unknown, nodeIds: readonly string[]): (Omit<WearSnapshot, "log"> & { log: WearSnapshot["log"] | null }) | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.v !== 1) return null;
  const parts: Record<string, WearPartSnapshot> = {};
  const srcParts = d.parts as Record<string, unknown> | undefined;
  for (const id of nodeIds) {
    const src = srcParts && (srcParts[id] as Record<string, unknown> | undefined);
    if (src) parts[id] = normalizeWearPart(src);
  }
  const log = Array.isArray(d.log)
    ? (d.log as unknown[]).filter((e): e is WearSnapshot["log"][number] => Boolean(e) && typeof (e as { text?: unknown }).text === "string").slice(-20)
    : null;
  return { v: 1, hours: Math.max(0, num(d.hours)), parts, holed: clamp01(num(d.holed)), rodWear: clamp01(num(d.rodWear)), log };
}
