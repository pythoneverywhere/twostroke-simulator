/**
 * Загрузка и запись профиля (Э1.7). Хранилище — параметром: localStorage в браузере (Э5), сервер
 * потом (Э9), Map в тестах. Слой «Игра»: без DOM.
 */
import type { Profile } from "../profile.ts";
import { type KeyValueReader, hasLegacySave, migrateProfile, profileFromLegacyStorage } from "./migrations.ts";

export interface KeyValueStorage extends KeyValueReader {
  setItem(key: string, value: string): void;
}

export const PROFILE_STORAGE_KEY = "twostroke.profile";
/** Сюда откладывается повреждённый профиль, прежде чем собрать новый из старых ключей. */
export const PROFILE_BROKEN_BACKUP_KEY = "twostroke.profile.broken-backup";

export interface LoadedProfile {
  profile: Profile;
  /** saved — сохранённый профиль; legacy — перенесён из старых ключей; new — новый игрок. */
  source: "saved" | "legacy" | "new";
  /** Профиль был, но не прочитался (отложен в PROFILE_BROKEN_BACKUP_KEY). */
  error?: string;
}

export function serializeProfile(p: Profile): string {
  return JSON.stringify(p);
}

/** Профиль из хранилища; если его нет — перенос старых ключей (они остаются на месте). */
export function loadProfile(storage: KeyValueStorage): LoadedProfile {
  const text = storage.getItem(PROFILE_STORAGE_KEY);
  let error: string | undefined;
  if (text != null) {
    try {
      return { profile: migrateProfile(JSON.parse(text)), source: "saved" };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      storage.setItem(PROFILE_BROKEN_BACKUP_KEY, text);
    }
  }
  const legacy = hasLegacySave(storage);
  const profile = profileFromLegacyStorage(storage);
  storage.setItem(PROFILE_STORAGE_KEY, serializeProfile(profile));
  return { profile, source: legacy ? "legacy" : "new", ...(error ? { error } : {}) };
}

export function saveProfile(storage: KeyValueStorage, p: Profile): void {
  storage.setItem(PROFILE_STORAGE_KEY, serializeProfile(p));
}
