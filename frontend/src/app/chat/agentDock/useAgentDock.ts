"use client";

import { useMemo } from "react";
import { useChatStore } from "../useChatStore";
import type { ToolActivityCall, SubagentInfo } from "../activity/agentActivity";
import { isTerminalSubagentStatus, parentTokenUsage } from "../activity/subagentUsage";

/** Spawn/container names shared by dock classification and the inline agent
 * report. isDockAgentCall also includes qualifying SendMessage resumes. */
export const AGENT_TOOL_NAMES = new Set(["Agent", "Workflow", "Task"]);

/** Each task's current attempt: the newest host call (by createdAt) carrying
 *  lifecycle for it. A resume supersedes its spawn or an earlier resume. */
function currentAttemptByTask(
  calls: readonly ToolActivityCall[],
  subagentsByToolUseId: Record<string, SubagentInfo[]>,
): Map<string, { call: ToolActivityCall; sub: SubagentInfo }> {
  const current = new Map<string, { call: ToolActivityCall; sub: SubagentInfo }>();
  const ordered = [...calls].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const call of ordered) {
    const subs = (call.toolUseId ? subagentsByToolUseId[call.toolUseId] : undefined) ?? [];
    for (const sub of subs) current.set(sub.taskId, { call, sub });
  }
  return current;
}

/** Task ids whose CURRENT attempt has finished, i.e. that a SendMessage would
 *  resume rather than message live. Claude Code's task id is the agentId a
 *  SendMessage addresses in `to`. */
export function resumableTaskIds(
  calls: readonly ToolActivityCall[],
  subagentsByToolUseId: Record<string, SubagentInfo[]>,
): Set<string> {
  const ids = new Set<string>();
  for (const [taskId, { sub }] of currentAttemptByTask(calls, subagentsByToolUseId)) {
    if (isTerminalSubagentStatus(sub.status)) ids.add(taskId);
  }
  return ids;
}

function sendTarget(call: ToolActivityCall): string | null {
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const to = (args as Record<string, unknown>).to;
  return typeof to === "string" && to ? to : null;
}

/** TASK-1148: a top-level SendMessage that resumes a stopped agent runs that
 *  worker inline, so it belongs in the floating dock once it has its own
 *  lifecycle, or while pending when it addresses a known finished worker (a
 *  queued resume). Nested sends (inside a worker), plain messages to a running
 *  or unknown agent stay inline. The inline agent report keeps using
 *  AGENT_TOOL_NAMES only. */
export function isDockAgentCall(
  call: ToolActivityCall,
  subagentsByToolUseId: Record<string, SubagentInfo[]>,
  resumable: ReadonlySet<string>,
): boolean {
  if (AGENT_TOOL_NAMES.has(call.name)) return true;
  if (call.name !== "SendMessage" || call.parentToolUseId) return false;
  if (call.toolUseId && subagentsByToolUseId[call.toolUseId]?.length) return true;
  const target = sendTarget(call);
  return call.status === "pending" && target != null && resumable.has(target);
}

export interface AgentDockEntry {
  /** The spawning Agent/Workflow tool call. */
  call: ToolActivityCall;
  /** Stable id (the parent tool_use_id, falling back to the call key). */
  id: string;
  /** Short human title for the tab / row. */
  title: string;
  /** true while the agent is still running. */
  active: boolean;
  /** true if the agent failed (including a bridge liveness timeout). */
  failed: boolean;
  /** TASK-1148: diagnostic for a failed worker, when the bridge reported one. */
  failureReason: string | null;
  /** TASK-1148: a SendMessage resume waiting behind another serial resume. */
  queued: boolean;
  /** Tool calls this agent produced (its nested children). */
  children: ToolActivityCall[];
  /** Live sub-agent state (status, lastToolName, usage). */
  subagents: SubagentInfo[];
  /** Number of tool calls run so far (usage.tool_uses when reported, else the
   *  count of nested child cards). */
  toolCount: number;
  /** Measured cumulative tokens; null until provider usage is available. */
  tokens: number | null;
  /** TASK-2169: `tokens` is a measured lower bound (some responses unattributed). */
  tokensPartial: boolean;
  /** TASK-2169: the actual workers (tasks) this call currently owns. A Workflow
   *  hosts several; an Agent/Task/SendMessage hosts one. */
  workers: AgentWorker[];
  /** Workers still running (1 while a spawn is pending without lifecycle yet). */
  activeWorkers: number;
  /** Name of the most recent tool this agent fired, if any. */
  lastTool: string | null;
  /** ISO createdAt of the spawning call (for elapsed computation). */
  createdAt: string;
  /** durationMs once completed. */
  durationMs?: number;
}

export type AgentWorkerStatus = SubagentInfo["status"] | "queued" | "interrupted";

/** TASK-2169: one actual worker (SDK task) inside a run. */
export interface AgentWorker {
  taskId: string;
  title: string;
  status: AgentWorkerStatus;
  /** Task-scoped tool count reported by the SDK; null when not reported. Tools
   *  only attributable to the shared parent stay on the run, never here. */
  tools: number | null;
  lastTool: string | null;
  failureReason: string | null;
}

export interface AgentDockState {
  /** Agents in the current batch (the most recent turn that spawned agents),
   *  ordered oldest-first. Empty when no agents have run. */
  entries: AgentDockEntry[];
  /** How many actual workers are still running (not spawning calls). */
  activeCount: number;
  /** How many spawning calls (runs) are still running. */
  activeRuns: number;
  /** Workers queued behind another resume. */
  queuedCount: number;
  /** Combined tool count across the batch. */
  totalTools: number;
  /** Combined measured tokens across runs whose usage is known; null when no
   *  run has measured usage. */
  totalTokens: number | null;
  /** True when totalTokens is a lower bound: some run is unknown or partial. */
  totalTokensPartial: boolean;
  /** The single most-recent tool firing across active agents, for the
   *  aggregate "latest" line. Null when nothing is active. */
  latest: { title: string; tool: string } | null;
}

const EMPTY_ACTIVITY: Record<string, ToolActivityCall[]> = {};
const EMPTY_SUBAGENTS: Record<string, SubagentInfo[]> = {};
const EMPTY_STATE: AgentDockState = {
  entries: [],
  activeCount: 0,
  activeRuns: 0,
  queuedCount: 0,
  totalTools: 0,
  totalTokens: null,
  totalTokensPartial: false,
  latest: null,
};

function agentTitle(call: ToolActivityCall, sub: SubagentInfo | undefined): string {
  const args =
    call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
      ? (call.arguments as Record<string, unknown>)
      : null;
  const desc =
    (sub?.description && sub.description.trim()) ||
    (args && typeof args.description === "string" ? args.description.trim() : "");
  if (desc) return desc;
  const summary = args && typeof args.summary === "string" ? args.summary.trim() : "";
  if (summary) return summary;
  const prompt = args && typeof args.prompt === "string" ? args.prompt.trim()
    : args && typeof args.message === "string" ? args.message.trim() : "";
  const firstLine = prompt.split("\n")[0]?.trim() ?? "";
  return firstLine ? (firstLine.length > 64 ? firstLine.slice(0, 64) + "…" : firstLine) : "Agent";
}

/** Stable identity of a spawning call — the dock entry id and the turn model's
 *  agent-report membership key. Survives the live → history handoff. */
export function agentCallId(call: Pick<ToolActivityCall, "toolUseId" | "key">): string {
  return call.toolUseId ?? call.key;
}

/** Pure core shared by the floating dock (newest batch) and the inline agent
 *  report (one turn's spawn group): flatten the bot's activity, split agent
 *  cards from their nested children, pick a batch via `selectBatch`, optionally
 *  narrow it to specific spawning calls, and build entries. */
export function deriveDockState(
  activityByMessageId: Record<string, ToolActivityCall[]>,
  subagentsByToolUseId: Record<string, SubagentInfo[]>,
  selectBatch: (agentCalls: ToolActivityCall[]) => string | null,
  onlyIds?: ReadonlySet<string>,
): AgentDockState {
  const agentCalls: ToolActivityCall[] = [];
  const childrenByParent = new Map<string, ToolActivityCall[]>();
  const allCalls = Object.values(activityByMessageId).flat();
  const resumable = resumableTaskIds(allCalls, subagentsByToolUseId);
  for (const calls of Object.values(activityByMessageId)) {
    for (const c of calls) {
      if (isDockAgentCall(c, subagentsByToolUseId, resumable)) {
        agentCalls.push(c);
      } else if (c.parentToolUseId) {
        const arr = childrenByParent.get(c.parentToolUseId) ?? [];
        arr.push(c);
        childrenByParent.set(c.parentToolUseId, arr);
      }
    }
  }

  if (agentCalls.length === 0) return EMPTY_STATE;

  const batchMsgId = selectBatch(agentCalls);
  if (batchMsgId == null) return EMPTY_STATE;

  const batchCalls = [...new Map(agentCalls
    .filter((c) => (onlyIds ? onlyIds.has(agentCallId(c)) : c.messageId === batchMsgId))
    .map((c) => [agentCallId(c), c])).values()]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const owned = currentTaskOwnership(batchCalls, subagentsByToolUseId);

  const entries: AgentDockEntry[] = batchCalls
    .filter((call) => owned.has(call))
    .map((call) => {
      const id = agentCallId(call);
      const children = (call.toolUseId ? childrenByParent.get(call.toolUseId) : undefined) ?? [];
      const subagents = owned.get(call) ?? [];
      const sub = subagents[0];
      // Liveness comes from the sub-agent's OWN lifecycle (subagent_started /
      // _progress / _done → started|running|completed|failed|stopped), not the
      // spawning Agent/Workflow call's status. The parent tool_end can mark
      // call.status "completed" while the sub-agent is still grinding through
      // its tool calls — its child tool_end lands before subagent_done — which
      // prematurely collapsed the live dock to the summary dot. Fall back to
      // call.status only until the first sub-agent event arrives (the brief
      // "spawning…" window before subagent_started).
      const active = call.status !== "interrupted" && (
        subagents.length > 0
          ? subagents.some((s) => s.status === "started" || s.status === "running")
          : call.status === "pending");
      const failedSub = subagents.find((s) => s.status === "failed" || s.status === "timed_out");
      const failed = call.error === true || !!failedSub;
      const lastChild = children.length
        ? children.reduce((a, b) => (Date.parse(b.createdAt) >= Date.parse(a.createdAt) ? b : a))
        : null;
      const lastTool = sub?.lastToolName ?? lastChild?.name ?? null;
      // Prefer the sub-agent's own reported counts; fall back to what we can
      // see locally (nested child cards) when usage isn't reported yet.
      // tool_uses is task-scoped (SDK per-task progress), so sibling workers
      // sum; nested child cards only name the shared parent, so they are a
      // run-level count. Take whichever observed more, never both.
      const reported = subagents.reduce((n, s) => n + (s.usage?.tool_uses ?? 0), 0);
      const tools = Math.max(reported, children.length);
      const { tokens, partial: tokensPartial } = parentTokenUsage(subagents, children.length);
      const queued = call.name === "SendMessage" && call.status === "pending" && subagents.length === 0
        && resumable.has(sendTarget(call) ?? "");
      const workers: AgentWorker[] = subagents.map((s) => ({
        taskId: s.taskId,
        title: s.description?.trim() || agentTitle(call, s),
        // An interrupted run retired its workers' liveness; don't show them live.
        status: !active && (s.status === "started" || s.status === "running") ? "interrupted" : s.status,
        tools: typeof s.usage?.tool_uses === "number" ? s.usage.tool_uses : null,
        lastTool: s.lastToolName ?? null,
        failureReason: s.failure?.reason ?? null,
      }));
      // An interrupted run retires its workers' stale liveness, so count only
      // inside an active run.
      const activeWorkers = !active ? 0 : subagents.length > 0
        ? subagents.filter((s) => s.status === "started" || s.status === "running").length
        : 1;
      return {
        call,
        id,
        title: agentTitle(call, sub),
        active,
        failed,
        failureReason: failedSub?.failure?.reason ?? null,
        queued,
        children,
        subagents,
        toolCount: tools,
        tokens,
        tokensPartial,
        workers,
        activeWorkers,
        lastTool,
        createdAt: call.createdAt,
        durationMs: call.durationMs ?? sub?.usage?.duration_ms,
      };
    });

  const activeEntries = entries.filter((e) => e.active);
  const totalTools = entries.reduce((n, e) => n + e.toolCount, 0);
  // Each run's aggregate counts once. Known runs sum to a lower bound when any
  // other run is unknown or partial; with nothing measured, it is unknown.
  const known = entries.filter((e) => e.tokens != null);
  const totalTokens = known.length ? known.reduce((n, e) => n + (e.tokens ?? 0), 0) : null;
  const totalTokensPartial = totalTokens != null
    && (known.length < entries.length || known.some((e) => e.tokensPartial));
  const activeCount = entries.reduce((n, e) => n + (e.queued ? 0 : e.activeWorkers), 0);
  const queuedCount = entries.filter((e) => e.queued).length;

  // Aggregate "latest": the active agent that fired the most recent tool.
  let latest: AgentDockState["latest"] = null;
  let latestTs = -1;
  for (const e of activeEntries) {
    const lc = e.children.length
      ? e.children.reduce((a, b) => (Date.parse(b.createdAt) >= Date.parse(a.createdAt) ? b : a))
      : null;
    const ts = lc ? Date.parse(lc.createdAt) : -1;
    if (e.lastTool && ts >= latestTs) {
      latestTs = ts;
      latest = { title: e.title, tool: e.lastTool };
    }
  }

  return {
    entries, activeCount, activeRuns: activeEntries.length, queuedCount,
    totalTools, totalTokens, totalTokensPartial, latest,
  };
}

/** One current owner per worker task: a resume takes its task over from the
 *  spawn (or an earlier resume), so the task and its usage count once. Each
 *  call keeps only the tasks it still owns; a call whose every task moved on
 *  is dropped, while a call with no lifecycle yet stays. Calls are oldest-first. */
function currentTaskOwnership(
  calls: ToolActivityCall[],
  subagentsByToolUseId: Record<string, SubagentInfo[]>,
): Map<ToolActivityCall, SubagentInfo[]> {
  const subsOf = (c: ToolActivityCall) => (c.toolUseId ? subagentsByToolUseId[c.toolUseId] : undefined) ?? [];
  const current = currentAttemptByTask(calls, subagentsByToolUseId);
  const owner = new Map([...current].map(([taskId, { call }]) => [taskId, call]));
  const owned = new Map<ToolActivityCall, SubagentInfo[]>();
  for (const c of calls) {
    const subs = subsOf(c);
    const mine = subs.filter((s) => owner.get(s.taskId) === c);
    if (subs.length === 0 || mine.length > 0) owned.set(c, mine);
  }
  return owned;
}

/** The newest agent card's messageId defines the "current" batch. */
function newestBatchMsgId(agentCalls: ToolActivityCall[]): string | null {
  const newest = agentCalls.reduce((a, b) =>
    Date.parse(b.createdAt) >= Date.parse(a.createdAt) ? b : a,
  );
  return newest.messageId;
}

/** Derive the floating-agent-dock state for a bot. Scoped to the most recent
 *  batch of agents (those sharing the newest spawning call's messageId) so the
 *  dock reflects the current turn, not the whole conversation history. */
export function useAgentDock(botId: string | null): AgentDockState {
  const activityByMessageId = useChatStore((s) =>
    botId ? s.bots[botId]?.activityByMessageId ?? EMPTY_ACTIVITY : EMPTY_ACTIVITY,
  );
  const subagentsByToolUseId = useChatStore((s) =>
    botId ? s.bots[botId]?.subagentsByToolUseId ?? EMPTY_SUBAGENTS : EMPTY_SUBAGENTS,
  );

  return useMemo<AgentDockState>(
    () => deriveDockState(activityByMessageId, subagentsByToolUseId, newestBatchMsgId),
    [activityByMessageId, subagentsByToolUseId],
  );
}

/** Derive dock state for ONE spawn group: the given spawning calls plus their
 *  nested children, as the turn already holds them. Drives the inline agent
 *  report — built from the turn's own calls so it can never miss its agents on
 *  a store-key mismatch; only live sub-agent state comes from the store. */
export function useAgentGroup(
  botId: string,
  calls: readonly ToolActivityCall[],
  childrenByParent: ReadonlyMap<string, ToolActivityCall[]>,
): AgentDockState {
  const subagentsByToolUseId = useChatStore((s) => s.bots[botId]?.subagentsByToolUseId ?? EMPTY_SUBAGENTS);

  return useMemo<AgentDockState>(() => {
    if (calls.length === 0) return EMPTY_STATE;
    const group = [...calls];
    for (const call of calls) {
      if (call.toolUseId) group.push(...(childrenByParent.get(call.toolUseId) ?? []));
    }
    return deriveDockState(
      { group }, subagentsByToolUseId, () => calls[0].messageId, new Set(calls.map(agentCallId)),
    );
  }, [calls, childrenByParent, subagentsByToolUseId]);
}
