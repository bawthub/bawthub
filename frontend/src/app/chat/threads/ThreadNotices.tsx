"use client";

/**
 * TASK-259: one-line notice for the thread on screen, inside the composer
 * panel. A forked thread links back to where it branched.
 */
import { useEffect, useMemo } from "react";
import { GitBranch, Lock } from "lucide-react";
import { SessionBackLink } from "@/lib/SessionBackLink";
export { usePrivateThreadEnd } from "./usePrivateThreadEnd";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

const EMPTY: ThreadMeta[] = [];

const ROW = "@container/notice mb-1 flex w-full min-w-0 basis-full items-center gap-2 border-b pb-1 text-caption";
const LINK = "flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 font-medium hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300";

export function ThreadNotices({ botId, userId, threadId }: {
  botId: string;
  userId: string | null;
  /** Explicit thread on screen; null is the active conversation. */
  threadId: string | null;
}) {
  const scope = threadScopeKey(botId, userId);
  const threads = useThreadStore((s) => s.threadsByBot[scope]) ?? EMPTY;
  const loaded = useThreadStore((s) => !!s.loadedBots[scope]);
  const hydrateThreads = useThreadStore((s) => s.hydrateThreads);
  useEffect(() => {
    if (botId && !loaded) void hydrateThreads(botId, userId);
  }, [botId, userId, loaded, hydrateThreads]);

  const thread = useMemo(
    () => threads.find((t) => (threadId ? t.id === threadId : t.status === "active")) ?? null,
    [threads, threadId],
  );
  const parent = useMemo(
    () => (thread?.forkedFrom ? threads.find((t) => t.id === thread.forkedFrom!.sessionId) ?? null : null),
    [threads, thread],
  );

  if (thread?.private) {
    return (
      <div role="note" aria-label="Private conversation" data-private-notice={thread.id}
        className={`${ROW} border-amber-300/25 text-amber-100`}>
        <Lock aria-hidden="true" className="ml-1 h-3.5 w-3.5 shrink-0 text-amber-200" />
        <span className="min-w-0 flex-1 truncate">
          Private: <span className="@max-md/notice:sr-only">not saved to your history, </span>gone when you leave
        </span>
      </div>
    );
  }
  if (!thread?.forkedFrom) return null;
  return (
    <div role="note" aria-label="Forked conversation" data-fork-notice={thread.id}
      className={`${ROW} border-violet-300/20 text-slate-200`}>
      <GitBranch aria-hidden="true" className="ml-1 h-3.5 w-3.5 shrink-0 text-violet-200" />
      <span className="min-w-0 flex-1 truncate" title={parent?.title}>
        Forked from <span className="text-slate-300">{parent?.title ?? "an earlier conversation"}</span>
      </span>
      <SessionBackLink
        botId={botId}
        sessionId={parent?.status === "active" ? null : thread.forkedFrom.sessionId}
        messageId={thread.forkedFrom.atMessageId}
        title="Open the conversation at the message this fork started from"
        className={`${LINK} text-violet-100`}>
        View original
      </SessionBackLink>
    </div>
  );
}
