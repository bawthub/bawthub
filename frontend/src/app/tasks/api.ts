// ─── Agent Task System — API Client ──────────────────────────
import { requestJson } from "@/lib/apiClient";
import { notifyTimelineWrite } from "../chat/timeline/timelineEvents";
import type { BotActionTasks } from "@/lib/botActionTasks";
import type { FocusOp } from "@/lib/taskFocus";
import type { ImageLabelChange } from "@/lib/taskImageLabels";
import type { LabelCount } from "@/lib/taskLabels";
import type { AgentActivity } from "@/lib/taskActivity";
export type { AgentActivity } from "@/lib/taskActivity";

export interface AgentProject {
  id: string;
  name: string;
  description: string | null;
  contextPrompt: string;
  color: string;
  icon: string;
  agentBotId: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { tasks: number };
}

export interface TaskDependencySummary {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
}

export interface AgentTask {
  id: string;
  shortId: string;
  title: string;
  description: string | null;
  /** TASK-1010: plain-language behavior change delivered (user-facing). */
  outcome?: string | null;
  imageUrls: string[];
  /** TASK-2494: stored role/caption per image, read with readImageLabels (@/lib/taskImageLabels). */
  imageLabels?: unknown;
  status: TaskStatus;
  /** TASK-1368: what the user must do or decide. Non-null exactly while status is BLOCKED. */
  blockedReason?: string | null;
  /** TASK-2115: what a WAITING task waits on, its release condition and since when. Null outside WAITING. */
  waitingOn?: TaskWaitingOn | null;
  waitingReason?: string | null;
  waitingSince?: string | null;
  /** TASK-4685: the bot that checks the finished work; null = the app picks one at REVIEW. */
  coordinatorBotId?: string | null;
  /** TASK-4931: free-form labels, in the order they were added. */
  labels: string[];
  /** TASK-1422: stored "Where to look" links, read with readCheckLinks (@/lib/taskCheckLinks). */
  checkLinks?: unknown;
  /** TASK-3558: Playground artifacts that are the design spec, read with readSpecArtifacts (@/lib/taskSpecArtifacts). */
  specArtifacts?: unknown;
  priority: TaskPriority;
  /** TASK-1380: place in the focus order, 1 = first; null = not focused. */
  focusRank?: number | null;
  /** TASK-1380: when the task joined the focus order (UTC); null while unfocused. */
  focusedAt?: string | null;
  /** TASK-1380: when it was archived off the board's Done lane (UTC); null = not archived. Only finished tasks archive. */
  archivedAt?: string | null;
  response: string | null;
  /** Exact ordinary dispatch delivery; not proof that the task itself finished. */
  dispatchDelivery?: { deliveryId: string; botId: string; origin?: "manual" | "plan" | "handoff"; status: "queued" | "started" | "delivered" | "failed" | "cancelled"; reason?: string } | null;
  modelId: string | null;
  planned: boolean;
  projectId: string | null;
  project: { id: string; name: string; color: string; icon: string } | null;
  agentBotId: string | null;
  createdAt: string;
  updatedAt: string;
  steps: AgentStep[];
  position: number;
  dependsOn: TaskDependencySummary[];
  /** Tasks that depend on this one. Optional: the projects detail list omits it. */
  dependedOnBy?: TaskDependencySummary[];
}

export type TaskReviewStage = "DESIGN" | "IMPLEMENTATION";
export type TaskReviewVerdict = "APPROVE" | "APPROVE_WITH_CHANGES" | "REQUEST_CHANGES" | "COMMENT";

export interface TaskReview {
  id: string;
  taskId: string;
  actorType: string;
  actorId: string;
  stage: TaskReviewStage;
  verdict: TaskReviewVerdict;
  body: string;
  targetRevision: string | null;
  source: "DIRECT" | "IMPORTED";
  sourceNote: string | null;
  // TASK-1249 model provenance; absent on rows written before the columns existed.
  reviewerModel?: string | null;
  reviewerProvider?: string | null;
  requesterBotId?: string | null;
  requesterModel?: string | null;
  authorModel?: string | null;
  authorProvider?: string | null;
  crossProvider?: boolean | null;
  provenance?: string | null;
  provenanceNotes?: string[];
  // TASK-1615 structured findings, ordered by ordinal; empty on older reviews.
  findings?: TaskReviewFinding[];
  // TASK-1615 slice 2 rounds: 1 for a verdict, 2 for the one recheck, null for
  // COMMENT. Absent on rows written before the columns existed.
  round?: number | null;
  rechecksReviewId?: string | null;
  /** INTERNAL_SIGNED: written through the signed-turn bot route, so its Blockers can be rechecked. */
  signedVia?: "INTERNAL_SIGNED" | null;
  createdAt: string;
}

export type TaskReviewFindingSeverity = "BLOCKER" | "SHOULD_FIX" | "NIT" | "QUESTION" | "PRE_EXISTING";
export type TaskReviewFindingResolution = "OPEN" | "FIXED" | "DEFERRED" | "WITHDRAWN";

export interface TaskReviewFinding {
  id: string;
  ordinal: number;
  severity: TaskReviewFindingSeverity;
  title: string;
  detail: string;
  file: string | null;
  line: number | null;
  failureScenario: string | null;
  // TASK-1615 slice 2; absent before the columns existed (read as OPEN).
  resolution?: TaskReviewFindingResolution;
  resolutionRevision?: string | null;
  resolutionTaskId?: string | null;
  resolutionTask?: { shortId: string } | null;
  resolutionNote?: string | null;
  resolvedByReviewId?: string | null;
  resolvedByActorType?: string | null;
  resolvedByActorId?: string | null;
  resolvedAt?: string | null;
  deferral?: import("@/lib/taskReviewDeferral").TaskReviewDeferral | null;
}

export interface AppendTaskReview {
  stage: TaskReviewStage;
  verdict: TaskReviewVerdict;
  body: string;
  targetRevision?: string;
  idempotencyKey?: string;
}

export interface TaskReviewPage {
  reviews: TaskReview[];
  /** Every review on the task, not just this page. */
  total: number;
  nextCursor: string | null;
}

export interface TaskReviewAvailability {
  canWrite: boolean;
}

export interface AgentStep {
  id: string;
  taskId: string;
  orderIndex: number;
  title: string;
  status: StepStatus;
  type: StepType;
  output: string | null;
  filePath: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

import type { TaskPriority, TaskStatus, TaskWaitingOn } from "@/lib/taskStatuses";
import type { BulkArchiveResult, DispatchMode, StepStatus, StepType } from "@/lib/wire/tasks";
export type { TaskPriority, TaskStatus, TaskWaitingOn };

export const BOT_ACTION_TASKS_QUERY_KEY = ["bot-action-tasks"] as const;

export interface TaskListResponse {
  tasks: AgentTask[];
  total: number;
}

export interface TaskFilters {
  /** Full-text query across title, description, and shortId (case-insensitive). */
  q?: string;
  status?: TaskStatus;
  projectId?: string;
  agentBotId?: string;
  /** relevance ranks `q` matches (exact shortId, title, then the rest); it
   *  falls back to newest first without `q` (TASK-1592). */
  sort?: "position" | "updated" | "relevance";
  limit?: number;
  offset?: number;
  /** Lower-bound on `updatedAt`, in Unix seconds. Omit for no bound. */
  since?: number;
}

export interface CreateTaskPayload {
  title: string;
  description?: string;
  outcome?: string;
  imageUrls?: string[];
  /** TASK-2494: role/caption for images in imageUrls. */
  imageLabelsSet?: Record<string, ImageLabelChange>;
  status?: TaskStatus;
  /** Required when status is BLOCKED. */
  blockedReason?: string;
  /** Both required when status is WAITING. */
  waitingOn?: TaskWaitingOn;
  waitingReason?: string;
  priority?: TaskPriority;
  projectId?: string;
  agentBotId?: string;
  steps?: Array<{ title: string; type?: StepType }>;
}

export interface CreateProjectPayload {
  name: string;
  description?: string;
  contextPrompt?: string;
  color?: string;
  icon?: string;
  agentBotId?: string | null;
}

export interface ActivityFilters {
  limit?: number;
  offset?: number;
  /** Opaque keyset cursor from a previous page's nextCursor (TASK-1534). */
  cursor?: string;
  actorId?: string;
  taskId?: string;
  projectId?: string;
  type?: string;
  grouped?: boolean;
}

/** The task API call: a write to a task also tells the timeline about it. */
async function requestTask<T>(input: string, init?: RequestInit): Promise<T> {
  const payload = await requestJson<T>(input, init);
  if (init?.method && init.method !== "GET" && input.startsWith("/api/tasks/tasks/")) {
    notifyTimelineWrite();
  }
  return payload;
}

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const str = search.toString();
  return str ? `?${str}` : "";
}

/** Every project with its task count, no tasks: pickers and create dialogs. */
export const PROJECT_LIST_QUERY = {
  queryKey: ["agent-projects"] as const,
  queryFn: () => agentsApi.listProjects(),
  staleTime: 30_000,
};

export const agentsApi = {
  // ─── Projects ────────────────────────────
  listProjects: (opts?: { signal?: AbortSignal }) =>
    requestTask<AgentProject[]>(
      "/api/tasks/projects",
      opts?.signal ? { signal: opts.signal } : undefined,
    ),

  createProject: (data: CreateProjectPayload) =>
    requestTask<AgentProject>("/api/tasks/projects", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateProject: (id: string, data: Partial<CreateProjectPayload>) =>
    requestTask<AgentProject>(`/api/tasks/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteProject: (id: string) =>
    requestTask<{ ok: boolean }>(`/api/tasks/projects/${id}`, {
      method: "DELETE",
    }),

  getProjectContext: async (id: string): Promise<string> => {
    const res = await fetch(`/api/tasks/projects/${id}/context`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Failed to fetch project context (${res.status})`);
    return res.text();
  },

  // ─── Tasks ───────────────────────────────
  botActionTasks: (bot: string, signal?: AbortSignal) =>
    requestTask<BotActionTasks>(`/api/tasks/fleet/assigned${qs({ bot })}`, { signal }),

  /** TASK-3054: the bot a new task goes to by default (a coordinator), or null. */
  defaultTaskBot: (signal?: AbortSignal) =>
    requestTask<{ bot: string | null; coordinators: string[]; failed: boolean }>("/api/tasks/fleet/coordinator", { signal }),

  /** TASK-3180: the BLOCKED total with its database read stamp (epoch ms). */
  blockedCount: (init?: { signal?: AbortSignal }) =>
    requestTask<{ count: number; at: number }>("/api/tasks/blocked-count", { cache: "no-store", signal: init?.signal }),
  listTasks: (filters?: TaskFilters, init?: { signal?: AbortSignal }) =>
    requestTask<TaskListResponse>(
      `/api/tasks/tasks${qs({
        q: filters?.q,
        status: filters?.status,
        projectId: filters?.projectId,
        agentBotId: filters?.agentBotId,
        sort: filters?.sort,
        limit: filters?.limit,
        offset: filters?.offset,
        since: filters?.since,
      })}`,
      init,
    ),

  /** TASK-4931: every label in use, most used first. */
  listLabels: (init?: { signal?: AbortSignal }) => requestTask<{ labels: LabelCount[] }>("/api/tasks/labels", init),

  getTask: (id: string, init?: RequestInit) =>
    requestTask<AgentTask>(`/api/tasks/tasks/${id}`, init),

  getTaskReviewAvailability: () =>
    requestTask<TaskReviewAvailability>("/api/tasks/reviews/availability"),

  listTaskReviews: (id: string, cursor?: string, limit = 20) =>
    requestTask<TaskReviewPage>(`/api/tasks/tasks/${encodeURIComponent(id)}/reviews${qs({ cursor, limit })}`),

  appendTaskReview: (id: string, review: AppendTaskReview) =>
    requestTask<TaskReview>(`/api/tasks/tasks/${encodeURIComponent(id)}/reviews`, {
      method: "POST",
      body: JSON.stringify(review),
    }),

  createTask: (data: CreateTaskPayload) =>
    requestTask<AgentTask>("/api/tasks/tasks", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /** `hold`: the server doesn't message the bot this write gives the card to; the caller does. */
  updateTask: (id: string, data: Partial<Pick<AgentTask, "title" | "description" | "outcome" | "status" | "priority" | "response" | "modelId" | "projectId" | "agentBotId" | "coordinatorBotId" | "imageUrls" | "planned" | "blockedReason" | "waitingOn" | "waitingReason">> & { hold?: boolean; labelsAdd?: string[]; labelsRemove?: string[]; imageUrlsAdd?: string[]; imageUrlsRemove?: string[]; imageLabelsSet?: Record<string, ImageLabelChange>; replaceResults?: boolean; dependsOnIds?: string[]; position?: number; focus?: FocusOp; archived?: boolean }) =>
    requestTask<AgentTask>(`/api/tasks/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  reorderTasks: (projectId: string, orderedIds: string[]) =>
    requestTask<{ ok: boolean }>("/api/tasks/tasks/reorder", {
      method: "POST",
      body: JSON.stringify({ projectId, orderedIds }),
    }),

  /** TASK-1679: archive the confirmed `ids` the board scope still puts in Done, any age. */
  archiveAllDone: (scope: { ids: readonly string[]; view: string; q: string; project: string; bot: string; priority: string; label?: string }) =>
    requestTask<BulkArchiveResult>("/api/tasks/tasks/archive-all", {
      method: "POST",
      body: JSON.stringify(scope),
    }),

  /** TASK-1679: Archive all's Undo: unarchive these tasks while they still hold `archivedAt`. */
  unarchiveTasks: (ids: readonly string[], archivedAt: string) =>
    requestTask<BulkArchiveResult>("/api/tasks/tasks/unarchive", {
      method: "POST",
      body: JSON.stringify({ ids, archivedAt }),
    }),

  addTaskDependency: (taskId: string, depId: string) =>
    requestTask<AgentTask>(`/api/tasks/tasks/${taskId}/dependencies`, {
      method: "POST",
      body: JSON.stringify({ depId }),
    }),

  removeTaskDependency: (taskId: string, depId: string) =>
    requestTask<AgentTask>(`/api/tasks/tasks/${taskId}/dependencies`, {
      method: "DELETE",
      body: JSON.stringify({ depId }),
    }),

  deleteTask: (id: string) =>
    requestTask<{ ok: boolean }>(`/api/tasks/tasks/${id}`, {
      method: "DELETE",
    }),

  promoteTask: (id: string) =>
    requestTask<AgentProject>(`/api/tasks/tasks/${id}/promote`, {
      method: "POST",
    }),

  regenerateTask: (id: string) =>
    requestTask<AgentTask>(`/api/tasks/tasks/${id}/regenerate`, {
      method: "POST",
    }),

  // ─── Steps ───────────────────────────────
  addSteps: (taskId: string, steps: Array<{ title: string; type?: StepType; output?: string; filePath?: string }>) =>
    requestTask<AgentStep[]>(`/api/tasks/tasks/${taskId}/steps`, {
      method: "POST",
      body: JSON.stringify(steps),
    }),

  updateStep: (taskId: string, stepId: string, data: Partial<Pick<AgentStep, "title" | "status" | "type" | "output" | "filePath" | "startedAt" | "completedAt">>) =>
    requestTask<AgentStep>(`/api/tasks/tasks/${taskId}/steps/${stepId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteStep: (taskId: string, stepId: string) =>
    requestTask<{ ok: boolean }>(`/api/tasks/tasks/${taskId}/steps/${stepId}`, {
      method: "DELETE",
    }),

  // ─── Dispatch ───────────────────────────
  /** Start a bot on a task: the one way in. Rejects with the reason when the bot didn't get it. */
  dispatchTask: (taskId: string, input: {
    botId: string;
    userId?: string;
    mode?: DispatchMode;
    /** The person's own words: extra instructions, or a review's feedback. */
    note?: string;
    /** Start in a new session instead of the task's own. */
    freshContext?: boolean;
    /** Run finished work again. */
    reopen?: boolean;
  }) =>
    requestTask<{ ok: boolean; status: string }>(`/api/tasks/tasks/${taskId}/dispatch`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** The prompt that dispatch would send, unsent. */
  getDispatchPrompt: (taskId: string, input: { mode: DispatchMode; note?: string }) =>
    requestTask<{ prompt: string }>(`/api/tasks/tasks/${taskId}/dispatch/prompt`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  // ─── Activity ─────────────────────────
  listActivity: (filters?: ActivityFilters) =>
    requestTask<{ activities: AgentActivity[]; total: number; nextCursor?: string | null }>(
      `/api/tasks/activity${qs({
        limit: filters?.limit,
        offset: filters?.offset,
        cursor: filters?.cursor,
        actorId: filters?.actorId,
        taskId: filters?.taskId,
        projectId: filters?.projectId,
        type: filters?.type,
        grouped: filters?.grouped ? "true" : undefined,
      })}`
    ),

};
