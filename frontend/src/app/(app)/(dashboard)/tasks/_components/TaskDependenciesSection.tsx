"use client";

/**
 * Task popup "Dependencies" (TASK-1616 F3): both directions of the
 * dependency graph. "Depends on" lists the tasks this one waits for and is
 * editable; "Blocks" lists the tasks waiting for this one (edited from those
 * tasks). Each row is TaskTag + status label + title and opens that task.
 * Adding searches every task, not only the current project's: the server
 * accepts any task and rejects self-dependencies and cycles itself.
 */

import { useDeferredValue, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Plus, X } from "lucide-react";
import { agentsApi, type TaskDependencySummary } from "@/app/tasks/api";
import { TaskStatusBadge, TaskTag } from "@/app/tasks/TaskTag";

const SECTION_LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/55";
const SUBHEADING = "text-caption font-medium text-white/60";
const PICKER_RESULT_LIMIT = 8;

/** Search results the picker may offer: never the task itself or a task it already depends on. */
export function dependencyCandidates<T extends { id: string }>(results: readonly T[], taskId: string, dependsOn: readonly { id: string }[]): T[] {
  const taken = new Set([taskId, ...dependsOn.map((dep) => dep.id)]);
  return results.filter((result) => !taken.has(result.id));
}

function DependencyRow({ dep, onOpen, onRemove, busy }: {
  dep: TaskDependencySummary;
  onOpen: (id: string) => void;
  onRemove?: (id: string) => void;
  busy?: boolean;
}) {
  return (
    <li className="flex items-stretch gap-1 rounded-xl border border-white/8">
      <button
        type="button"
        onClick={() => onOpen(dep.id)}
        className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      >
        <TaskTag shortId={dep.shortId} />
        <TaskStatusBadge status={dep.status} icon={false} />
        <span className="min-w-0 basis-full text-body leading-5 text-white/85 [overflow-wrap:anywhere] sm:basis-0 sm:flex-1">{dep.title}</span>
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={() => onRemove(dep.id)}
          disabled={busy}
          aria-label={`Remove dependency on ${dep.shortId}`}
          title={`Remove dependency on ${dep.shortId}`}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-white/55 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </li>
  );
}

/**
 * Escape anywhere in the picker (input, a result, its Close button) closes
 * only the picker. Stopping propagation keeps it from reaching TaskModal's
 * window Escape handler, which would close the whole popup.
 */
export function closePickerOnEscape(
  e: { key: string; stopPropagation: () => void },
  onClose: () => void,
): void {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  onClose();
}

function DependencyPicker({ taskId, dependsOn, onPick, onClose, busy }: {
  taskId: string;
  dependsOn: readonly TaskDependencySummary[];
  onPick: (id: string) => void;
  onClose: () => void;
  busy: boolean;
}) {
  const inputId = useId();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim());
  const search = useQuery({
    queryKey: ["task-dependency-search", deferredQuery],
    queryFn: ({ signal }) => agentsApi.listTasks({ q: deferredQuery, sort: "relevance", limit: PICKER_RESULT_LIMIT + dependsOn.length + 1 }, { signal }),
    enabled: deferredQuery.length > 0,
    staleTime: 30_000,
  });
  const candidates = dependencyCandidates(search.data?.tasks ?? [], taskId, dependsOn).slice(0, PICKER_RESULT_LIMIT);

  return (
    <div
      className="space-y-2 rounded-xl border border-white/10 bg-white/[0.02] p-2"
      onKeyDown={(e) => closePickerOnEscape(e, onClose)}
    >
      <label htmlFor={inputId} className={SUBHEADING}>Add a task this one depends on</label>
      <div className="flex items-center gap-2">
        <input
          id={inputId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="TASK-123 or title words"
          className="min-h-11 w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 text-reading text-white/90 placeholder:text-white/35 focus:border-white/25 focus:outline-none sm:text-body"
          autoFocus
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dependency search"
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {deferredQuery && search.isFetching && candidates.length === 0 && (
        <p className="flex items-center gap-1.5 px-1 text-caption text-white/55"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Searching…</p>
      )}
      {search.isError && <p role="alert" className="px-1 text-caption text-red-300">Search failed. Try again.</p>}
      {deferredQuery && search.isSuccess && candidates.length === 0 && (
        <p className="px-1 text-caption text-white/55">No other tasks match.</p>
      )}
      {candidates.length > 0 && (
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(candidate.id)}
                className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-2 text-left hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <TaskTag shortId={candidate.shortId} />
                <TaskStatusBadge status={candidate.status} icon={false} />
                <span className="min-w-0 basis-full text-body leading-5 text-white/80 [overflow-wrap:anywhere] sm:basis-0 sm:flex-1">{candidate.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface TaskDependenciesSectionProps {
  taskId: string;
  dependsOn: readonly TaskDependencySummary[];
  dependedOnBy: readonly TaskDependencySummary[];
  editable: boolean;
  onOpen: (id: string) => void;
  /** Saves the full "depends on" list; rejects with the server's reason. */
  onSave: (dependsOnIds: string[]) => Promise<void>;
}

export default function TaskDependenciesSection({ taskId, dependsOn, dependedOnBy, editable, onOpen, onSave }: TaskDependenciesSectionProps) {
  const headingId = useId();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(ids);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not save the dependency.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (id: string) => {
    if (await save([...dependsOn.map((dep) => dep.id), id])) setPicking(false);
  };
  const remove = (id: string) => void save(dependsOn.filter((dep) => dep.id !== id).map((dep) => dep.id));

  const empty = dependsOn.length === 0 && dependedOnBy.length === 0;
  if (empty && !editable) return null;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 id={headingId} className={SECTION_LABEL}>Dependencies</h4>
        {editable && !picking && (
          <button
            type="button"
            onClick={() => { setError(null); setPicking(true); }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-body text-blue-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70"
          >
            <Plus className="h-4 w-4" aria-hidden /> Add
          </button>
        )}
      </div>

      {empty && !picking && <p className="text-body text-white/55">No dependencies</p>}

      {dependsOn.length > 0 && (
        <div className="space-y-1.5">
          <h5 className={SUBHEADING}>Depends on</h5>
          <ul className="space-y-1.5">
            {dependsOn.map((dep) => (
              <DependencyRow key={dep.id} dep={dep} onOpen={onOpen} onRemove={editable ? remove : undefined} busy={busy} />
            ))}
          </ul>
        </div>
      )}

      {dependedOnBy.length > 0 && (
        <div className="space-y-1.5">
          <h5 className={SUBHEADING}>Blocks</h5>
          <ul className="space-y-1.5">
            {dependedOnBy.map((dep) => <DependencyRow key={dep.id} dep={dep} onOpen={onOpen} />)}
          </ul>
        </div>
      )}

      {error && <p role="alert" className="text-body text-red-300">{error}</p>}

      {editable && picking && (
        <DependencyPicker taskId={taskId} dependsOn={dependsOn} onPick={(id) => void add(id)} onClose={() => setPicking(false)} busy={busy} />
      )}
    </section>
  );
}
