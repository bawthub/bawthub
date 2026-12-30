import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { groupByGender, voiceGender } from "@/app/chat/voice/voiceTags";
import { compareProviders, providerLabel, savedVoiceLabel } from "@/lib/ttsProviders";
import type { SelectOption } from "@/lib/ui";

const voiceName = (voice: MultiProviderVoice): string => voice.name || voice.id;

/**
 * Default-voice options for the bot editor, from the multi-provider catalog.
 *
 * The app default first: `appDefault` is its voice id, null when the app has
 * none, undefined while that isn't known. A stored id the catalog doesn't list (legacy Moshi ids, a
 * provider that is down) stays selectable as "Saved voice · id (not listed)",
 * so saving another field never silently clears it. Then the voices under
 * Female, Male and Other, each by provider in the playground's chip order,
 * then by name. The provider rides in the label.
 */
export function buildVoiceSelectOptions(
  voices: readonly MultiProviderVoice[],
  current: string | null | undefined,
  appDefault?: string | null,
): SelectOption[] {
  const inherited = voices.find((voice) => voice.id === appDefault);
  const opts: SelectOption[] = [{
    value: "",
    label: appDefault === null ? "None (the app has no default)" : inherited ? `App default · ${voiceName(inherited)}` : "App default",
  }];
  if (current && !voices.some((v) => v.id === current)) {
    opts.push({ value: current, label: savedVoiceLabel(current, voices) });
  }
  const sorted = [...voices].sort(
    (a, b) =>
      compareProviders(a.provider, b.provider) ||
      voiceName(a).localeCompare(voiceName(b)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return [...opts, ...groupByGender(sorted, voiceGender, (voice) => ({
    value: voice.id, label: `${voiceName(voice)} · ${providerLabel(voice.provider)}`,
  }))];
}
