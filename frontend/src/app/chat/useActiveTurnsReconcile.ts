import { useEffect } from "react";

import { useChatStore } from "./useChatStore";
import { forEachDisplayedThread, getCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { handleTurnStart } from "./commitServerOriginatedTurn";
import { recoverMissedTurnCompletions } from "./turns/recoverMissedTurnCompletions";
import { fetchTurnLogsWithFallback } from "./turnLogs";
import { handleUpstreamStatus } from "./unifiedUpstreamStatusHandler";
import { getLiveUpstreamStatuses } from "./status/liveUpstreamStatus";
import type { TurnStartEvent, UpstreamPhase } from "./unifiedEventTypes";
import { hydrateLiveTurnUsage } from "./usage/liveTurnUsage";
import { parseTurnUsageEvent } from "./usage/turnUsageEvent";
import { recordLiveCompactions } from "./status/inlineCompaction";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import type { TurnCompaction } from "./messageTypes";
import { onAppResync } from "./stream/appResync";
import { normalizeHistoryPayload } from "./history/normalize";


interface ActiveTurnsReconcileOptions {
  /** requestedAt: Date.now() just before /active-bots was requested. */
  onServerActiveBots: (activeBotIds: ReadonlySet<string>, requestedAt: number) => void;
}

/**
 * Durability net for the global "bot in turn" indicator.
 *
 * Zustand turn IDs and the provider's page-load snapshot can both outlive a
 * turn when its terminal SSE event is missed. Reconcile them against the
 * backend on mount and on every app:resync (connect, reconnect, wake, network
 * return; TASK-1184), never on a timer. Recover exact terminal turn logs through the normal
 * completion handler; a bot-level idle snapshot alone is not a turn completion.
 * Failed reads preserve local state, and a turn_start arriving during the
 * request is excluded from the snapshot.
 */
export function useActiveTurnsReconcile({
  onServerActiveBots,
}: ActiveTurnsReconcileOptions): void {
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;

    const run = async () => {
      if (inFlight) return;
      // Snapshot BEFORE the fetch so mid-fetch turn_start events are excluded.
      const snapshot = useChatStore.getState().activeTurnsByBot;
      const phaseSnapshot = getLiveUpstreamStatuses();

      inFlight = true;
      try {
        // A bot-level active flag cannot settle individual turns. Check exact
        // terminal rows first, even if the bot-wide endpoint fails on reconnect;
        // this also retires phase-only "Thinking" indicators after missed SSE.
        await recoverMissedTurnCompletions(snapshot, phaseSnapshot);
        if (cancelled) return;
        const requestedAt = Date.now();
        const res = await fetch("/api/chat/active-bots", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const payload: { activeBotIds?: string[] } = await res.json();
        if (cancelled) return;
        const serverActive = new Set(
          Array.isArray(payload?.activeBotIds) ? payload.activeBotIds : [],
        );
        onServerActiveBots(serverActive, requestedAt);

        // TASK-709: on mount/reconnect/focus, hydrate NEW actives for every
        // currently-displayed (bot, session). A window that opens or
        // reloads AFTER an external turn_start fired missed the live event;
        // subsequent deltas would land in a store with no active-turn
        // marker, so the bot rail stays idle and the assistant-projection
        // stays inert until turn_complete. Fetch active turn logs for each
        // displayed bot, filter to those whose trigger_message_id is a
        // message we just loaded into the on-screen session, and replay
        // handleTurnStart synthetically — idempotent-on-turn-id (see
        // externalTurnRegistry.registerExternalTurn and store.addActiveTurn).
        //
        // Require visible history and honor the durable session identity
        // supplied by the active-turn API when available.
        await hydrateActiveTurnsForDisplayedThreads();
      } catch {
        // Best-effort — live SSE stays the source of truth on failure.
      } finally {
        inFlight = false;
      }
    };

    // Reconcile on every app:resync (TASK-1184): each stream hello, which a
    // wake, network return or dropped socket always produces — exactly when a
    // missed turn_complete could have stranded a marker. The resume cursor
    // replays frames missed by a live connection, so there is no interval.
    const offResync = onAppResync(() => void run());
    void run();

    return () => {
      cancelled = true;
      offResync();
    };
  }, [onServerActiveBots]);
}

/** TASK-709: shape of one row returned by /v1/turn-logs (partial — only the
 *  fields we need to synthesize a turn_start). */
interface UpstreamTurnLog {
  id?: string | null;
  bot_id?: string | null;
  user_id?: string | null;
  session_id?: string | null;
  trigger_message_id?: string | null;
  assistant_message_id?: string | null;
  user_prompt?: string | null;
  created_at?: string | null;
  ended_at?: string | null;
  model?: string | null;
  token_usage?: unknown;
  /** The trigger was hidden (ignored); never resurrect it. */
  trigger_hidden?: boolean;
  /** Read-time snapshot of the last transient phase; never stored in turn logs. */
  live_phase?: {
    phase: UpstreamPhase;
    since: number;
    text: string;
    model?: string | null;
    context_tokens?: number | null;
    self_hosted?: boolean | null;
    compactions?: TurnCompaction[] | null;
  } | null;
}

/** TASK-3496: load one trigger row (with its author) into the bot's store. */
export async function adoptUnseenTrigger(
  botId: string,
  messageId: string,
  userId: string | null,
): Promise<boolean> {
  const params = new URLSearchParams({ botId, messageId, before: "0", after: "0" });
  if (userId) params.set("user_id", userId);
  try {
    const res = await fetch(`/api/chat/history/around?${params}`, { cache: "no-store" });
    if (!res.ok) return false;
    const { messages } = normalizeHistoryPayload(await res.json());
    const row = messages.find((m) => m.id === messageId && m.role === "user");
    if (!row) return false;
    useChatStore.getState().upsertMessage(botId, row);
    return true;
  } catch {
    return false;
  }
}

/** TASK-709: reconnect-recovery helper. For every currently-mounted chat
 *  pane, ask llm-bawt which turns are still open on that bot, then keep
 *  only those whose trigger_message_id belongs to the on-screen session
 *  (via the messages already in local history). Replay handleTurnStart for
 *  each — its externalTurnRegistry.registerExternalTurn dedupes on turn_id,
 *  so if the live event still races us there is no double-registration.
 *
 *  Broken into a named function (not a closure) so the exhaustive-deps
 *  linter treats useActiveTurnsReconcile's effect as truly stable, and so
 *  a future test file can exercise the hydration logic without mounting
 *  the whole hook. */
export async function hydrateActiveTurnsForDisplayedThreads(): Promise<void> {
  const targets: Array<{ botId: string; sessionId: string | null }> = [];
  forEachDisplayedThread((botId, sessionId) => {
    targets.push({ botId, sessionId });
  });
  if (targets.length === 0) return;

  // De-dupe by bot — a single /v1/turn-logs?bot_id=X call yields turns for
  // every session that bot has open; we split by session client-side.
  const byBot = new Map<string, Array<string | null>>();
  for (const { botId, sessionId } of targets) {
    const list = byBot.get(botId) ?? [];
    list.push(sessionId);
    byBot.set(botId, list);
  }

  const chat = useChatStore.getState();
  for (const [botId, sessionIds] of byBot.entries()) {
    // F2 (TASK-709 review r1): only synthesize when the user has EXACTLY
    // ONE displayed session for this bot. In a split view with the same
    // bot pinned to two threads we can't attribute a turn's trigger to a
    // specific pane from the (bot, active-turn) shape alone — fanning
    // out to both would cross-inject the user bubble into a thread that
    // does NOT own the turn (registry bleed via the recovery path,
    // exactly the failure mode gating exists to prevent). The live SSE
    // stream carries `session_id` verbatim and routes correctly; live
    // recovery of a split view is deferred until we can attribute the
    // trigger to its owning pane's history without a server round-trip.
    if (sessionIds.length !== 1) continue;
    const [sessionId] = sessionIds;

    const params = new URLSearchParams({
      bot_id: botId,
      active_only: "true",
      since_hours: "6",
      limit: "50",
    });
    const statusesAtRequest = getLiveUpstreamStatuses();
    const res = await fetchTurnLogsWithFallback(params);
    if (!res || !res.ok) continue;
    let turns: UpstreamTurnLog[];
    try {
      const payload = (await res.json()) as { turns?: UpstreamTurnLog[] };
      turns = Array.isArray(payload?.turns) ? payload.turns : [];
    } catch {
      continue; // best-effort per bot
    }
    if (turns.length === 0 || getCurrentDisplayedThread(botId) !== sessionId) continue;
    const phaseSnapshotIsCurrent = getLiveUpstreamStatuses() === statusesAtRequest;

    // Intersect with visible prompts, but don't infer a session from them:
    // the per-bot message bucket can outlive a navigation to another thread.
    const userMsgIds = new Set(
      chat.getBotState(botId).messages
        .filter((m) => m.role === "user" && typeof m.id === "string" && m.id.length > 0)
        .map((m) => m.id as string),
    );

    for (const t of turns) {
      const trigger = typeof t.trigger_message_id === "string" ? t.trigger_message_id : "";
      const turnId = typeof t.id === "string" ? t.id : "";
      if (!trigger || !turnId) continue;
      if (sessionId && t.session_id && t.session_id !== sessionId) continue;
      if (t.ended_at) continue; // active_only is defensive, not authoritative
      if (!userMsgIds.has(trigger)) {
        // TASK-3496: a turn_start missed across a reconnect leaves a delivery
        // whose trigger never reached this window. In the continuous view the
        // trigger belongs here by definition, so fetch that one row (resync
        // REST) and adopt the turn. Thread panes can't attribute it; hidden
        // triggers stay hidden.
        if (sessionId !== null || t.trigger_hidden) continue;
        if (!(await adoptUnseenTrigger(botId, trigger, t.user_id ?? null))) continue;
        if (getCurrentDisplayedThread(botId) !== sessionId) break;
      }
      if (useChatStore.getState().turnCompletions[`${botId}:${turnId}`]) continue;
      const startedTs = t.created_at ? Date.parse(t.created_at) / 1000 : Date.now() / 1000;
      const synthetic: TurnStartEvent = {
        _type: "turn_start",
        turn_id: turnId,
        trigger_message_id: trigger,
        assistant_message_id: t.assistant_message_id ?? null,
        bot_id: botId,
        user_id: t.user_id ?? "",
        // The per-bot message bucket can still contain a previous thread.
        // Never turn a visible trigger into an authoritative session binding.
        session_id: t.session_id ?? null,
        role: "user",
        content: t.user_prompt ?? "",
        ts: Number.isFinite(startedTs) ? startedTs : Date.now() / 1000,
      };
      handleTurnStart(synthetic);
      const usage = parseTurnUsageEvent({
        bot_id: botId, turn_id: turnId, trigger_message_id: trigger,
        token_usage: t.token_usage, model: t.model,
      });
      if (usage) hydrateLiveTurnUsage(usage);
      const phase = t.live_phase;
      // The phase can expire while the turn runs; the usage checkpoint keeps the
      // list. Stale copies are ignored by the store, so both are safe to offer.
      const { umId } = resolveAndCacheTurnMessageId(botId, turnId, trigger);
      for (const list of [usage?.usage.compactions, phase?.compactions]) recordLiveCompactions(botId, turnId, umId, list);
      if (!phase || typeof phase.phase !== "string") continue;
      // The live SSE may already have moved on to streaming (which clears its
      // entry) while this request was in flight. A changed store snapshot means
      // the server read may be stale, even if this turn currently has no entry.
      if (!phaseSnapshotIsCurrent) continue;
      const current = statusesAtRequest[turnId];
      if (current && current.since > phase.since) continue;
      if (useChatStore.getState().turnCompletions[`${botId}:${turnId}`]) continue;
      handleUpstreamStatus({
        _type: "upstream_status",
        bot_id: botId,
        turn_id: turnId,
        trigger_message_id: trigger,
        user_id: t.user_id ?? "",
        phase: phase.phase,
        state: phase.phase,
        since: phase.since,
        text: phase.text,
        model: phase.model,
        self_hosted: phase.self_hosted,
        ts: phase.since,
      });
    }
  }
}
