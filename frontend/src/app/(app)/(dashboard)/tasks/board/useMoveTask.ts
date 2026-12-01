"use client";

import { useMutation, useQueryClient, type MutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import type { TaskWaitingOn } from "@/lib/taskStatuses";
import { TASKS_GRID_QUERY_KEY, type AllTasksRow } from "../_components/useTasksGrid";
import { optimisticFocusRank } from "../_components/taskFocusChip";
import { applyMove, movedArchivedAt, type MoveIntent } from "./boardModel";
import { invalidateBlockedTaskCount } from "@/app/tasks/useBlockedTaskCount";

type Grid = { tasks: AllTasksRow[]; total: number };

export interface MoveTask extends MoveIntent {
  id: string;
  shortId: string;
  /** Required by the server when status is BLOCKED (TASK-1368). */
  blockedReason?: string;
  /** Both required by the server when status is WAITING (TASK-2115). */
  waitingOn?: TaskWaitingOn;
  waitingReason?: string;
}

interface MoveContext {
  previous: Grid | undefined;
  previousTask: AgentTask | undefined;
}

/**
 * The move mutation, apart from React so it is tested against a real
 * QueryClient (useMoveTask.test.ts). See useMoveTask.
 */
export function moveTaskMutation(
  queryClient: QueryClient,
  onError: (move: MoveTask, message: string) => void,
): MutationOptions<AgentTask, Error, MoveTask, MoveContext> {
  return {
    mutationFn: ({ id, status, focus, archived, blockedReason, waitingOn, waitingReason }: MoveTask) => agentsApi.updateTask(id, {
      ...(status !== undefined && { status }),
      ...(focus !== undefined && { focus }),
      ...(archived !== undefined && { archived }),
      ...(blockedReason !== undefined && { blockedReason }),
      ...(waitingOn !== undefined && { waitingOn }),
      ...(waitingReason !== undefined && { waitingReason }),
    }),
    onMutate: async (move) => {
      const taskKey = ["task", move.id] as const;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: TASKS_GRID_QUERY_KEY }),
        queryClient.cancelQueries({ queryKey: taskKey }),
      ]);
      const previous = queryClient.getQueryData<Grid>(TASKS_GRID_QUERY_KEY);
      const previousTask = queryClient.getQueryData<AgentTask>(taskKey);
      const at = new Date().toISOString();
      let gridRank: number | null | undefined;
      if (previous) {
        const tasks = applyMove(previous.tasks, move.id, move, at, move.blockedReason);
        queryClient.setQueryData<Grid>(TASKS_GRID_QUERY_KEY, { ...previous, tasks: [...tasks] });
        gridRank = tasks.find((t) => t.id === move.id)?.focusRank;
      }
      // The open task popup (TaskModal) shows the rank and the archive state too.
      if (previousTask && (move.focus || move.archived !== undefined)) {
        queryClient.setQueryData<AgentTask>(taskKey, {
          ...previousTask,
          ...(move.focus && { focusRank: optimisticFocusRank(gridRank, previousTask.focusRank ?? null, move.focus) }),
          ...(move.archived !== undefined && {
            archivedAt: movedArchivedAt(previousTask, move.status ?? previousTask.status, move.archived, at),
          }),
        });
      }
      return { previous, previousTask };
    },
    onError: (error, move, context) => {
      if (context?.previous) queryClient.setQueryData(TASKS_GRID_QUERY_KEY, context.previous);
      if (context?.previousTask) queryClient.setQueryData(["task", move.id], context.previousTask);
      onError(move, error instanceof Error ? error.message : "The task service rejected the move.");
    },
    onSettled: (_data, _error, move) => {
      void queryClient.invalidateQueries({ queryKey: TASKS_GRID_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["task", move.id] });
      void queryClient.invalidateQueries({ queryKey: ["relay-timeline"] });
      invalidateBlockedTaskCount(queryClient);
    },
  };
}

/**
 * Move a task from the board (drag and drop, a card's archive button) or the
 * task popup: a status change, a focus change (TASK-1380), an archive change
 * (TASK-1380), or several in one PATCH, so the server applies them together.
 * The card moves at once, placed the way the server will place it
 * (applyMove); the PATCH decides. A rejected move (the server's transition
 * rules, e.g. REVIEW needs an assigned bot, or a focus anchor that moved
 * meanwhile, 409) snaps the board back, refetches it and reports why through
 * `onError`. A move never dispatches a bot.
 */
export function useMoveTask(onError: (move: MoveTask, message: string) => void) {
  return useMutation(moveTaskMutation(useQueryClient(), onError));
}
