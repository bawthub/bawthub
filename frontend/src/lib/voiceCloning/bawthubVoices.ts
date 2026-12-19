/**
 * TASK-3564: the voices BawtHub ships (TASK-3563), offered in Setup as the
 * install's default voice once Pocket cloning is on. They are Pocket clones,
 * so they exist only on an install with cloning.
 */

export const BAWTHUB_VOICES = [
  { id: "pocket:bawthub-female", label: "BawtHub Female" },
  { id: "pocket:bawthub-male", label: "BawtHub Male" },
] as const;

export type BawthubVoice = (typeof BAWTHUB_VOICES)[number];

/** The shipped voices present in the catalog, in display order. */
export function availableBawthubVoices(catalog: readonly { id: string }[]): BawthubVoice[] {
  const ids = new Set(catalog.map((voice) => voice.id));
  return BAWTHUB_VOICES.filter((voice) => ids.has(voice.id));
}

/** The global `default_voice` runtime setting, "" when unset or not a string. */
export function currentDefaultVoice(settings: { settings: { key: string; value: unknown }[] } | undefined): string {
  const value = settings?.settings.find((setting) => setting.key === "default_voice")?.value;
  return typeof value === "string" ? value : "";
}
