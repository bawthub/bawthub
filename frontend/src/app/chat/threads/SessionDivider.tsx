"use client";

import { useEffect, useMemo, useState } from "react";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { isOrdinaryTaskLinkActivation } from "@/lib/taskLink";
import { cachedTaskTitle, loadTitle } from "../taskBinding/TaskBindingChip";
import { GitBranch, MessagesSquare } from "lucide-react";
import { SessionBackLink } from "./SessionBackLink";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

const EMPTY: ThreadMeta[] = [];
/** One metadata refresh per scope for ids the cached list doesn't know yet (a
 *  fresh /new or fork). Ids past the 200-row list stay on the neutral label. */
const refreshedFor = new Set<string>();

/**
 * TASK-2749: marks where the timeline moves into a different stored session.
 * Lives inside the row's measured box, so paging and streaming keep one anchor.
 */
export function SessionDivider({ botId, userId, sessionId }: {
  botId: string;
  userId: string | null;
  sessionId: string;
}) {
  const scope = threadScopeKey(botId, userId);
  const threads = useThreadStore((s) => s.threadsByBot[scope]) ?? EMPTY;
  const loaded = useThreadStore((s) => !!s.loadedBots[scope]);
  const hydrateThreads = useThreadStore((s) => s.hydrateThreads);
  const thread = useMemo(() => threads.find((t) => t.id === sessionId) ?? null, [threads, sessionId]);
  const parent = useMemo(
    () => (thread?.forkedFrom ? threads.find((t) => t.id === thread.forkedFrom!.sessionId) ?? null : null),
    [threads, thread],
  );
  useEffect(() => {
    if (!botId) return;
    if (!loaded) { void hydrateThreads(botId, userId); return; }
    const once = `${scope}\u0000${sessionId}`;
    if (!thread && !refreshedFor.has(once)) {
      refreshedFor.add(once);
      void hydrateThreads(botId, userId, { force: true });
    }
  }, [botId, userId, scope, sessionId, loaded, thread, hydrateThreads]);

  const taskRef = thread?.taskRef ?? null;
  const [taskTitle, setTaskTitle] = useState<string | null>(() => (taskRef ? cachedTaskTitle(taskRef) : null));
  useEffect(() => {
    if (!taskRef) return;
    let cancelled = false;
    void loadTitle(taskRef).then((title) => { if (!cancelled) setTaskTitle(title); });
    return () => { cancelled = true; };
  }, [taskRef]);

  if (taskRef) {
    const cardTitle = taskTitle && taskTitle !== taskRef ? taskTitle : null;
    return (
      <div data-session-divider={sessionId} data-card-session={taskRef} role="separator"
        aria-label={`Card session: ${taskRef}${cardTitle ? ` ${cardTitle}` : ""}`}
        className="mb-2 flex w-full min-w-0 items-center gap-3 text-caption text-slate-300">
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-cyan-300/25" />
        <a href={`/tasks/tasks/${encodeURIComponent(taskRef)}`} title={`Open ${taskRef}`}
          onClick={(event) => {
            if (!isOrdinaryTaskLinkActivation(event)) return;
            event.preventDefault();
            useTaskModalStore.getState().openTask(taskRef);
          }}
          className="inline-flex min-h-8 min-w-0 max-w-[80%] items-center gap-1.5 rounded px-1 hover:text-cyan-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
          <TaskTag shortId={taskRef} />
          {cardTitle && <span className="min-w-0 truncate">{cardTitle}</span>}
        </a>
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-cyan-300/25" />
      </div>
    );
  }

  const forked = !!thread?.forkedFrom;
  const label = thread
    ? forked ? `Fork of ${parent?.title ?? "an earlier conversation"}` : thread.title
    : "Another conversation";
  const Icon = forked ? GitBranch : MessagesSquare;
  return (
    <div data-session-divider={sessionId} role="separator" aria-label={`Conversation: ${label}`}
      className="mb-2 flex w-full min-w-0 items-center gap-3 text-caption text-slate-300">
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-cyan-300/25" />
      <SessionBackLink botId={botId} sessionId={thread?.status === "active" ? null : sessionId}
        title="Open this conversation"
        className="inline-flex min-h-8 min-w-0 max-w-[80%] items-center gap-1.5 rounded px-1 hover:text-cyan-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
        <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
      </SessionBackLink>
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-cyan-300/25" />
    </div>
  );
}
