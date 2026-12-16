import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { subjectHeaders } from "@/lib/preferences";
import { STREAMING_VOICE_PREF_KEY } from "@/app/chat/voice/voicePrefs";

/**
 * Turn "Speak responses" on for the bot Setup hands you to (TASK-3012), so the
 * first chat talks back when speech was installed. Setup runs outside the
 * preferences provider, so this writes this bot's entry directly; the server
 * merges it into the existing per-bot choices. Best effort: chat still opens if it fails.
 */
export async function speakResponsesFor(slug: string, fetcher: typeof fetch = fetch): Promise<void> {
  try {
    // TASK-3288: one entry, merged on the server; never a whole-map write.
    await fetcher("/api/preferences/entry", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...subjectHeaders() },
      body: JSON.stringify({ key: STREAMING_VOICE_PREF_KEY, entry: slug, value: true }),
    });
  } catch {
    // The toggle stays off; the user can turn it on in chat.
  }
}

/** Hand off a saved Setup bot to the chat route and its shared bot catalog. */
export function useOpenSetupChat(clearWizardStorage: () => void) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return async (slug: string, options: { speak?: boolean } = {}) => {
    if (options.speak) await speakResponsesFor(slug);
    // Setup's integration panels can cache an empty catalog before creation.
    // App-shell event listeners aren't mounted here. Reset this query so chat
    // waits for the live roster instead of validating against the cached empty one.
    await queryClient.resetQueries({ queryKey: BOTS_QUERY_KEY, exact: true });
    clearWizardStorage();
    navigate(`/chat/${encodeURIComponent(slug)}`, { replace: true });
  };
}
