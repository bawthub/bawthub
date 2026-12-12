/** TASK-2988: the offline scan's voice tags and per-user starred voices. */
import { useMemo } from "react";
import { usePreference } from "@/lib/preferences";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";

export type VoiceGender = "male" | "female";

/** TASK-2988: the offline scan's gender tag, when it was sure. */
export function voiceGender(v: MultiProviderVoice): VoiceGender | null {
  const g = String(v.extras?.gender ?? "").toLowerCase();
  return g === "male" || g === "female" ? g : null;
}

/** How many catalog recordings the scan judged to be this same person. */
export function voiceSpeakerSize(v: MultiProviderVoice): number {
  const n = v.extras?.speaker_size;
  return typeof n === "number" ? n : 0;
}

export function voiceTagLine(v: MultiProviderVoice): string {
  const g = voiceGender(v);
  return g ? (g === "female" ? "Female" : "Male") : "";
}

const FAVORITES_KEY = "bawthub.voiceFavorites";

/** Starred voices (provider:id), saved as the signed-in user's preference so
 *  they follow him to every device. */
export function useVoiceFavorites(): [ReadonlySet<string>, (key: string) => void] {
  const [saved, setSaved] = usePreference<string[]>(FAVORITES_KEY, []);
  const favorites = useMemo(() => new Set(Array.isArray(saved) ? saved : []), [saved]);
  const toggle = (key: string) => {
    const next = new Set(favorites);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSaved([...next]);
  };
  return [favorites, toggle];
}
