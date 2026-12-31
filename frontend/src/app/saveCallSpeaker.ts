import type { QueryClient } from "@tanstack/react-query";
import { liveVoiceOptions } from "@/app/(app)/(dashboard)/tools/bots/_lib/liveVoice";
import { narratorDefault, NARRATOR_MODEL_KEY } from "@/app/tools/narratorModel";
import { clearRuntimeSetting, fetchRuntimeSettings, runtimeSetting, saveRuntimeSetting, type SettingsScope } from "@/app/tools/runtimeSettings";
import type { Speaker } from "@/lib/wire/voice";

/**
 * TASK-4918: keep who speaks on a call as the bot's own setting ("Live calls" in Edit
 * bot), so its next call starts the same way. False when it can't be kept, for example
 * for someone who isn't an admin; the running call is as chosen either way.
 */
export async function saveCallSpeaker(client: QueryClient, slug: string, speaker: Speaker): Promise<boolean> {
  const scope: SettingsScope = { type: "bot", slug };
  try {
    if (speaker === "bot") {
      // Cleared without looking first: someone who isn't an admin reads no settings at
      // all, and only a refused change tells them apart from a bot that has none.
      await clearRuntimeSetting(client, scope, "narrates_calls");
      await clearRuntimeSetting(client, scope, "live_voice_model");
      return true;
    }
    const saved = await fetchRuntimeSettings(client, scope);
    const model = runtimeSetting(saved, "live_voice_model");
    const narrates = runtimeSetting(saved, "narrates_calls");
    if (speaker === "openai") {
      if (!model) await saveRuntimeSetting(client, scope, "live_voice_model", (await client.fetchQuery(liveVoiceOptions)).model);
      return true;
    }
    if (!narrates) {
      const own = runtimeSetting(saved, NARRATOR_MODEL_KEY);
      if (!(await narratorDefault(slug, typeof own === "string" ? own : "")).model) return false;
      await saveRuntimeSetting(client, scope, "narrates_calls", true);
    }
    // Last: it wins over the other one until it is gone.
    if (model) await clearRuntimeSetting(client, scope, "live_voice_model");
    return true;
  } catch (error) {
    console.warn("Who speaks on calls wasn't saved for this bot", error);
    return false;
  }
}
