"use client";

/**
 * TASK-4096: closing the tab ends a private conversation, as its bar says.
 *
 * Nothing can be sent from a closing tab reliably, so the next tab to open the
 * address ends it: before the pane loads anything, a tab that was not in the
 * conversation (`privateTab`) checks whether another tab has it open. If one
 * has, this tab joins it; if none has, it is over and is deleted unseen.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "@/lib/routing";
import { notify } from "@/lib/notifications/notify";
import { useAppResync } from "@/lib/appResync";
import { endUnlessOpen, enterPrivateThread, tabIsInPrivateThread } from "./privateTab";
import { threadScopeKey, useThreadStore } from "./useThreadStore";

export type PrivateThreadGate = "open" | "checking" | "failed";
type Verdict = "open" | "failed";

/** Whether this tab may show the thread; ends a private one nobody has open. */
export async function checkThread(botId: string, userId: string | null, threadId: string): Promise<Verdict | "ended"> {
  if (tabIsInPrivateThread(threadId)) return "open";
  const { getThread, fetchPrivate, deleteThread } = useThreadStore.getState();
  try {
    const isPrivate = getThread(botId, userId, threadId)?.private ?? await fetchPrivate(botId, userId, threadId);
    if (!isPrivate) return "open";
    const ended = await endUnlessOpen(threadId, () => deleteThread(botId, userId, threadId));
    if (ended === "elsewhere") { enterPrivateThread(threadId); return "open"; }
    return ended ? "ended" : "failed";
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
  // A pane already showing this user's chat stays up when it moves to a thread
  // the list doesn't have yet, such as one just made: only a private row closes it.
  const [shownTo, setShownTo] = useState<string | null>(null);
  const verdict = checked?.key === key ? checked.verdict : null;
  const open = !threadId || verdict === "open" || isPrivate === false
    || (verdict === null && isPrivate === undefined && shownTo === `user:${userId ?? ""}`)
    || tabIsInPrivateThread(threadId);
  if (open && shownTo !== `user:${userId ?? ""}`) setShownTo(`user:${userId ?? ""}`);

  const current = useRef(key);
  useEffect(() => { current.current = key; }, [key]);
  const needsCheck = !open && verdict === null;
  useEffect(() => {
    if (!needsCheck || !threadId) return;
    void checkThread(botId, userId, threadId).then((result) => {
      if (current.current !== key) return;
      if (result !== "ended") { setChecked({ key, verdict: result }); return; }
      notify.info("That private conversation ended when its tab closed.", { source: "chat" });
      router.replace(`/chat/${encodeURIComponent(botId)}`, { scroll: false });
    });
  }, [needsCheck, botId, userId, threadId, key, router]);

  const retry = useCallback(() => setChecked((was) => (was?.verdict === "failed" ? null : was)), []);
  useAppResync(retry, verdict === "failed");
  return { gate: open ? "open" : verdict === "failed" ? "failed" : "checking", retry };
}
