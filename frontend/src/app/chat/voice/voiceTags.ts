/** TASK-2988: the offline scan's voice tags and per-user starred voices. */
import { useCallback, useMemo, useState } from "react";
import { usePreference, usePreferences } from "@/lib/preferences";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export type VoiceGender = "male" | "female";

/** TASK-2988: the offline scan's gender tag, when it was sure. */
export function voiceGender(v: MultiProviderVoice): VoiceGender | null {
  const g = String(v.extras?.gender ?? "").toLowerCase();
  return g === "male" || g === "female" ? g : null;
}

export function voiceTagLine(v: MultiProviderVoice): string {
  const g = voiceGender(v);
  return g ? (g === "female" ? "Female" : "Male") : "";
}

/**
 * Voice menu options under Female, Male and Other headings, each keeping its
 * order (TASK-4666). Other is the voices nothing says a gender for; when that
 * is all of them, there is nothing to split and no headings.
 */
export function groupByGender<V, O extends object>(
  voices: readonly V[], genderOf: (voice: V) => VoiceGender | null, option: (voice: V) => O,
): (O & { group?: string })[] {
  const of = (gender: VoiceGender | null) => voices.filter((v) => genderOf(v) === gender).map(option);
  const female = of("female"), male = of("male"), other = of(null);
  if (!female.length && !male.length) return other;
  return [
    ...female.map((o) => ({ ...o, group: "Female" })),
    ...male.map((o) => ({ ...o, group: "Male" })),
    ...other.map((o) => ({ ...o, group: "Other" })),
  ];
}

/** A voice's star: provider and the ID the shared catalog lists it under. */
export const voiceFavoriteKey = (v: Pick<MultiProviderVoice, "provider" | "id">) => `${v.provider}:${v.id}`;

/**
 * The catalog row for a saved voice. Moshi's built-in catalog lists a saved
 * recording under its own ID, so a saved row is also matched by its file;
 * without this a star set in chat would be missing in the mixer.
 */
export function catalogVoiceOf<T extends MultiProviderVoice>(catalog: readonly T[], saved: { provider: string; id: string; path?: string }): T | undefined {
  return catalog.find((v) => v.provider === saved.provider && v.id === saved.id)
    ?? (saved.path ? catalog.find((v) => v.provider === saved.provider && v.extras?.path_on_server === saved.path) : undefined);
}

export function savedFavoriteKey(catalog: readonly MultiProviderVoice[], saved: { provider: string; id: string; path?: string }): string {
  return voiceFavoriteKey(catalogVoiceOf(catalog, saved) ?? saved);
}

/** Starred first; both halves keep the order they came in. */
export function favoritesFirst<T>(list: readonly T[], isFavorite: (item: T) => boolean): T[] {
  return [...list.filter(isFavorite), ...list.filter((item) => !isFavorite(item))];
}

const FAVORITES_KEY = ACCOUNT_PREF_KEYS.voiceFavorites;
const NONE: string[] = [];

export interface VoiceFavorites {
  has: (key: string) => boolean;
  toggle: (key: string) => void;
  /** Whether the voice was starred when this list opened: what it sorts by,
   *  so starring a row never moves it out from under the finger. */
  wasStarred: (key: string) => boolean;
}

/** Starred voices (provider:id), saved as the signed-in user's preference so
 *  they follow him to every device. */
export function useVoiceFavorites(): VoiceFavorites {
  const { loading } = usePreferences();
  const [saved, setSaved] = usePreference<string[]>(FAVORITES_KEY, NONE);
  const favorites = useMemo(() => new Set(Array.isArray(saved) ? saved : NONE), [saved]);
  const [opened, setOpened] = useState<ReadonlySet<string> | null>(null);
  if (opened === null && !loading) setOpened(favorites);
  const toggle = useCallback((key: string) => {
    const next = new Set(favorites);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSaved([...next]);
  }, [favorites, setSaved]);
  const order = opened ?? favorites;
  return useMemo(() => ({
    has: (key) => favorites.has(key), wasStarred: (key) => order.has(key), toggle,
  }), [favorites, order, toggle]);
}
