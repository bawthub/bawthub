import { useInfiniteQuery } from "@tanstack/react-query";
import { useBotIcon, type BotIconFor } from "@/lib/bots/useBotIcon";
import { agentsApi, type AgentActivity } from "@/app/tasks/api";
import { TASK_HISTORY_ROOT } from "@/app/tasks/taskChangedEvents";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";
import { describeTaskEvent } from "@/lib/taskChangeLabels";

const PAGE = 30;

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function TaskChangeRows({ activities, botIcon }: { activities: AgentActivity[]; botIcon?: BotIconFor }) {
  return (
    <ol className="min-w-0 divide-y divide-white/[0.05]">
      {activities.map((a) => (
        <li key={a.id} className="flex min-w-0 items-baseline gap-2 py-1.5 text-label">
          <time dateTime={a.createdAt} className="w-24 shrink-0 tabular-nums text-white/45">{when(a.createdAt)}</time>
          <span className="min-w-0 flex-1 text-white/80 [overflow-wrap:anywhere]">{describeTaskEvent(a)}</span>
          {a.actorId && <span className="max-w-[30%] shrink-0 truncate text-white/45">{botIcon?.(a.actorId)} {a.actorId}</span>}
        </li>
      ))}
    </ol>
  );
}

function ChangeHistoryBody({ taskId }: { taskId: string }) {
  const botIcon = useBotIcon();
  const query = useInfiniteQuery({
    // Refreshed by task_changed events (taskChangedEvents.ts) while open.
    queryKey: [TASK_HISTORY_ROOT, taskId],
    queryFn: ({ pageParam }) => agentsApi.listActivity({ taskId, limit: PAGE, cursor: pageParam || undefined }),
    initialPageParam: "" as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  if (query.isPending) return <p data-jump-pending="Change history" className="text-label text-white/50">Loading history…</p>;
  if (query.isError) return <p className="text-label text-red-300/80">History is unavailable right now.</p>;
  const activities = query.data.pages.flatMap((p) => p.activities);
  if (activities.length === 0) return <p className="text-label text-white/50">No recorded changes yet.</p>;
  return (
    <>
      <TaskChangeRows activities={activities} botIcon={botIcon} />
      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="min-h-11 w-full rounded-lg text-label text-sky-300/80 hover:bg-white/[0.04] hover:text-sky-200 disabled:opacity-50"
        >
          {query.isFetchingNextPage ? "Loading…" : "Show older changes"}
        </button>
      )}
    </>
  );
}

/** TASK-1534: the task's change history, folded by default and fetched only when opened. */
export default function TaskChangeHistory({ taskId }: { taskId: string }) {
  return (
    <TaskHistoryDisclosure jump="Change history" label="Change history">
      <ChangeHistoryBody taskId={taskId} />
    </TaskHistoryDisclosure>
  );
}
