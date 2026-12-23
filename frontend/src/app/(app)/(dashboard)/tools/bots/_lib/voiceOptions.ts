import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { compareProviders, providerLabel, savedVoiceLabel } from "@/lib/ttsProviders";
import type { SelectOption } from "@/lib/ui";

const voiceName = (voice: MultiProviderVoice): string => voice.name || voice.id;

/**
 * Default-voice options for the bot editor, from the multi-provider catalog.
 *
 * `(none)` first. A stored id the catalog doesn't list (legacy Moshi ids, a
 * provider that is down) stays selectable as "Saved voice · id (not listed)",
 * so saving another field never silently clears it. Then voices by provider in
 * the playground's chip order, then by name. `SelectOption` has no groups,
 * so the provider rides in the label.
 */
export function buildVoiceSelectOptions(
  voices: readonly MultiProviderVoice[],
  current: string | null | undefined,
): SelectOption[] {
  const opts: SelectOption[] = [{ value: "", label: "(none)" }];
  if (current && !voices.some((v) => v.id === current)) {
    opts.push({ value: current, label: savedVoiceLabel(current, voices) });
  }
  const sorted = [...voices].sort(
    (a, b) =>
      compareProviders(a.provider, b.provider) ||
      voiceName(a).localeCompare(voiceName(b)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const voice of sorted) {
    opts.push({ value: voice.id, label: `${voiceName(voice)} · ${providerLabel(voice.provider)}` });
  }
  return opts;
}
