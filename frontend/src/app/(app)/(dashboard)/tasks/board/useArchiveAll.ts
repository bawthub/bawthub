"use client";

import { useCallback, useState } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { agentsApi } from "@/app/tasks/api";
import type { BoardScope } from "@/lib/taskBoard";
import { TASKS_GRID_QUERY_KEY, type AllTasksRow } from "../_components/useTasksGrid";
import { withArchived } from "./boardModel";

type Grid = { tasks: AllTasksRow[]; total: number };

/** The last Archive all, for its Undo: exactly the tasks the server archived. */
export interface ArchivedBatch {
  ids: string[];
  count: number;
  /** The archivedAt the server stamped; Undo only clears tasks still holding it. */
  archivedAt: string;
}

/** Set the grid's archive state for `ids` now; returns the grid to roll back to. */
async function optimistic(queryClient: QueryClient, ids: ReadonlySet<string>, at: string | null): Promise<Grid | undefined> {
  await queryClient.cancelQueries({ queryKey: TASKS_GRID_QUERY_KEY });
  const previous = queryClient.getQueryData<Grid>(TASKS_GRID_QUERY_KEY);
  if (previous) queryClient.setQueryData<Grid>(TASKS_GRID_QUERY_KEY, { ...previous, tasks: withArchived(previous.tasks, ids, at) });
  return previous;
}

function settle(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: TASKS_GRID_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ["task"] });
}

/**
 * TASK-1679: the Done lane's Archive all and its Undo. Archive all sends
 * `targets`, the cards the page counted and the person confirmed, with the
 * board scope; the server archives only those it still finds in Done, and
 * the grid clears them at once. Undo unarchives the ids the server returned,
 * only while they still hold its archivedAt. Failures roll the grid back and report through
 * `onError`; other tabs follow through the task_changed event.
 */
export function useArchiveAll(onError: (message: string) => void) {
  const queryClient = useQueryClient();
  const [batch, setBatch] = useState<ArchivedBatch | null>(null);
  const fail = (error: unknown) => onError(error instanceof Error ? error.message : "The task service rejected the request.");

  const archive = useMutation({
    mutationFn: ({ scope, targets }: { scope: BoardScope; targets: readonly string[] }) => agentsApi.archiveAllDone({
      ids: targets, view: scope.view, q: scope.query, project: scope.filters.project, bot: scope.filters.bot, priority: scope.filters.priority,
    }),
    onMutate: ({ targets }) => optimistic(queryClient, new Set(targets), new Date().toISOString()),
    onSuccess: (result) => setBatch(result.count > 0 && result.archivedAt
      ? { ids: result.tasks.map((t) => t.id), count: result.count, archivedAt: result.archivedAt }
      : null),
    onError: (error, _vars, previous) => {
      if (previous) queryClient.setQueryData(TASKS_GRID_QUERY_KEY, previous);
      fail(error);
    },
    onSettled: () => settle(queryClient),
  });

  const undo = useMutation({
    mutationFn: (b: ArchivedBatch) => agentsApi.unarchiveTasks(b.ids, b.archivedAt),
    onMutate: (b) => optimistic(queryClient, new Set(b.ids), null),
    onSuccess: () => setBatch(null),
    onError: (error, _batch, previous) => {
      if (previous) queryClient.setQueryData(TASKS_GRID_QUERY_KEY, previous);
      fail(error);
    },
    onSettled: () => settle(queryClient),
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
