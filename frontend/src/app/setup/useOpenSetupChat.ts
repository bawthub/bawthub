import { useQueryClient } from "@tanstack/react-query";
import { AWAY_PAGE } from "@/lib/awayAccess";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { subjectHeaders } from "@/lib/preferences";
import { REASONING_FOLD_AT_END_KEY } from "@/app/chat/reasoning/reasoningWindowMode";
import { SPLIT_WIDE_QUERY, useSplitView } from "@/app/chat/useSplitView";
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

/** TASK-4077: on a new install, a reply's thinking folds as soon as the reply ends. Best effort. */
async function foldThinkingAtEnd(): Promise<void> {
  try {
    await fetch("/api/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...subjectHeaders() },
      body: JSON.stringify({ [REASONING_FOLD_AT_END_KEY]: true }),
    });
  } catch {
    // Thinking keeps its reading time instead.
  }
}

/**
 * TASK-4912: a new install's first bot is pinned, so its chat stays when they
 * open another page. A pin they already have wins, and a window too narrow to
 * show one beside a page gets none.
 */
function pinFirstBot(slug: string): void {
  const { pinnedBot, setPinnedBot } = useSplitView.getState();
  if (!pinnedBot && window.matchMedia(SPLIT_WIDE_QUERY).matches) setPinnedBot(slug);
}

/**
 * Hand off a saved Setup bot and its shared bot catalog: to the start page
 * after a new install's first setup, to using BawtHub away from home when they
 * asked for that next, otherwise to the bot's chat.
 */
export function useOpenSetupChat(clearWizardStorage: () => void, leaveSetup: (to: string) => void) {
  const queryClient = useQueryClient();

  return async (slug: string, options: { speak?: boolean; start?: boolean; away?: boolean } = {}) => {
    if (options.speak) await speakResponsesFor(slug);
    if (options.start) await foldThinkingAtEnd();
    // Setup's integration panels can cache an empty catalog before creation.
    // App-shell event listeners aren't mounted here. Reset this query so chat
    // waits for the live roster instead of validating against the cached empty one.
    await queryClient.resetQueries({ queryKey: BOTS_QUERY_KEY, exact: true });
    clearWizardStorage();
    if (options.start) pinFirstBot(slug);
    leaveSetup(options.away ? AWAY_PAGE : options.start ? "/start" : `/chat/${encodeURIComponent(slug)}`);
  };
}
