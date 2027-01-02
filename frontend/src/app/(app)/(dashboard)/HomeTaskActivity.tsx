"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Pin } from "lucide-react";
import Link from "@/lib/AppLink";
import { TaskTag, TaskStatusBadge } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { useAppStore } from "@/lib/useAppStore";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { timeAgo } from "@/lib/dates";
import { keptQuery, startFromLastKnown, useLastKnown } from "@/lib/lastKnown";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { HOME_BOARD_HREF, TASK_HOME_QUERY_KEY, type TaskHomeReply } from "@/lib/taskHome";

const action = "focus-visible:outline-2 focus-visible:outline-sky-300 hover:bg-white/[0.05] transition-colors";
const lanes = [{ id: "doing", label: "Doing" }, { id: "needs-you", label: "Needs you" }, { id: "blocked", label: "Blocked" }] as const;

async function fetchHomeTasks(signal: AbortSignal): Promise<TaskHomeReply> {
  const response = await fetch("/api/tasks/home", failureShownByCaller({ signal, cache: "no-store" }));
  if (!response.ok) throw new Error("Task activity unavailable");
  return response.json();
}

interface CardProps {
  data?: TaskHomeReply;
  pending?: boolean;
  error?: boolean;
  refreshing?: boolean;
  retry: () => void;
  openTask: (id: string) => void;
  now: number;
  /** The newest task when this opened: only one that came after it arrives with a fade. */
  openedWith?: string | null;
}

export function HomeTaskActivityCard({ data, pending, error, refreshing, retry, openTask, now, openedWith }: CardProps) {
  return (
    <section aria-labelledby="home-task-activity-title" className="home-task-activity min-w-0 overflow-hidden rounded-2xl border border-sky-200/[0.14] bg-slate-900/60">
      <header className="home-task-activity__head flex items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3">
        <div className="home-task-activity__title min-w-0">
          <h2 id="home-task-activity-title" className="whitespace-nowrap text-reading font-semibold text-white/90">Task activity</h2>
        </div>
        <Link href={HOME_BOARD_HREF} className={`home-task-activity__board inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-label text-sky-300 ${action}`}>
          <span>Board</span> <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </header>
      {pending && !data ? (
        <div role="status" aria-label="Loading task activity" className="space-y-5 p-5">
          <span className="sr-only">Loading task activity…</span>
          {[0, 1, 2].map((index) => <div key={index} aria-hidden className="h-5 rounded-md bg-white/[0.07]" style={{ width: `${85 - index * 12}%` }} />)}
        </div>
      ) : null}
      {error ? (
        <div role="status" className="px-4 py-3 text-body text-slate-300">
          <p>{data ? "Live updates are unavailable. Showing the last loaded activity." : "Task activity is unavailable right now."}</p>
          <button type="button" disabled={refreshing} onClick={retry}
            className={`mt-2 min-h-11 rounded-lg border btn-raised btn-info px-3 text-label disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-sky-300`}>
            {refreshing ? "Retrying…" : "Try again"}
          </button>
        </div>
      ) : null}
      {data ? (
        <>
          <div aria-label="Board summary" className="home-task-activity__lanes flex items-center gap-2 border-b border-white/[0.06] px-4">
            {lanes.map(({ id, label }) => (
              <Link key={id} href={`${HOME_BOARD_HREF}&lane=${id}`}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-label text-slate-300 ${action}`}>
                <strong className="tabular-nums text-white/90">{data.counts[id]}</strong><span>{label}</span>
              </Link>
            ))}
          </div>
          {data.tasks.length ? <ol aria-label="Recent tasks" className="divide-y divide-white/[0.05]">
            {data.tasks.map((task, index) => (
              <li key={task.id} className={index === 0 && openedWith !== undefined && task.id !== openedWith ? "home-task-activity__latest" : undefined}>
                <button type="button" onClick={() => openTask(task.id)}
                  aria-label={`Open ${task.shortId}: ${task.title}. Full task details`}
                  title={task.title}
                  className={`home-task-activity__row block min-h-11 w-full px-4 py-3 text-left ${action}`}>
                  <span className="home-task-activity__line grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5">
                    <TaskTag shortId={task.shortId} />
                    <span className="home-task-activity__name col-span-2 row-start-2 min-w-0 truncate text-body font-medium leading-snug text-white/90">{task.title}</span>
                    <span className="home-task-activity__meta col-start-2 row-start-1 flex items-center justify-end gap-x-2 whitespace-nowrap">
                      <TaskStatusBadge status={task.status} />
                      {task.focused ? <span className="text-amber-200" title="Pinned focus">
                        <Pin className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">Focus</span>
                      </span> : null}
                      <time dateTime={task.updatedAt} title={new Date(task.updatedAt).toLocaleString()}
                        className="home-task-activity__time text-label tabular-nums text-slate-400">{timeAgo(task.updatedAt, now)}</time>
                    </span>
                  </span>
                  <span className="home-task-activity__summary mt-1.5 block truncate text-body leading-snug text-slate-300">
                    {task.summaryLabel ? <span className="text-slate-400">{task.summaryLabel}: </span> : null}{task.summary}
                  </span>
                </button>
              </li>
            ))}
          </ol> : <div className="border-t border-white/[0.06] px-4 py-5">
            <p className="text-body text-slate-300">No recent tasks</p>
            <p className="mt-1 text-label text-slate-400">Changes will appear here as work moves forward.</p>
          </div>}
        </>
      ) : null}
    </section>
  );
}

export default function HomeTaskActivity() {
  const user = useAppStore((state) => state.selectedUser);
  const query = useQuery({
    queryKey: [...TASK_HOME_QUERY_KEY, user], queryFn: ({ signal }) => fetchHomeTasks(signal),
    staleTime: 30_000, retry: false, ...startFromLastKnown<TaskHomeReply>(user, "task-activity"),
  });
  const { data, loaded } = keptQuery(query);
  useLastKnown("task-activity", loaded ? data : undefined);
  const [openedWith, setOpenedWith] = useState<string | null>();
  if (loaded && data && openedWith === undefined) setOpenedWith(data.tasks[0]?.id ?? null);
  const openTask = useTaskModalStore((state) => state.openTask);
  const now = useMinuteNow();
  return <HomeTaskActivityCard data={data} pending={!data && !query.isError} error={query.isError}
    refreshing={query.isFetching} retry={() => void query.refetch()} openTask={openTask}
    now={now} openedWith={openedWith} />;
}
