import { useQuery } from "@tanstack/react-query";
import { useChatStore } from "../chat/useChatStore";
import { agentsApi, BOT_ACTION_TASKS_QUERY_KEY } from "../tasks/api";
import { TaskStatusBadge, TaskTag } from "../tasks/TaskTag";
import { useTaskModalStore } from "../tasks/useTaskModalStore";

/** Mounted only inside the open action card, never alongside each avatar. */
export function BotActionTaskRows({ bot, onOpen }: { bot: string; onOpen: () => void }) {
  const turns = useChatStore((s) => s.activeTurnsByBot[bot]);
  const { data, isPending, isError } = useQuery({
    // Exact IDs, not a busy boolean: a handover can keep the bot busy.
    queryKey: [...BOT_ACTION_TASKS_QUERY_KEY, bot, turns ?? []],
    queryFn: ({ signal }) => agentsApi.botActionTasks(bot, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const available = !isError && Array.isArray(data?.assigned);
  const current = available ? data.current : null;
  const tasks = available ? (current ? [current, ...data.assigned] : data.assigned) : [];
  return (
    <section aria-label="Tasks" className="mt-2 border-t border-white/10 pt-2">
      <p className="text-caption font-semibold text-white/80">Tasks</p>
      {tasks.length ? (
        <ul className="mt-1 space-y-1">
          {tasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                title={task.title}
                className="flex min-h-11 w-full min-w-0 flex-col justify-center gap-0.5 rounded-md px-1.5 py-1 text-left hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen();
                  useTaskModalStore.getState().openTask(task.id);
                }}
              >
                <span className="flex w-full items-center gap-1.5">
                  <TaskTag shortId={task.shortId} />
                  <TaskStatusBadge status={task.status} icon={false} />
                  {task.id === current?.id && <span className="ml-auto whitespace-nowrap text-caption font-semibold text-emerald-300">Current turn</span>}
                </span>
                <span className="w-full truncate text-caption leading-snug text-white/85">{task.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="mt-1 text-caption text-white/65">
          {isPending ? "Loading tasks…" : available ? "No open assignments." : "Tasks unavailable."}
        </p>
      )}
      {available && !data.turnLinkAvailable && (
        <p className="mt-1 text-caption text-white/65">Current turn link unavailable.</p>
      )}
    </section>
  );
}
