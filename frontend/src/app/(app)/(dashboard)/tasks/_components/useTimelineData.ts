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
 * Design: no LLM calls on load. Loads once, then stays live from the stream.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import { useAppStore } from "@/app/useAppStore";
import { agentsApi, type AgentTask, type TaskStatus } from "@/app/tasks/api";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { useChatStore, type ResolvedQuestion } from "@/app/chat/useChatStore";
import { onAppResync } from "@/app/chat/stream/appResync";
import { useHomeAttentionHydration } from "../../useHomeAttentionHydration";
import type { BotTurnRow, TurnLogRow } from "./timelineTurnRows";
import { promptAuthorFrom, type PromptAuthor } from "./promptAuthor";
import {
  overlayTurnRows, startTimelineTurnFeed, subscribeTimelineTurnFeed, takeMissingTurnBots, timelineTurnFeedRows, timelineTurnFeedVersion,
} from "./timelineTurnFeed";
import type { OpenQuestion } from "@/app/chat/QuestionPicker";
import { closedWhileOpen, useAskedQuestions } from "./askedQuestions";
import { modelSlug } from "@/app/chat/modelLabel";
import { formatDuration } from "@/app/chat/chatTimestamps";
import type { Message, TokenUsage as ChatTokenUsage } from "@/app/chat/messageTypes";

// ── Constants ──

// No polling. All live updates come from the Zustand store via SSE.
// Each source loads on mount or app:resync only (TASK-3198).
const TURNS_PER_BOT = 12;
const TIMELINE_TURNS_KEY = "relay-timeline-turns";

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
  /** Turn cards: who wrote userPrompt. */
  promptAuthor?: PromptAuthor | null;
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
    open: OpenQuestion;
    /** Set once the user answered or skipped it; the card then shows the record. */
    closed?: ResolvedQuestion;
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
  /** A source failed and there is nothing earlier to show in its place. */
  loadFailed: boolean;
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
// Both throw on failure: an empty list means there is nothing (TASK-3978).

async function fetchTurnLogs(botId: string, userId: string, limit: number): Promise<BotTurnRow[]> {
  const res = await fetch(
    `/api/chat/turn-logs?botId=${encodeURIComponent(botId)}&user_id=${encodeURIComponent(userId)}&limit=${limit}`,
    { cache: "no-store" },
  );
  if (!res.ok) throw new Error(`Turn log read failed (${res.status})`);
  const json = (await res.json()) as { turns?: TurnLogRow[] };
  const turns = Array.isArray(json.turns) ? json.turns : [];
  return turns.map((t) => ({ ...t, _botId: botId }));
}

async function listByStatus(status: TaskStatus): Promise<AgentTask[]> {
  const r = (await agentsApi.listTasks({ status, limit: 50 })) as { tasks?: AgentTask[] };
  return Array.isArray(r.tasks) ? r.tasks : [];
}

// ── Hook ──

export function useTimelineData(): TimelineData {
  const { bots, initialLookupFailed: botsFailed, invalidateBots } = useBots();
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

  // TASK-3198: streaming first. Each source loads once (page load or a real
  // app:resync) and then stays live from the stream:
  // - turns: turn_complete carries the turn-log row (turnCompletions.turnLog);
  // - questions/approvals: the chat store, which unified events keep current
  //   for every bot (questions hydrated fleet-wide below, approvals app-wide
  //   by PendingApprovalsSync);
  // - working bots: useStreamingBotIds (turn_start/turn_complete + hydration);
  // - task lanes: task_changed invalidates ["relay-timeline"] (useTaskChangedEvents).
  useHomeAttentionHydration(agentSlugs.join("\0"), userId);
  const pendingQuestionsByBot = useChatStore((s) => s.pendingQuestionsByBot);
  const resolvedQuestionsByBot = useChatStore((s) => s.resolvedQuestionsByBot);
  const askedQuestions = useAskedQuestions(pendingQuestionsByBot);
  const pendingApprovalsByBot = useChatStore((s) => s.pendingApprovalsByBot);

  const turnsKey = useMemo(() => [TIMELINE_TURNS_KEY, fleetKey, userId] as const, [fleetKey, userId]);
  const turnsQuery = useQuery({
    queryKey: turnsKey,
    enabled: agentSlugs.length > 0 && userId.length > 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async () => (await Promise.all(agentSlugs.map((slug) => fetchTurnLogs(slug, userId, TURNS_PER_BOT)))).flat(),
  });
  useEffect(() => onAppResync(() => {
    void queryClient.invalidateQueries({ queryKey: [TIMELINE_TURNS_KEY] });
  }), [queryClient]);
  // Streamed rows live in a module-level feed (subscribed once), so turns that
  // finish while Tasks is unmounted or a snapshot read is in flight are kept.
  startTimelineTurnFeed(TURNS_PER_BOT);
  const feedVersion = useSyncExternalStore(subscribeTimelineTurnFeed, timelineTurnFeedVersion);
  const mountedRef = useRef(false);
  useEffect(() => {
    // A completion without a row (an older publisher): the snapshot is stale.
    // Re-read when the page opens, otherwise on the next resync; never at
    // turn end while the page is showing.
    const onOpen = !mountedRef.current;
    mountedRef.current = true;
    if (takeMissingTurnBots().length) {
      void queryClient.invalidateQueries({ queryKey: [TIMELINE_TURNS_KEY], refetchType: onOpen ? "active" : "none" });
    }
  }, [feedVersion, queryClient]);
  const liveTurns = useMemo(() => {
    void feedVersion;
    return turnsQuery.data ? overlayTurnRows(turnsQuery.data, timelineTurnFeedRows(userId), TURNS_PER_BOT) : undefined;
  }, [turnsQuery.data, feedVersion, userId]);

  const query = useQuery({
    queryKey: ["relay-timeline", fleetKey, userId],
    enabled: bots.length > 0 && userId.length > 0,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    queryFn: async () => {
      const [reviewTasks, blockedTasks, failedTasks, queuedTasks, inProgressTasks] = await Promise.all([
        listByStatus("REVIEW"),
        listByStatus("BLOCKED"),
        listByStatus("FAILED"),
        listByStatus("QUEUED"),
        listByStatus("IN_PROGRESS"),
      ]);
      return { reviewTasks, blockedTasks, failedTasks, queuedTasks, inProgressTasks };
    },
  });

  const refetch = useCallback(() => {
    // With no bot list the other two have nothing to ask for yet.
    if (botsFailed) { void invalidateBots(); return; }
    void query.refetch();
    void turnsQuery.refetch();
  }, [botsFailed, invalidateBots, query, turnsQuery]);

  // Use the query's fetch timestamp for synthetic idle cards so render stays pure.
  const updatedAt = query.dataUpdatedAt;
  // Build the timeline from raw data
  const timeline = useMemo(() => {
    const raw = query.data;
    const turns = liveTurns;
    if (!raw || !turns) {
      return {
        entries: [] as TimelineEntry[],
        fleet: [] as FleetBot[],
        counts: { awaiting: 0, working: 0, idle: 0, total: 0, actionItems: 0 },
      };
    }

    const { reviewTasks, blockedTasks, failedTasks, queuedTasks, inProgressTasks } = raw;
    const workingBotIds = streamingBotIds;
    const approvalBotIds = new Set(
      Object.entries(pendingApprovalsByBot).filter(([, bucket]) => Object.keys(bucket).length > 0).map(([botId]) => botId),
    );

    // Build a map of bot → pending questions (live chat-store buckets)
    const openQuestions = Object.entries(pendingQuestionsByBot).flatMap(([botId, bucket]) =>
      Object.values(bucket).map((question) => ({ botId, question, resolution: undefined })));
    const shownQuestions = [...openQuestions, ...closedWhileOpen(askedQuestions, pendingQuestionsByBot, resolvedQuestionsByBot)];
    const awaitingBotIds = new Set(openQuestions.map((q) => q.botId));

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
        promptAuthor: promptAuthorFrom(turn.trigger_author),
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

    // 2) Questions: open ones need the user; one closed while watching keeps its record.
    for (const { botId, question, resolution } of shownQuestions) {
      const bot = botBySlug.get(botId);
      entries.push({
        id: `q:${botId}:${question.toolUseId}`,
        kind: "question",
        botId,
        botName: nameFor(botId),
        botSlug: botId,
        botColor: bot?.color,
        botAvatar: bot?.avatar,
        timestamp: question.receivedAt,
        isStreaming: false,
        needsAction: !resolution,
        question: { open: question, closed: resolution },
      });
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
      // Pending questions always float to top; an answered one keeps its place.
      const aTop = a.needsAction || !!a.question?.closed;
      const bTop = b.needsAction || !!b.question?.closed;
      if (aTop !== bTop) return aTop ? -1 : 1;
      // Idle entries sort after action items but before completed turns
      if (a.kind === "idle" !== (b.kind === "idle")) return a.kind === "idle" ? -1 : 1;
      return b.timestamp - a.timestamp;
    });

    // Mark turn cards whose bot is waiting on the user: a pending AskUserQuestion
    // or a pending tool approval. Drives the yellow "waiting" outline.
    const questionBots = new Set(
      entries.filter((e) => e.kind === "question" && e.needsAction).map((e) => e.botId),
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
          e.needsAction &&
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
  }, [query.data, liveTurns, pendingQuestionsByBot, resolvedQuestionsByBot, askedQuestions, pendingApprovalsByBot, updatedAt, agentBots, botBySlug, nameFor, streamingBotIds]);

  return {
    ...timeline,
    isLoading: query.isLoading || turnsQuery.isLoading,
    loadFailed: botsFailed || query.isLoadingError || turnsQuery.isLoadingError,
    isFetching: query.isFetching || turnsQuery.isFetching,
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
export function useLatestUserPrompt(botId: string): Message | null {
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
        if (m?.role === "user" && m.content) return m;
      }
    }
    return null;
  });
}
