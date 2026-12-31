import { useEffect } from "react";

import { useChatStore } from "./useChatStore";
import { forEachDisplayedThread, getCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { threadShowsSession } from "./threads/privateSessions";
import { handleTurnStart } from "./commitServerOriginatedTurn";
import { recoverMissedTurnCompletions } from "./turns/recoverMissedTurnCompletions";
import { fetchRunningTurns, type RunningTurnRow } from "./turnLogs";
import { trackRunningTurns } from "./turns/liveTurns";
import { useRunningTurnsKnown } from "@/lib/runningTurnsKnown";
import { handleUpstreamStatus } from "./unifiedUpstreamStatusHandler";
import { getLiveUpstreamStatuses, type LiveUpstreamStatus } from "./status/liveUpstreamStatus";
import type { TurnStartEvent } from "./unifiedEventTypes";
import { hydrateLiveTurnUsage } from "./usage/liveTurnUsage";
import { parseTurnUsageEvent } from "./usage/turnUsageEvent";
import { recordLiveCompactions } from "./status/inlineCompaction";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { onAppResync } from "@/lib/appResync";
import { normalizeHistoryPayload } from "./history/normalize";

interface ActiveTurnsReconcileOptions {
  /** requestedAt: Date.now() just before the running turns were requested. */
  onServerActiveBots: (activeBotIds: ReadonlySet<string>, requestedAt: number) => void;
}

/**
 * Durability net for the global "bot in turn" indicator.
 *
 * A recorded turn can outlive the real one when its terminal SSE event is
 * missed, and a turn already running at page load was never announced here.
 * Reconcile the record with the backend on mount and on every app:resync
 * (connect, reconnect, wake, network return; TASK-1184), never on a timer.
 * A turn ends only through its own finished row, handled like the missed
 * event; being absent from the running list proves nothing. Failed reads
 * preserve local state.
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
        // Check exact terminal rows first, even if the running list fails;
        // this also retires phase-only "Thinking" indicators after missed SSE.
        await recoverMissedTurnCompletions(snapshot, phaseSnapshot);
        if (cancelled) return;
        const read = await readRunningTurns();
        if (!read || cancelled) return;
        trackRunningTurns(read.turns);
        useRunningTurnsKnown.setState({ known: true, readAt: Date.now() });
        onServerActiveBots(new Set(read.turns.map((turn) => turn.bot_id)), read.requestedAt);
        // TASK-709: a displayed thread also needs the missed turn_start itself
        // (prompt, usage, phase), or its reply stays inert until the turn ends.
        await hydrateActiveTurnsForDisplayedThreads(read);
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

interface RunningTurnsRead {
  turns: RunningTurnRow[];
  requestedAt: number;
  /** Phases known when the read was sent: a later change makes its phases stale. */
  statusesAtRequest: Record<string, LiveUpstreamStatus>;
}

async function readRunningTurns(): Promise<RunningTurnsRead | null> {
  const requestedAt = Date.now();
  const statusesAtRequest = getLiveUpstreamStatuses();
  const turns = await fetchRunningTurns();
  return turns && { turns, requestedAt, statusesAtRequest };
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
 *  pane, take the turns still running on that bot (from the resync's read,
 *  or a fresh one once a pane's history has loaded), then keep only
 *  those whose trigger_message_id belongs to the on-screen session (via the
 *  messages already in local history). Replay handleTurnStart for each; the store dedupes on turn_id, so a racing live event adds nothing.
 *
 *  Broken into a named function (not a closure) so the exhaustive-deps
 *  linter treats useActiveTurnsReconcile's effect as truly stable, and so
 *  a future test file can exercise the hydration logic without mounting
 *  the whole hook. */
export async function hydrateActiveTurnsForDisplayedThreads(resyncRead?: RunningTurnsRead): Promise<void> {
  const read = resyncRead ?? await readRunningTurns();
  if (!read?.turns.length) return;
  const { statusesAtRequest } = read;
  const phaseSnapshotIsCurrent = getLiveUpstreamStatuses() === statusesAtRequest;
  const targets: Array<{ botId: string; sessionId: string | null }> = [];
  forEachDisplayedThread((botId, sessionId) => {
    targets.push({ botId, sessionId });
  });
  if (targets.length === 0) return;

  // The list has every session a bot has open; split it by session here.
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

    const turns = read.turns.filter((turn) => turn.bot_id === botId);
    // An earlier bot's prompt read may have let this pane move on.
    if (!turns.length || getCurrentDisplayedThread(botId) !== sessionId) continue;

    // Intersect with visible prompts, but don't infer a session from them:
    // the per-bot message bucket can outlive a navigation to another thread.
    const userMsgIds = new Set(
      chat.getBotState(botId).messages
        .filter((m) => m.role === "user" && typeof m.id === "string" && m.id.length > 0)
        .map((m) => m.id as string),
    );

    for (const t of turns) {
      const trigger = typeof t.trigger_message_id === "string" ? t.trigger_message_id : "";
      const turnId = t.id;
      if (!trigger) continue;
      if (!threadShowsSession(sessionId, t.session_id)) continue;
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
        lane: t.lane ?? null,
        role: "user",
        // An empty stored prompt says nothing about the message: leave it out so
        // the bubble keeps the text it already shows.
        content: t.user_prompt || undefined,
        author: t.trigger_author,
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
