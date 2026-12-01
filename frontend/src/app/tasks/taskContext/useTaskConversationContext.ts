/**
 * TanStack Query surface for TASK-704.
 *
 * Query: task conversation context (associated sessions + per-turn changed
 * files). Mutation: promote a session to primary. Both are namespaced by
 * `["task-conversation-context", taskRef]` so promoting invalidates cleanly
 * and any host list can co-invalidate by mounting the shared query key.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppStore } from "@/app/useAppStore";
import {
  attachTaskSession,
  fetchTaskConversationContext,
  linkTaskTurn,
  setTaskPrimarySession,
  unlinkTaskConversationSession,
  type TaskAssociationSessionResult,
  type TaskConversationContext,
  type UnlinkSessionResult,
} from "./api";
import { partialRetryDelay } from "./partialRetry";

export const TASK_CONVERSATION_CONTEXT_QUERY_KEY = "task-conversation-context";

/**
 * Include the userId in the key so switching users in the nav picker
 * invalidates the cache cleanly instead of showing the previous user's data.
 * `__missing__` sentinel keeps the key stable when either input is nil so
 * the `enabled: false` disabled query doesn't churn.
 */
export function taskConversationContextQueryKey(
  taskRef: string | null | undefined,
  userId?: string | null | undefined,
) {
  return [
    TASK_CONVERSATION_CONTEXT_QUERY_KEY,
    taskRef ?? "__missing__",
    userId ?? "__missing__",
  ] as const;
}

export function useTaskConversationContext(taskRef: string | null | undefined) {
  const selectedUser = useAppStore((s) => s.selectedUser);
  return useQuery<TaskConversationContext>({
    queryKey: taskConversationContextQueryKey(taskRef, selectedUser),
    queryFn: ({ signal }) =>
      fetchTaskConversationContext(taskRef!, { signal, userId: selectedUser }),
    enabled: Boolean(taskRef),
    // Server response can legitimately shift when other bots link new turns;
    // avoid aggressive polling but do re-check on focus.
    staleTime: 15_000,
    // A partial first load (an upstream timed out) gets one quiet retry.
    refetchInterval: (query) => partialRetryDelay(query.state.data, query.state.dataUpdateCount),
  });
}

export function useSetTaskPrimarySession(taskRef: string | null | undefined) {
  const queryClient = useQueryClient();
  const selectedUser = useAppStore((s) => s.selectedUser);
  return useMutation({
    mutationFn: (sessionId: string) => {
      if (!taskRef) throw new Error("taskRef is required to promote a session");
      return setTaskPrimarySession(taskRef, sessionId, { userId: selectedUser });
    },
    onSuccess: () => {
      // Invalidate the query for this (taskRef, currentUser) pair — the shape
      // above keys the entry by both, so promoting refreshes only the caller's
      // view. Other users' cached entries stay untouched.
      void queryClient.invalidateQueries({
        queryKey: taskConversationContextQueryKey(taskRef, selectedUser),
      });
    },
  });
}

// ── TASK-705 ─── attach/link/unlink hooks ────────────────────────────
//
// Every mutation shares the same invalidation shape as useSetTaskPrimarySession
// so promoting, attaching, linking, and unlinking all converge on a single
// query key. Callers pass sessionId (+ optional turn/bot) at mutate time; the
// hook binds the taskRef + currentUser at construction.

export function useAttachTaskConversation(taskRef: string | null | undefined) {
  const queryClient = useQueryClient();
  const selectedUser = useAppStore((s) => s.selectedUser);
  return useMutation<
    TaskAssociationSessionResult,
    Error,
    { sessionId: string; botId: string; source?: "MANUAL" | "CHAT" }
  >({
    mutationFn: (input) => {
      if (!taskRef) throw new Error("taskRef is required to attach a conversation");
      return attachTaskSession(taskRef, input.sessionId, {
        botId: input.botId,
        source: input.source ?? "MANUAL",
        userId: selectedUser,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: taskConversationContextQueryKey(taskRef, selectedUser),
      });
    },
  });
}

/**
 * TASK-705 al fix F1: taskRef travels in mutation VARIABLES, not hook argument.
 *
 * The auto-link path snapshots (taskRef, sessionId, triggerMessageId) at USER
 * MESSAGE SEND TIME and fires the link when the corresponding turn_complete
 * arrives — often several seconds later, potentially after the URL binding
 * has changed. If taskRef closed over the hook's construction arg it would
 * read the LIVE URL binding at fire time, silently linking to the wrong task
 * (or throwing when the binding cleared). Moving taskRef into `mutate` vars
 * pins the write to the value captured at send time. LinkToTaskModal's
 * link-turn mode benefits from the same shape: the picker selection travels
 * in vars, so a change between click and confirm can't corrupt the write.
 */
export function useLinkTaskTurn() {
  const queryClient = useQueryClient();
  const selectedUser = useAppStore((s) => s.selectedUser);
  return useMutation<
    TaskAssociationSessionResult,
    Error,
    {
      taskRef: string;
      sessionId: string;
      triggerMessageId: string;
      botId: string;
      turnId?: string | null;
      source?: "MANUAL" | "CHAT";
    }
  >({
    mutationFn: (input) => {
      if (!input.taskRef) throw new Error("taskRef is required to link a turn");
      return linkTaskTurn(input.taskRef, input.sessionId, input.triggerMessageId, {
        botId: input.botId,
        turnId: input.turnId ?? null,
        source: input.source ?? "MANUAL",
        userId: selectedUser,
      });
    },
    onSuccess: (_data, vars) => {
      // Invalidate the exact (taskRef, user) pair that just changed — read
      // from `vars`, NOT any outer binding. Two concurrent link writes to
      // different tasks each refresh only their own query key.
      void queryClient.invalidateQueries({
        queryKey: taskConversationContextQueryKey(vars.taskRef, selectedUser),
      });
    },
  });
}

export function useUnlinkTaskConversationSession(
  taskRef: string | null | undefined,
) {
  const queryClient = useQueryClient();
  const selectedUser = useAppStore((s) => s.selectedUser);
  return useMutation<UnlinkSessionResult, Error, { sessionId: string }>({
    mutationFn: (input) => {
      if (!taskRef) throw new Error("taskRef is required to unlink a conversation");
      return unlinkTaskConversationSession(taskRef, input.sessionId, {
        userId: selectedUser,
      });
    },
    onSuccess: () => {
      // Server already promoted a replacement primary if needed; invalidating
      // the shared key reflects both the removal and the new primary badge in
      // one refetch.
      void queryClient.invalidateQueries({
        queryKey: taskConversationContextQueryKey(taskRef, selectedUser),
      });
    },
  });
}
