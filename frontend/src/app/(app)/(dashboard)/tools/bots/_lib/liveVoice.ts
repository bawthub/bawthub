import { queryOptions, useQuery } from "@tanstack/react-query";
import { groupByGender, type VoiceGender } from "@/app/chat/voice/voiceTags";
import { providersApi, type ProviderDescriptor } from "@/app/providers/useProviders";
import { requestJson } from "@/lib/apiClient";
import type { SelectOption } from "@/lib/ui";

/** The live speech model a bot's calls can use (TASK-4655), from `/v1/live-voice/options`. */
export interface LiveVoiceOptions {
  model: string;
  /** The account connection it needs. */
  provider: string;
  usd_per_minute: number | null;
  default_voice: string;
  voices: { id: string; name: string; language: string; region: string; presentation: string }[];
}

/** The connection live calls use. A ChatGPT or Codex sign-in can't run them. */
export const LIVE_VOICE_PROVIDER = "openai-api";

export const liveVoiceOptions = queryOptions({
  queryKey: ["live-voice-options"],
  queryFn: () => requestJson<LiveVoiceOptions>("/api/chat/proxy/v1/live-voice/options"),
  staleTime: Infinity,
});

export const useLiveVoiceOptions = () => useQuery(liveVoiceOptions);

export function liveVoiceAccount(providers: readonly ProviderDescriptor[] | null): ProviderDescriptor | undefined {
  return providers?.find((provider) => provider.id === LIVE_VOICE_PROVIDER);
}

/** Asked fresh when saving: the page may have been open since before the account changed. */
export async function liveVoiceConnected(): Promise<boolean> {
  return liveVoiceAccount(await providersApi.list())?.connection.connected ?? false;
}

const GENDERS: Partial<Record<string, VoiceGender>> = { feminine: "female", masculine: "male" };

/** The call voices by gender, in the server's order, each with its accent on a second line. */
export function callVoiceOptions(options: LiveVoiceOptions | undefined, current: string): SelectOption[] {
  const listed: SelectOption[] = groupByGender(options?.voices ?? [], (voice) => GENDERS[voice.presentation] ?? null, (voice) => ({
    value: voice.id,
    label: voice.id === options?.default_voice ? `${voice.name} · OpenAI default` : voice.name,
    description: [voice.language, voice.region].filter(Boolean).join(" · "),
  }));
  // A saved voice stays selectable when the list doesn't have it.
  return current && !listed.some((option) => option.value === current) ? [{ value: current, label: current }, ...listed] : listed;
}
