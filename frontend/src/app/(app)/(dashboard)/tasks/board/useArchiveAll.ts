"use client";

import { useCallback, useState } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { agentsApi } from "@/app/tasks/api";
import { invalidateTaskQueries } from "@/app/tasks/taskChangedEvents";
import { changeCachedTasks } from "@/app/tasks/taskEdits";
import type { BoardScope } from "@/lib/taskBoard";
import { TASKS_GRID_QUERY_KEY } from "../_components/useTasksGrid";
import { withArchived } from "./boardModel";

/** The last Archive all, for its Undo: exactly the tasks the server archived. */
export interface ArchivedBatch {
  ids: string[];
  count: number;
  /** The archivedAt the server stamped; Undo only clears tasks still holding it. */
  archivedAt: string;
}

/** Show `ids` archived (or not) in every open view now; returns the undo. */
async function optimistic(queryClient: QueryClient, ids: ReadonlySet<string>, at: string | null): Promise<() => void> {
  await queryClient.cancelQueries({ queryKey: TASKS_GRID_QUERY_KEY });
  return changeCachedTasks(queryClient, (task) => {
    const [next] = withArchived([task], ids, at);
    return next === task ? null : { archivedAt: next.archivedAt };
  });
}

/**
 * TASK-1679: the Done lane's Archive all and its Undo. Archive all sends
 * `targets`, the cards the page counted and the person confirmed, with the
 * board scope; the server archives only those it still finds in Done, and
 * the board clears them at once. Undo unarchives the ids the server returned,
 * only while they still hold its archivedAt. Failures roll back and report
 * through `onError`. The refetch after either way covers the cards the server
 * passed over, which its task_changed event does not name.
 */
export function useArchiveAll(onError: (message: string) => void) {
  const queryClient = useQueryClient();
  const [batch, setBatch] = useState<ArchivedBatch | null>(null);
  const fail = (error: unknown) => onError(error instanceof Error ? error.message : "The task service rejected the request.");

  const archive = useMutation({
    mutationFn: ({ scope, targets }: { scope: BoardScope; targets: readonly string[] }) => agentsApi.archiveAllDone({
      ids: targets, view: scope.view, q: scope.query, project: scope.filters.project, bot: scope.filters.bot, priority: scope.filters.priority, label: scope.filters.label,
    }),
    onMutate: ({ targets }) => optimistic(queryClient, new Set(targets), new Date().toISOString()),
    onSuccess: (result) => setBatch(result.count > 0 && result.archivedAt
      ? { ids: result.tasks.map((t) => t.id), count: result.count, archivedAt: result.archivedAt }
      : null),
    onError: (error, _vars, undoArchive) => {
      undoArchive?.();
      fail(error);
    },
    onSettled: (_result, _error, { targets }) => invalidateTaskQueries(queryClient, new Set(targets)),
  });

  const undo = useMutation({
    mutationFn: (b: ArchivedBatch) => agentsApi.unarchiveTasks(b.ids, b.archivedAt),
    onMutate: (b) => optimistic(queryClient, new Set(b.ids), null),
    onSuccess: () => setBatch(null),
    onError: (error, _batch, undoUnarchive) => {
      undoUnarchive?.();
      fail(error);
    },
    onSettled: (_result, _error, b) => invalidateTaskQueries(queryClient, new Set(b.ids)),
  });

  const dismiss = useCallback(() => setBatch(null), []);
  return {
    archiveAll: (scope: BoardScope, targets: readonly string[]) => archive.mutate({ scope, targets }),
    undo: () => { if (batch) undo.mutate(batch); },
    dismiss,
    batch,
    working: archive.isPending || undo.isPending,
  };
}
