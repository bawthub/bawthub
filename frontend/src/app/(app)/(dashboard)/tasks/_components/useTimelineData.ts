"use client";

/**
 * useTimelineData — cross-bot timeline of user interactions + pending actions.
 *
 * Fans out turn-log requests to every agent bot, merges into a single
 * chronological feed, and cross-references with pending questions, tasks,
 * and live streaming state. The result is a unified timeline where every
 * entry is either a user prompt (with its resolution status) or an action
 * item (question, review, failure, queued task).
 *
 * Design: no LLM calls on load. Pure data aggregation + polling.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import { useAppStore } from "@/app/useAppStore";
import { agentsApi, type AgentTask, type TaskStatus } from "@/app/tasks/api";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { useChatStore } from "@/app/chat/useChatStore";
import { fetchPendingApprovals, fetchPendingQuestions } from "@/app/chat/attentionQueueFetch";
import type { PendingQuestionApiRow } from "@/app/chat/usePendingQuestionsHydration";
import { parseQuestions, type AskQuestion } from "@/app/chat/questionSchema";
import { modelSlug } from "@/app/chat/modelLabel";
import { formatDuration } from "@/app/chat/chatTimestamps";
import type { TokenUsage as ChatTokenUsage } from "@/app/chat/messageTypes";

// ── Constants ──

// No polling. All live updates come from the Zustand store via SSE.
// Task/question data refreshes on mount, window focus, and turn_complete.
const TURNS_PER_BOT = 12;

// ── Types ──

export type TimelineKind =
  | "turn"      // user prompt → bot response cycle
  | "question"  // pending AskUserQuestion (bot blocked on user)
  | "review"    // task awaiting review
  | "blocked"   // task BLOCKED on the user (TASK-1368)
  | "failed"    // task failed
  | "queued"    // task queued for dispatch
  | "unassigned" // orphan IN_PROGRESS tasks with no bot — single left-column card
  | "idle";     // agent bot with no work — feed it

/** Per-turn token accounting from the turn log's `token_usage` column. */
export type TokenUsage = Partial<ChatTokenUsage>;

export interface TimelineEntry {
  id: string;
  kind: TimelineKind;
  botId: string;
  botName: string;
  botSlug: string;
  botColor?: string | null; // for avatar palette lookup
  botAvatar?: string | null; // emoji/url for BotAvatar
  timestamp: number; // epoch ms

  // ── Turn fields ──
  userPrompt?: string;
  responsePreview?: string;
  responseTail?: string;
  turnStatus?: string; // "ok" | "error" | "timeout" | "streaming"
  toolCallCount?: number;
  latencyMs?: number;
  turnId?: string;
  model?: string;
  tokenUsage?: TokenUsage | null;

  // ── Question fields ──
  question?: {
    toolUseId: string;
    questions: AskQuestion[];
    rawArgs: unknown;
  };

  // ── Task fields ──
  task?: AgentTask;
  /** IN_PROGRESS tasks tied to this card (per-bot on turns; orphans on the unassigned card). */
  assignedTasks?: AgentTask[];

  // ── Computed state ──
  isStreaming: boolean;
  needsAction: boolean;
  /** True when this turn's bot has a pending AskUserQuestion. */
  hasQuestion?: boolean;
  /** True when this turn's bot is blocked on a pending tool approval. */
  hasApproval?: boolean;
}

export interface FleetBot {
  bot: BotRecord;
  status: "working" | "awaiting" | "idle";
  awaitingCount: number;
  lastActivity?: number;
}

export interface TimelineData {
  entries: TimelineEntry[];
  fleet: FleetBot[];
  counts: {
    awaiting: number;
    working: number;
    idle: number;
    total: number;
    actionItems: number;
  };
  isLoading: boolean;
  isFetching: boolean;
  updatedAt: number;
  userId: string;
  refetch: () => void;
}

// ── Helpers ──

function toEpoch(iso?: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function truncate(s: string, n: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > n ? clean.slice(0, n - 1) + "…" : clean;
}

// ── Fetchers ──

interface TurnLogRow {
  id: string;
  created_at: string;
  model?: string;
  status?: string;
  latency_ms?: number;
  user_prompt?: string;
  response_preview?: string;
  response_tail?: string;
  tool_call_count?: number;
  token_usage?: TokenUsage | null;
}

async function fetchTurnLogs(botId: string, limit: number): Promise<(TurnLogRow & { _botId: string })[]> {
  try {
    const res = await fetch(
      `/api/chat/turn-logs?botId=${encodeURIComponent(botId)}&limit=${limit}`,
      { cache: "no-store" },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { turns?: TurnLogRow[] };
    const turns = Array.isArray(json.turns) ? json.turns : [];
    return turns.map((t) => ({ ...t, _botId: botId }));
  } catch {
    return [];
  }
}

async function fetchActiveBotIds(): Promise<string[]> {
  try {
    const res = await fetch("/api/chat/active-bots", { cache: "no-store" });
    if (!res.ok) return [];
    const json = (await res.json()) as { activeBotIds?: string[] };
    return Array.isArray(json.activeBotIds) ? json.activeBotIds : [];
  } catch {
    return [];
  }
}

async function listByStatus(status: TaskStatus): Promise<AgentTask[]> {
  try {
    const r = (await agentsApi.listTasks({ status, limit: 50 })) as { tasks?: AgentTask[] };
    return Array.isArray(r.tasks) ? r.tasks : [];
  } catch {
    return [];
  }
}

// ── Hook ──

export function useTimelineData(): TimelineData {
  const { bots } = useBots();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const userId = selectedUser.trim();
  const streamingBotIds = useStreamingBotIds();

  const agentBots = useMemo(() => bots.filter(isAgentBot), [bots]);
  const agentSlugs = useMemo(() => agentBots.map((b) => b.slug).sort(), [agentBots]);
  const botBySlug = useMemo(() => new Map(bots.map((b) => [b.slug, b])), [bots]);
  const nameFor = useCallback(
    (slug: string | null) => {
      if (!slug) return "Unassigned";
      return botBySlug.get(slug)?.name ?? slug;
    },
    [botBySlug],
  );

  const fleetKey = agentSlugs.join(",");
  const queryClient = useQueryClient();

  // ── Refetch on turn_complete (SSE-driven, replaces fast polling) ──
  // Subscribe to the Zustand turnCompletions ledger. When a turn finishes
  // anywhere (any bot, any tab), invalidate the query so turn-log metadata
  // (tool counts, latency, status, response_tail) refreshes immediately.
  const prevCompletionCountRef = useRef(0);
  const turnCompletionCount = useChatStore(
    (s) => Object.keys(s.turnCompletions).length,
  );
  useEffect(() => {
    if (turnCompletionCount !== prevCompletionCountRef.current) {
      prevCompletionCountRef.current = turnCompletionCount;
      queryClient.invalidateQueries({ queryKey: ["relay-timeline"] });
    }
  }, [turnCompletionCount, queryClient]);

  // ── Refetch on pending-question changes (SSE-driven) ──
  // When tool_await_result fires (bot asks a question mid-turn) or
  // question_answered / tool_await_resolved fires (question cleared),
  // the pendingQuestionsByBot store updates instantly. Watch the total
  // count and invalidate the query so the question streams into the
  // right-column action feed in real time — no turn_complete needed.
  const prevPendingCountRef = useRef(-1);
  const pendingQuestionCount = useChatStore(
    (s) =>
      Object.values(s.pendingQuestionsByBot).reduce(
        (acc, bucket) => acc + Object.keys(bucket).length,
        0,
      ),
  );
  useEffect(() => {
    if (prevPendingCountRef.current === -1) {
      // First render — just record baseline, don't refetch
      prevPendingCountRef.current = pendingQuestionCount;
      return;
    }
    if (pendingQuestionCount !== prevPendingCountRef.current) {
      prevPendingCountRef.current = pendingQuestionCount;
      queryClient.invalidateQueries({ queryKey: ["relay-timeline"] });
    }
  }, [pendingQuestionCount, queryClient]);

  // ── Refetch on pending-approval changes (SSE-driven) ──
  // tool_approval_required / approval_resolved update pendingApprovalsByBot
  // instantly; watch the total so a bot blocked on a tool approval flips the
  // waiting outline on/off in real time (same pattern as questions above).
  const prevApprovalCountRef = useRef(-1);
  const pendingApprovalCount = useChatStore(
    (s) =>
      Object.values(s.pendingApprovalsByBot).reduce(
        (acc, bucket) => acc + Object.keys(bucket).length,
        0,
      ),
  );
  useEffect(() => {
    if (prevApprovalCountRef.current === -1) {
      prevApprovalCountRef.current = pendingApprovalCount;
      return;
    }
    if (pendingApprovalCount !== prevApprovalCountRef.current) {
      prevApprovalCountRef.current = pendingApprovalCount;
      queryClient.invalidateQueries({ queryKey: ["relay-timeline"] });
    }
  }, [pendingApprovalCount, queryClient]);

  const query = useQuery({
    queryKey: ["relay-timeline", fleetKey, userId],
    enabled: bots.length > 0 && userId.length > 0,
    refetchOnWindowFocus: true,
    staleTime: 4_000, // avoid redundant refetches within 4s
    queryFn: async () => {
      // Fan out all fetches in parallel
      const [turnLists, questions, approvals, activeIds, reviewTasks, blockedTasks, failedTasks, queuedTasks, inProgressTasks] =
        await Promise.all([
          // Turn logs remain bot-scoped; action queues share cross-bot reads with Home.
          Promise.all(agentSlugs.map((slug) => fetchTurnLogs(slug, TURNS_PER_BOT))),
          fetchPendingQuestions(agentSlugs, userId).catch(() => []),
          fetchPendingApprovals(agentSlugs).catch(() => []),
          // Active bots
          fetchActiveBotIds(),
          // Task queues
          listByStatus("REVIEW"),
          listByStatus("BLOCKED"),
          listByStatus("FAILED"),
          listByStatus("QUEUED"),
          listByStatus("IN_PROGRESS"),
        ]);

      return {
        turns: turnLists.flat(),
        questions,
        approvals,
        activeIds: new Set(activeIds),
        reviewTasks,
        blockedTasks,
        failedTasks,
        queuedTasks,
        inProgressTasks,
      };
    },
  });

  const refetch = useCallback(() => {
    void query.refetch();
  }, [query]);

  // Use the query's fetch timestamp for synthetic idle cards so render stays pure.
  const updatedAt = query.dataUpdatedAt;
  // Build the timeline from raw data
  const timeline = useMemo(() => {
    const raw = query.data;
    if (!raw) {
      return {
        entries: [] as TimelineEntry[],
        fleet: [] as FleetBot[],
        counts: { awaiting: 0, working: 0, idle: 0, total: 0, actionItems: 0 },
      };
    }

    const { turns, questions, approvals, activeIds, reviewTasks, blockedTasks, failedTasks, queuedTasks, inProgressTasks } = raw;
    const workingBotIds = new Set([...activeIds, ...streamingBotIds]);
    const approvalBotIds = new Set(approvals.map((a) => a.bot_id));

    // Build a map of bot → pending questions
    const questionsByBot = new Map<string, PendingQuestionApiRow[]>();
    for (const q of questions) {
      if ((q.status || "").toLowerCase() !== "awaiting") continue;
      const list = questionsByBot.get(q.bot_id) ?? [];
      list.push(q);
      questionsByBot.set(q.bot_id, list);
    }
    const awaitingBotIds = new Set(questionsByBot.keys());

    const entries: TimelineEntry[] = [];

    // Bucket IN_PROGRESS tasks: assigned → per-bot (shown inside the bot card),
    // orphaned (no bot) → a single "unassigned" card at the bottom of the left column.
    const inProgressByBot = new Map<string, AgentTask[]>();
    const orphanInProgress: AgentTask[] = [];
    for (const t of inProgressTasks) {
      const bot = t.agentBotId;
      if (bot) {
        const list = inProgressByBot.get(bot) ?? [];
        list.push(t);
        inProgressByBot.set(bot, list);
      } else {
        orphanInProgress.push(t);
      }
    }

    // Pre-compute the most recent turn ID per bot for streaming detection
    const newestTurnByBot = new Map<string, string>();
    for (const turn of turns) {
      if (!turn.user_prompt?.trim()) continue;
      const botId = turn._botId;
      const existing = newestTurnByBot.get(botId);
      if (!existing || toEpoch(turn.created_at) > toEpoch(turns.find((t) => t.id === existing)?.created_at)) {
        newestTurnByBot.set(botId, turn.id);
      }
    }

    // 1) Turn log entries — the spine of the timeline
    for (const turn of turns) {
      if (!turn.user_prompt?.trim()) continue; // skip system/empty turns
      const botId = turn._botId;
      const bot = botBySlug.get(botId);
      const isNewest = newestTurnByBot.get(botId) === turn.id;
      const streaming = workingBotIds.has(botId) && isNewest;
      entries.push({
        id: `turn:${turn.id}`,
        kind: "turn",
        botId,
        botName: bot?.name ?? botId,
        botSlug: botId,
        botColor: bot?.color,
        botAvatar: bot?.avatar,
        timestamp: toEpoch(turn.created_at),
        userPrompt: turn.user_prompt,
        responsePreview: turn.response_preview,
        responseTail: turn.response_tail,
        turnStatus: streaming ? "streaming" : turn.status,
        toolCallCount: turn.tool_call_count ?? 0,
        latencyMs: turn.latency_ms,
        turnId: turn.id,
        model: turn.model,
        tokenUsage: turn.token_usage ?? null,
        isStreaming: streaming,
        needsAction: false,
        hasQuestion: false,
        assignedTasks: inProgressByBot.get(botId),
      });
    }

    // 2) Pending questions — action items that interrupt the timeline
    for (const [botId, qs] of questionsByBot) {
      for (const q of qs) {
        const parsed = parseQuestions(q.arguments);
        if (parsed.length === 0) continue;
        const head = parsed[0]?.header || parsed[0]?.question || "Question";
        entries.push({
          id: `q:${botId}:${q.tool_use_id}`,
          kind: "question",
          botId,
          botName: nameFor(botId),
          botSlug: botId,
          botColor: botBySlug.get(botId)?.color,
          botAvatar: botBySlug.get(botId)?.avatar,
          timestamp: toEpoch(q.created_at ?? undefined),
          isStreaming: false,
          needsAction: true,
          question: { toolUseId: q.tool_use_id, questions: parsed, rawArgs: q.arguments },
          userPrompt: truncate(head, 120),
        });
      }
    }

    // 3) Tasks needing attention. BLOCKED first: only the user can clear it.
    for (const t of blockedTasks) {
      entries.push({
        id: `blocked:${t.id}`,
        kind: "blocked",
        botId: t.agentBotId ?? "",
        botName: nameFor(t.agentBotId),
        botSlug: t.agentBotId ?? "",
        botColor: t.agentBotId ? botBySlug.get(t.agentBotId)?.color : null,
        botAvatar: t.agentBotId ? botBySlug.get(t.agentBotId)?.avatar : null,
        timestamp: toEpoch(t.updatedAt),
        isStreaming: false,
        needsAction: true,
        task: t,
        userPrompt: truncate(t.title, 120),
      });
    }

    for (const t of reviewTasks) {
      entries.push({
        id: `review:${t.id}`,
        kind: "review",
        botId: t.agentBotId ?? "",
        botName: nameFor(t.agentBotId),
        botSlug: t.agentBotId ?? "",
        botColor: t.agentBotId ? botBySlug.get(t.agentBotId)?.color : null,
        botAvatar: t.agentBotId ? botBySlug.get(t.agentBotId)?.avatar : null,
        timestamp: toEpoch(t.updatedAt),
        isStreaming: false,
        needsAction: true,
        task: t,
        userPrompt: truncate(t.title, 120),
      });
    }

    for (const t of failedTasks) {
      entries.push({
        id: `failed:${t.id}`,
        kind: "failed",
        botId: t.agentBotId ?? "",
        botName: nameFor(t.agentBotId),
        botSlug: t.agentBotId ?? "",
        botColor: t.agentBotId ? botBySlug.get(t.agentBotId)?.color : null,
        botAvatar: t.agentBotId ? botBySlug.get(t.agentBotId)?.avatar : null,
        timestamp: toEpoch(t.updatedAt),
        isStreaming: false,
        needsAction: true,
        task: t,
        userPrompt: truncate(t.title, 120),
      });
    }

    for (const t of queuedTasks) {
      entries.push({
        id: `queued:${t.id}`,
        kind: "queued",
        botId: t.agentBotId ?? "",
        botName: nameFor(t.agentBotId),
        botSlug: t.agentBotId ?? "",
        botColor: t.agentBotId ? botBySlug.get(t.agentBotId)?.color : null,
        botAvatar: t.agentBotId ? botBySlug.get(t.agentBotId)?.avatar : null,
        timestamp: toEpoch(t.updatedAt),
        isStreaming: false,
        needsAction: false,
        task: t,
        userPrompt: truncate(t.title, 120),
      });
    }

    // 4) Bots with assigned IN_PROGRESS work but no turn in the fetch window —
    // synthesize a minimal bot card so the stalled task still surfaces on the
    // left. Bots that already have a turn card carry their tasks via
    // `assignedTasks` (attached above), so skip those here.
    const botsWithTurnCard = new Set(
      entries.filter((e) => e.kind === "turn").map((e) => e.botId),
    );
    for (const [botId, tasks] of inProgressByBot) {
      if (botsWithTurnCard.has(botId)) continue;
      const bot = botBySlug.get(botId);
      const latestTs = Math.max(...tasks.map((t) => toEpoch(t.updatedAt)), 0);
      entries.push({
        id: `worktasks:${botId}`,
        kind: "turn",
        botId,
        botName: bot?.name ?? botId,
        botSlug: botId,
        botColor: bot?.color,
        botAvatar: bot?.avatar,
        timestamp: latestTs,
        isStreaming: false,
        needsAction: false,
        assignedTasks: tasks,
      });
    }

    // 5) Orphaned IN_PROGRESS tasks (no bot assigned) — one per-task card each,
    // matching the queued/review/failed pattern so the shared task-card renderer
    // handles them. This makes each orphan card a first-class tile in the grid.
    for (const t of orphanInProgress) {
      entries.push({
        id: `unassigned:${t.id}`,
        kind: "unassigned",
        botId: "",
        botName: "Unassigned",
        botSlug: "",
        timestamp: toEpoch(t.updatedAt),
        isStreaming: false,
        needsAction: false,
        task: t,
        userPrompt: truncate(t.title, 120),
      });
    }

    // 6) Idle agent bots — could be doing something. Feed them.
    for (const bot of agentBots) {
      if (workingBotIds.has(bot.slug)) continue;
      if (awaitingBotIds.has(bot.slug)) continue;
      if (inProgressByBot.has(bot.slug)) continue; // already shown via its bot card
      entries.push({
        id: `idle:${bot.slug}`,
        kind: "idle",
        botId: bot.slug,
        botName: bot.name,
        botSlug: bot.slug,
        botColor: bot.color,
        botAvatar: bot.avatar,
        timestamp: updatedAt, // sort to top of "today"
        isStreaming: false,
        needsAction: false,
        userPrompt: `${bot.name} is idle — hand it the next move`,
      });
    }

    // Sort: action items first, then by timestamp desc
    entries.sort((a, b) => {
      // Pending questions always float to top
      if (a.needsAction !== b.needsAction) return a.needsAction ? -1 : 1;
      // Idle entries sort after action items but before completed turns
      if (a.kind === "idle" !== (b.kind === "idle")) return a.kind === "idle" ? -1 : 1;
      return b.timestamp - a.timestamp;
    });

    // Mark turn cards whose bot is waiting on the user: a pending AskUserQuestion
    // or a pending tool approval. Drives the yellow "waiting" outline.
    const questionBots = new Set(
      entries.filter((e) => e.kind === "question").map((e) => e.botId),
    );
    for (const entry of entries) {
      if (entry.kind !== "turn") continue;
      if (questionBots.has(entry.botId)) entry.hasQuestion = true;
      if (approvalBotIds.has(entry.botId)) entry.hasApproval = true;
    }

    // Fleet roster
    const fleet: FleetBot[] = agentBots.map((bot) => {
      const awaitingCount = entries.filter(
        (e) =>
          e.botId === bot.slug &&
          (e.kind === "question" || e.kind === "review" || e.kind === "blocked" || e.kind === "failed"),
      ).length;

      const status: FleetBot["status"] = workingBotIds.has(bot.slug)
        ? "working"
        : awaitingCount > 0
          ? "awaiting"
          : "idle";

      const botTurns = turns.filter((t) => t._botId === bot.slug);
      const lastActivity = botTurns.length > 0
        ? Math.max(...botTurns.map((t) => toEpoch(t.created_at)))
        : undefined;

      return { bot, status, awaitingCount, lastActivity };
    }).sort((a, b) => {
      const order = { awaiting: 0, working: 1, idle: 2 };
      return order[a.status] - order[b.status] || a.bot.name.localeCompare(b.bot.name);
    });

    const actionItems = entries.filter((e) => e.needsAction).length;

    return {
      entries,
      fleet,
      counts: {
        awaiting: fleet.filter((f) => f.status === "awaiting").length,
        working: fleet.filter((f) => f.status === "working").length,
        idle: fleet.filter((f) => f.status === "idle").length,
        total: fleet.length,
        actionItems,
      },
    };
  }, [query.data, updatedAt, agentBots, botBySlug, nameFor, streamingBotIds]);

  return {
    ...timeline,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    updatedAt: query.dataUpdatedAt,
    userId,
    refetch,
  };
}

/** Human "2m" / "1h" age from an epoch ms. */
export function ageLabel(since: number, now: number = Date.now()): string {
  if (!since) return "";
  const s = Math.max(0, Math.round((now - since) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/**
 * Exact wall-clock time from an epoch ms — the readable headline.
 * Same-day shows just the time ("3:42 PM"); another day prepends the date
 * ("Jul 2, 3:42 PM") so an older stamp isn't ambiguous. Mirrors the
 * ContextPill absReset pattern for consistency across the app.
 */
export function clockLabel(ts: number, now: number = Date.now()): string {
  if (!ts) return "";
  const d = new Date(ts);
  const nd = new Date(now);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === nd.getFullYear() &&
    d.getMonth() === nd.getMonth() &&
    d.getDate() === nd.getDate();
  if (sameDay) return time;
  const day = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

/** Just the wall-clock time ("8:11 PM") — headline row of the 2-row time stamp. */
export function timeLabel(ts: number): string {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Full absolute stamp for a hover title — weekday + date + time + seconds. */
export function fullTimestamp(ts: number): string {
  if (!ts) return "";
  return new Date(ts).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Compact response latency — same formatter as the chat turn summary. */
export const latencyLabel = (ms?: number): string => formatDuration(ms);

/** Compact token count: "131", "88.9K", "1.2M". */
export function tokenLabel(n?: number): string {
  if (n == null || !Number.isFinite(n) || n < 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return `${Math.round(n)}`;
}

/** Context tokens consumed by a turn = input + cache_read + cache_creation. */
export function contextTotal(tu?: TokenUsage | null): number {
  if (!tu) return 0;
  return (
    (tu.input_tokens ?? 0) +
    (tu.cache_read_tokens ?? 0) +
    (tu.cache_creation_tokens ?? 0)
  );
}

/** Percent of the context window used (0-100), or null if the window is unknown. */
export function contextPct(tu?: TokenUsage | null): number | null {
  if (!tu?.context_window || tu.context_window <= 0) return null;
  return Math.min(100, Math.round((contextTotal(tu) / tu.context_window) * 100));
}

/** Trim vendor/provider noise off a model id for a compact card tag. */
export const shortModel = (model?: string): string => modelSlug(model);

// ── Live response from Zustand store ──

/**
 * Read the last assistant response for a bot from the Zustand store.
 *
 * Two sources, in priority order:
 * 1. **partialResponseByUserMsgId** — live streaming text accumulated from
 *    SSE text_delta events. Present only while a turn is in-flight.
 * 2. **messages** — committed assistant messages (from history load or
 *    turn_complete). The last one with content wins.
 *
 * This gives the relay page real-time updates during streaming and the
 * correct final text after the turn completes — no polling required.
 */
export function useLatestBotResponse(botId: string): string | null {
  return useChatStore((s) => {
    const bot = s.bots[botId];
    if (!bot) return null;

    // 1. Check streaming partial responses (live text_delta accumulation)
    const partials = bot.partialResponseByUserMsgId;
    if (partials) {
      const keys = Object.keys(partials);
      if (keys.length > 0) {
        // Take the last partial (most recent streaming turn)
        const lastPartial = partials[keys[keys.length - 1]];
        if (lastPartial) return lastPartial;
      }
    }

    // 2. Fall back to committed messages
    const msgs = bot.messages;
    if (!msgs || msgs.length === 0) return null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "assistant" && msgs[i].content) {
        return msgs[i].content;
      }
    }
    return null;
  });
}

/**
 * Read the user prompt for a bot's in-flight turn from the Zustand store.
 *
 * The turn-log fetch only gains the new prompt once the turn completes, so a
 * card mid-stream would otherwise pair the *live* response with the *previous*
 * turn's prompt. This returns the user message tied to the active streaming
 * turn (matched by the partial-response key, which is the user-msg id that
 * started it) so the card's prompt and response stay in sync during streaming.
 * Returns null when nothing is streaming — callers fall back to the turn log.
 */
export function useLatestUserPrompt(botId: string): string | null {
  return useChatStore((s) => {
    const bot = s.bots[botId];
    if (!bot) return null;
    const msgs = bot.messages;
    if (!msgs || msgs.length === 0) return null;

    // Pair with the active streaming turn: the partial is keyed by the
    // user-msg id that started it. Return THAT user message.
    const partials = bot.partialResponseByUserMsgId;
    if (partials) {
      const keys = Object.keys(partials);
      if (keys.length > 0) {
        const activeId = keys[keys.length - 1];
        const m = msgs.find((mm) => mm.id === activeId);
        if (m?.role === "user" && m.content) return m.content;
      }
    }
    return null;
  });
}
