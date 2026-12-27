import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { TimelineIndex, TimelinePage, TimelinePrompts } from "../../src/lib/timelineTypes";
import { llmFetch, type LlmFetchInit } from "./llmFetch";
import { resolveLlmUrl } from "./llmUrl";
import { timelineTaskAssociations } from "./taskConversationStore";

const LIMIT = 2000;

export interface TimelineTask {
  shortId: string;
  title: string;
  status: string;
}
export interface LinkedAnchor {
  id: string;
  ts: number;
  task_refs: string[];
}
export interface TimelineComposition extends TimelineIndex {
  user_id: string;
  from_utc: number;
  to_utc: number;
  coverage: NonNullable<TimelineIndex["coverage"]>;
  tasks: Record<string, TimelineTask>;
  session_links: Record<string, { session_only: string[]; unavailable: string[] }>;
}

export interface TimelineDependencies {
  llmBaseUrl: () => Promise<string>;
  fetchImpl: typeof fetch;
  associations: typeof timelineTaskAssociations;
  /** The browser request being answered, so llm-bawt knows who is asking. */
  request: Context | null;
}
const defaultDependencies: TimelineDependencies = {
  llmBaseUrl: resolveLlmUrl, fetchImpl: fetch, associations: timelineTaskAssociations, request: null,
};

export class TimelineInputError extends Error {}

async function upstreamJson<T>({ fetchImpl, request }: TimelineDependencies, url: string, init?: LlmFetchInit): Promise<T> {
  const response = await llmFetch(request, url, { ...init, fetchImpl, timeoutMs: 10_000 });
  if (response.status === 400 || response.status === 422) {
    const data = await response.json().catch(() => null) as { detail?: unknown } | null;
    throw new TimelineInputError(typeof data?.detail === "string" ? data.detail : "Invalid timeline range or timezone");
  }
  if (!response.ok) throw new Error(`Timeline backend returned ${response.status}`);
  return await response.json() as T;
}

/** One llm-bawt index, one optional anchor batch, two bounded association queries. */
export async function composeTimeline(
  userId: string, botId: string, sessionId: string | null, tz: string,
  mode: string, from: string | null, to: string | null,
  overrides: Partial<TimelineDependencies> = {}, overviewBefore: string | null = null,
  clocks: { fromTime?: string; toTime?: string } = {},
  page?: TimelinePage,
): Promise<TimelineComposition> {
  const deps = { ...defaultDependencies, ...overrides };
  const base = await deps.llmBaseUrl();
  const params = new URLSearchParams({ bot_id: botId, user_id: userId, tz, mode });
  if (sessionId) params.set("session_id", sessionId);
  if (from) params.set("from_date", from);
  if (to) params.set("to_date", to);
  if (overviewBefore) params.set("overview_before", overviewBefore);
  if (clocks.fromTime) params.set("from_time", clocks.fromTime);
  if (clocks.toTime) params.set("to_time", clocks.toTime);
  if (page) {
    params.set("before_date", page.before_date);
    params.set("from_utc", String(page.from_utc));
    params.set("to_utc", String(page.to_utc));
  }
  const index = await upstreamJson<TimelineComposition>(deps, `${base}/v1/history/timeline?${params}`);
  if (index.bot_id !== botId || index.user_id !== userId || index.session_id !== sessionId) {
    throw new Error("Timeline backend returned a different owner scope");
  }
  const sessionIds = index.sessions.map((session) => session.id);
  if (sessionIds.length > LIMIT) throw new RangeError("Too many timeline sessions; narrow the range");
  const associations = await deps.associations(botId, userId, sessionIds, LIMIT);
  const bySession = new Map(associations.sessions.map((s) => [s.id, s]));
  const ids = [...new Set(associations.turns.map((turn) => turn.triggerMessageId.toLowerCase()))];
  if (ids.length > LIMIT) throw new RangeError("Too many task anchors; narrow the range");
  const anchors = ids.length ? await upstreamJson<{ anchors: { id: string; session_id: string; ts: number }[] }>(
    deps, `${base}/v1/history/timeline/anchors`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bot_id: botId, user_id: userId, session_id: sessionId, message_ids: ids }),
    },
  ) : { anchors: [] };
  const resolved = new Map(anchors.anchors.filter((a) =>
    ids.includes(a.id.toLowerCase()) && sessionIds.includes(a.session_id),
  ).map((a) => [a.id.toLowerCase(), a]));
  const tasks: Record<string, TimelineTask> = {};
  const sessionLinks: TimelineComposition["session_links"] = {};
  const sessionOnly = new Map<string, Set<string>>();
  const unavailable = new Map<string, Set<string>>();
  const exact = new Map<string, Map<string, LinkedAnchor>>();
  const hasTurn = new Set(associations.turns.map((turn) => turn.taskSessionId));
  for (const association of associations.sessions) {
    const task = association.task;
    tasks[task.shortId] = { shortId: task.shortId, title: task.title, status: task.status };
    if (!hasTurn.has(association.id)) {
      const refs = sessionOnly.get(association.sessionId) ?? new Set<string>();
      refs.add(task.shortId);
      sessionOnly.set(association.sessionId, refs);
    }
  }
  for (const turn of associations.turns) {
    const association = bySession.get(turn.taskSessionId);
    if (!association) continue;
    const ref = association.task.shortId;
    const anchor = resolved.get(turn.triggerMessageId.toLowerCase());
    if (anchor && anchor.session_id === association.sessionId
      && (anchor.ts < index.from_utc || anchor.ts >= index.to_utc)) continue;
    if (!anchor || anchor.session_id !== association.sessionId) {
      // Missing/deleted or wrong-thread anchor: no guessed jump.
      const refs = unavailable.get(association.sessionId) ?? new Set<string>();
      refs.add(ref);
      unavailable.set(association.sessionId, refs);
      continue;
    }
    const sessionAnchors = exact.get(association.sessionId) ?? new Map<string, LinkedAnchor>();
    const link = sessionAnchors.get(anchor.id) ?? { id: anchor.id, ts: anchor.ts, task_refs: [] };
    if (!link.task_refs.includes(ref)) link.task_refs.push(ref);
    sessionAnchors.set(anchor.id, link);
    exact.set(association.sessionId, sessionAnchors);
  }
  for (const session of index.sessions) {
    sessionLinks[session.id] = {
      session_only: [...(sessionOnly.get(session.id) ?? [])].sort(),
      unavailable: [...(unavailable.get(session.id) ?? [])].sort(),
    };
  }
  for (const day of index.days) for (const segment of day.segments) {
    const linked = [...(exact.get(segment.session_id)?.values() ?? [])]
      .filter((a) => a.ts >= segment.first_ts && a.ts <= segment.last_ts)
      .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    segment.task_anchors = linked;
    segment.task_refs = [...new Set(linked.flatMap((a) => a.task_refs))].sort();
  }
  const revision = createHash("sha256").update(JSON.stringify([
    index.version, associations.sessions.map((s) => [s.sessionId, s.task.shortId, s.task.title, s.task.status, s.task.updatedAt]),
    associations.turns.map((t) => [t.taskSessionId, t.triggerMessageId]),
  ])).digest("hex").slice(0, 24);
  return { ...index, version: revision, tasks, session_links: sessionLinks };
}

export async function timelineDetail(
  userId: string, botId: string, sessionId: string | null, tz: string, date: string,
  overrides: Partial<TimelineDependencies> = {},
  bounds?: { from_utc: number; to_utc: number },
): Promise<TimelinePrompts> {
  const deps = { ...defaultDependencies, ...overrides };
  const base = await deps.llmBaseUrl();
  const params = new URLSearchParams({ bot_id: botId, user_id: userId, tz, date, limit: "100", include_summaries: "true" });
  if (sessionId) params.set("session_id", sessionId);
  if (bounds) {
    params.set("from_utc", String(bounds.from_utc));
    params.set("to_utc", String(bounds.to_utc));
  }
  const data = await upstreamJson<TimelinePrompts & { user_id: string; bot_id: string; session_id: string | null }>(
    deps, `${base}/v1/history/timeline/prompts?${params}`,
  );
  if (data.user_id !== userId || data.bot_id !== botId || data.session_id !== sessionId) {
    throw new Error("Timeline detail owner scope mismatch");
  }
  return { prompts: data.prompts, truncated: data.truncated, session: data.session,
    summaries: data.summaries ?? [], summaries_truncated: data.summaries_truncated ?? false };
}
