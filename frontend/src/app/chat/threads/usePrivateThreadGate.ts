"use client";

/**
 * TASK-4096: closing the tab ends a private conversation, as its bar says.
 *
 * The app ends it soon after the last tab closes (`privatePresence`). Before the
 * pane loads anything, a tab that was not in the conversation (`privateTab`)
 * checks whether another page has it open, giving a reloading one time to come
 * back. If one has, this tab joins it; if none has, it goes to the main chat and
 * the app ends the conversation.
 *
 * TASK-4335: the same look finds an address whose conversation was removed. It
 * goes to the bot's main chat and says so, instead of an empty chat that
 * refuses every message.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "@/lib/routing";
import { notify } from "@/lib/notifications/notify";
import { useAppResync } from "@/lib/appResync";
import { lookAtPrivateThread } from "./privatePresence";
import { enterPrivateThread, RELOAD_WAIT_MS, tabIsInPrivateThread, tabsInPrivateThread } from "./privateTab";
import { threadScopeKey, useThreadStore } from "./useThreadStore";

export type PrivateThreadGate = "open" | "checking" | "failed";
type Verdict = "open" | "failed";

/** Whether this tab may show the thread: a private one only while some page has it open. */
export async function checkThread(botId: string, userId: string | null, threadId: string): Promise<Verdict | "ended" | "gone"> {
  if (tabIsInPrivateThread(threadId)) return "open";
  const { getThread, lookUpThread } = useThreadStore.getState();
  try {
    const held = getThread(botId, userId, threadId);
    const found = held ? (held.private ? "private" : "saved") : await lookUpThread(botId, userId, threadId);
    // Before the user is known the server answers for its default one, whose "gone" proves nothing.
    if (found === "gone" && userId) return "gone";
    if (found !== "private") return "open";
    const isOpen = async () => Object.keys(await tabsInPrivateThread(threadId)).length > 0
      || await lookAtPrivateThread(threadId, botId, userId);
    if (!await isOpen()) {
      await new Promise((resolve) => setTimeout(resolve, RELOAD_WAIT_MS));
      if (!await isOpen()) return "ended";
    }
    enterPrivateThread(threadId);
    return "open";
  } catch { return "failed"; }
}

export function usePrivateThreadGate(botId: string, userId: string | null, threadId: string | null): {
  gate: PrivateThreadGate; retry: () => void;
} {
  const router = useRouter();
  const scope = threadScopeKey(botId, userId);
  const key = `${scope}::${threadId ?? ""}`;
  const isPrivate = useThreadStore((s) => s.threadsByBot[scope]?.find((t) => t.id === threadId)?.private);
  const [checked, setChecked] = useState<{ key: string; verdict: Verdict } | null>(null);
  // A pane already showing this user's chat stays up while it looks for a thread
  // the list doesn't have, which may be one just made or, going Back, one that
  // was removed (TASK-4368): only a private row closes it.
  const [shownTo, setShownTo] = useState<string | null>(null);
  const verdict = checked?.key === key ? checked.verdict : null;
  // A verdict lasts one visit: the conversation may be gone when the user comes Back.
  if (checked && checked.key !== key) setChecked(null);
  const known = !threadId || verdict === "open" || isPrivate === false || tabIsInPrivateThread(threadId);
  const open = known || (isPrivate === undefined && shownTo === `user:${userId ?? ""}`);
  if (open && shownTo !== `user:${userId ?? ""}`) setShownTo(`user:${userId ?? ""}`);

  const needsCheck = !known && verdict === null;
  useEffect(() => {
    if (!needsCheck || !threadId) return;
    let left = false;
    void checkThread(botId, userId, threadId).then((result) => {
      if (left) return;
      if (result === "open" || result === "failed") { setChecked({ key, verdict: result }); return; }
      notify.info(result === "gone" ? "That conversation was removed. This is the main chat."
        : "That private conversation ended when its tab closed.", { source: "chat" });
      router.replace(`/chat/${encodeURIComponent(botId)}`, { scroll: false });
    });
    return () => { left = true; };
  }, [needsCheck, botId, userId, threadId, key, router]);

  const retry = useCallback(() => setChecked((was) => (was?.verdict === "failed" ? null : was)), []);
  useAppResync(retry, verdict === "failed");
  return { gate: open ? "open" : verdict === "failed" ? "failed" : "checking", retry };
}
