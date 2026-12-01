import { useEffect, useState } from "react";
import type { Message } from "../messageTypes";
import type { SessionResumption } from "./sessionResumption";
import { subscribeSessionResumed } from "./sessionResumptionEvents";
import { normalizeThread, threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

const EMPTY_THREADS: ThreadMeta[] = [];

interface View {
  scope: string;
  sessionId: string | null;
  /** null means continuous mode, not the active/default row's explicit lens. */
  previousSessionId: string | null;
  navigated: boolean;
  receipt: SessionResumption | null;
  dismissed: boolean;
}

export function earlierSessionView(scope: string, sessionId: string | null): View {
  return { scope, sessionId, previousSessionId: null, navigated: false, receipt: null, dismissed: false };
}

export function advanceEarlierSessionView(view: View, scope: string, sessionId: string | null): View {
  if (scope !== view.scope) return earlierSessionView(scope, sessionId);
  if (sessionId === view.sessionId) return view;
  return { ...earlierSessionView(scope, sessionId), navigated: true, previousSessionId: view.sessionId };
}

export function earlierSessionContext(view: View, threads: ThreadMeta[], messages: Message[]) {
  const activeId = threads.find(thread => thread.status === "active")?.id;
  const thread = threads.find(item => item.id === view.sessionId);
  // The active row is the server's default/latest session, NOT an inference
  // pointer inferred from browsing. An accepted archived resume stays explicit.
  if (!view.sessionId || !thread || view.sessionId === activeId || view.dismissed) return null;
  let receipt = view.receipt;
  // On a fresh deep link/reload we can recover the accepted Back target from
  // history. During navigation, old receipts must not replace the view we left.
  if (!view.navigated && !receipt) {
    for (const message of messages) {
      const candidate = message.role === "user" ? message.sessionResumption : null;
      if (candidate?.sessionId === view.sessionId && (!receipt || candidate.acceptedAt > receipt.acceptedAt)) receipt = candidate;
    }
  }
  const backSessionId = receipt?.previousSessionId ?? view.previousSessionId;
  if (backSessionId === view.sessionId) return null;
  const startedAt = Date.parse(thread.startedAt) / 1000;
  return {
    sessionId: view.sessionId,
    backSessionId,
    title: thread?.title ?? receipt?.title ?? null,
    sessionStartedAt: Number.isFinite(startedAt) ? startedAt : receipt?.sessionStartedAt ?? null,
  };
}

/** UI-only navigation memory: never activates a session or changes send binding. */
export function useEarlierSession({ botId, userId, sessionId, messages }: {
  botId: string;
  userId: string | null;
  sessionId: string | null;
  messages: Message[];
}) {
  const scope = threadScopeKey(botId, userId);
  const threads = useThreadStore(state => state.threadsByBot[scope]) ?? EMPTY_THREADS;
  const hydrate = useThreadStore(state => state.hydrateThreads);
  const listedThread = threads.find(thread => thread.id === sessionId);
  const [detail, setDetail] = useState<{ scope: string; thread: ThreadMeta } | null>(null);
  const [storedView, setView] = useState(() => earlierSessionView(scope, sessionId));
  const view = advanceEarlierSessionView(storedView, scope, sessionId);
  // Adjust only when the route/scope changes, before children see stale origin
  // or dismissal. This conditional converges in one render, without an effect.
  if (storedView !== view) setView(view);
  useEffect(() => { void hydrate(botId, userId); }, [botId, userId, sessionId, hydrate]);
  // The switcher's list is bounded to200 rows. Deep links to older sessions
  // still need scoped metadata; do not use another user's stale message title.
  useEffect(() => {
    if (!botId || !sessionId || listedThread) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ bot_id: botId });
    if (userId) query.set("user", userId);
    void fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}?${query}`, {
      signal: controller.signal, cache: "no-store",
    }).then(async response => {
      if (!response.ok) return;
      const raw: Parameters<typeof normalizeThread>[0] = await response.json();
      if (!controller.signal.aborted && raw.id === sessionId && raw.bot_id === botId && raw.status !== "deleted") {
        setDetail({ scope, thread: normalizeThread(raw) });
      }
    }).catch(() => { /* Missing/deleted/unavailable session: no misleading strip. */ });
    return () => controller.abort();
  }, [botId, userId, sessionId, scope, listedThread]);
  useEffect(() => subscribeSessionResumed(event => {
    if (event.botId !== botId || event.userId !== userId || event.receipt.sessionId !== sessionId) return;
    setView(previous => ({
      ...advanceEarlierSessionView(previous, scope, sessionId),
      receipt: event.receipt,
    }));
  }), [botId, userId, sessionId, scope]);
  return {
    context: earlierSessionContext(view, !listedThread && detail?.scope === scope && detail.thread.id === sessionId
      ? [...threads, detail.thread] : threads, messages),
    dismiss: () => setView({ ...view, dismissed: true }),
  };
}
