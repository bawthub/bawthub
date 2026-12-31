/** TASK-3472: pure helpers for the Moshi voice mixer. */

import type { MoshiVoiceConfig, TtsVoice } from "./ttsSettingsApi";

export type Part = { voiceId: string; share: number };

/** An editable mix: `id` is "" until it's saved. Shares are whole percents summing to 100; no speed follows the site's. */
export type MixDraft = { id: string; name: string; parts: Part[]; speed: number | null };

export function mixSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

/** Shares (0–100) → weights that sum to 1, keyed by the voice's server path. */
export function mixWeights(parts: Part[], pathOf: (id: string) => string | undefined) {
  const total = parts.reduce((sum, p) => sum + p.share, 0);
  return parts.map((p) => ({ path: pathOf(p.voiceId) ?? "", weight: total > 0 ? p.share / total : 0 }));
}

/** Whole percents summing to exactly 100 (largest remainder). */
export function toPercents(weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (w / total) * 100);
  const out = raw.map((r) => Math.max(1, Math.floor(r)));
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left !== 0 && k < order.length * 4; k++) {
    const i = order[k % order.length][1];
    if (left > 0) { out[i]++; left--; } else if (out[i] > 1) { out[i]--; left++; }
  }
  return out;
}

/**
 * Set share `i` to `n` and give the rest to the other voices, keeping their
 * ratio as it was when the drag started (`anchor`), so three-way mixes don't drift.
 */
export function rebalance(shares: number[], i: number, n: number, anchor?: number[]): number[] {
  const a = anchor ?? shares;
  const others = shares.map((_, j) => j).filter((j) => j !== i);
  const min = others.length;
  const value = Math.max(1, Math.min(100 - min, Math.round(n)));
  const out = [...shares];
  out[i] = value;
  const room = 100 - value;
  if (others.length === 1) {
    out[others[0]] = room;
    return out;
  }
  const [x, y] = others;
  const ax = a[x] + a[y] > 0 ? a[x] / (a[x] + a[y]) : 0.5;
  out[x] = Math.max(1, Math.min(room - 1, Math.round(room * ax)));
  out[y] = room - out[x];
  return out;
}

export const evenShares = (count: number) => (count === 3 ? [34, 33, 33] : [50, 50]);

/** The two-voice shortcuts: the first voice's share. */
export const TWO_VOICE_SHARES = [60, 50, 40];

/** The draft with a deleted voice's slots given to the first of `standIns` not already in it. */
export function withoutVoice(draft: MixDraft, voiceId: string, standIns: string[]): MixDraft {
  if (!draft.parts.some((p) => p.voiceId === voiceId)) return draft;
  const used = new Set(draft.parts.map((p) => p.voiceId));
  const next = standIns.find((id) => id !== voiceId && !used.has(id)) ?? "";
  return { ...draft, parts: draft.parts.map((p) => (p.voiceId === voiceId ? { ...p, voiceId: next } : p)) };
}

/** A saved mix row → an editable draft; sources are matched back to voice ids by path. */
export function draftFromVoice(voice: TtsVoice<MoshiVoiceConfig>, sources: TtsVoice<MoshiVoiceConfig>[]): MixDraft {
  const mix = voice.config.mix ?? [];
  const ids = mix.map((m) => sources.find((s) => s.config.path_on_server === m.path)?.id ?? "");
  const shares = toPercents(mix.map((m) => m.weight));
  return { id: voice.id, name: voice.name, parts: ids.map((voiceId, i) => ({ voiceId, share: shares[i] })), speed: voice.config.speed ?? null };
}

/** A free `mix-<slug>` id: the slug alone, else the first numbered one not taken. */
export function mixId(name: string, taken: Set<string>): string {
  const base = `mix-${mixSlug(name) || "voice"}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export const sameDraft = (a: MixDraft, b: MixDraft) => JSON.stringify(a) === JSON.stringify(b);
