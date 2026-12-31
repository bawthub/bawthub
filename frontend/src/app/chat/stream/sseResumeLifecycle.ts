import { HISTORY_RECONCILE_GAP_MS } from "../history/longGapRecovery";
import type { LiveStream } from "@/lib/liveStream";
import { emitAppResync, type AppResyncDetail, type AppResyncReason } from "@/lib/appResync";
import { emitAppEvent } from "@/lib/appEvents";

/** Foreground and reconnect signals for the app-level SSE transport. */
interface ResumeState {
  es: LiveStream | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  attempt: number;
  wasHidden: boolean;
  hiddenAt: number | null;
  disconnectedAt: number | null;
  pendingGapMs: number;
  lastActivityAt: number;
  /** Why the pending reconnect happens; the next `hello` reports it in app:resync. */
  resyncReason?: AppResyncReason | null;
  /** A hello arrived on this page before, so the next one is a reconnect. */
  connectedOnce?: boolean;
  /** TASK-3181/3691: the resync this hello deferred to the server's since_replay verdict. */
  sinceVerdictPending?: AppResyncDetail | null;
  /** TASK-3691: the app process that sent the last hello. */
  bootId?: string | null;
  /** The page came back from hidden and the stream hasn't caught up yet. */
  returning?: boolean;
}

/** The wait before the nth reconnect: at most 4 s for the first minute, so a
 * page notices soon after a 20 s server restart ends (TASK-4470), then 30 s. */
export const reconnectDelayMs = (attempt: number) => attempt < 15 ? Math.min(1000 * 2 ** attempt, 4_000) : 30_000;

/** Replay margin before the page's load time (TASK-3181). */
export const FIRST_CONNECT_SINCE_MARGIN_MS = 5_000;
/** Above this client/server clock gap the replay can't be trusted to cover the page's fetches. */
export const FIRST_CONNECT_MAX_CLOCK_SKEW_MS = 4_000;

/**
 * TASK-3181: on the page's first user stream, ask the server to replay every
 * event published since just before the page loaded. The page's initial
 * fetches plus that replay then miss nothing, so when the server's later
 * `since_replay` frame proves the replay was gapless, the first connect needs
 * no app:resync (which used to refetch everything the page had just fetched).
 */
export function firstConnectSinceQuery(st: { connectedOnce?: boolean }, timeOrigin = performance.timeOrigin): string {
  if (st.connectedOnce || !Number.isFinite(timeOrigin) || timeOrigin <= 0) return "";
  return `&since=${Math.floor(timeOrigin) - FIRST_CONNECT_SINCE_MARGIN_MS}`;
}

/**
 * True when the server set up the `since` replay and the two clocks agree
 * closely enough; the resync then waits for the `since_replay` verdict.
 */
export function firstConnectReplayPending(
  hello: { since_applied?: unknown; ts?: unknown } | null | undefined,
  sentSince: boolean,
  now = Date.now(),
): boolean {
  if (!sentSince || hello?.since_applied !== true || typeof hello.ts !== "string") return false;
  const serverNow = Date.parse(hello.ts);
  return Number.isFinite(serverNow) && Math.abs(serverNow - now) < FIRST_CONNECT_MAX_CLOCK_SKEW_MS;
}

export function createSseResumeLifecycle(
  st: ResumeState,
  isCancelled: () => boolean,
  scheduleReconnect: (immediate?: boolean) => void,
) {
  const forceReconnect = (reason: string, resync: AppResyncReason = "reconnect") => {
    if (isCancelled()) return;
    const idleMs = Date.now() - st.lastActivityAt;
    if (st.es && st.es.readyState === EventSource.OPEN && idleMs < 30_000) return;
    st.resyncReason = resync;
    // Wall-clock since the last frame (heartbeats arrive every 15s), so a
    // frozen-JS or bfcache-restored page (iOS pageshow persisted, Android
    // freeze) still reports its true gap even if the socket already closed.
    if (idleMs >= HISTORY_RECONCILE_GAP_MS) {
      st.pendingGapMs = Math.max(st.pendingGapMs, idleMs);
    }
    console.log("[SSE] Forcing reconnect:", reason);
    st.attempt = 0;
    if (st.reconnectTimer) {
      clearTimeout(st.reconnectTimer);
      st.reconnectTimer = null;
    }
    if (st.disconnectedAt === null) st.disconnectedAt = Date.now();
    st.es?.close();
    st.es = null;
    scheduleReconnect(true);
  };

  /** One app:returned per return from hidden, once this window is current. */
  const caughtUp = (rereading: boolean) => {
    if (!st.returning) return;
    st.returning = false;
    emitAppEvent("app:returned", { rereading });
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      if (!st.wasHidden) st.hiddenAt = Date.now();
      st.wasHidden = true;
      return;
    }
    if (!st.wasHidden) return;
    st.wasHidden = false;
    const hiddenMs = st.hiddenAt === null ? 0 : Date.now() - st.hiddenAt;
    st.hiddenAt = null;
    if (hiddenMs >= HISTORY_RECONCILE_GAP_MS) {
      st.pendingGapMs = Math.max(st.pendingGapMs, hiddenMs);
    }
    // TASK-3691: an open socket that delivered a frame (heartbeats every 15s)
    // in the last 30s is live, so a tab return does nothing. A frozen tab
    // (Safari/Android freeze) saw no frames, fails that check and reconnects;
    // the resume cursor (TASK-2029) replays what it missed.
    st.returning = true;
    forceReconnect("tab visible", "wake");
    if (st.es) caughtUp(false); // still live: nothing was missed
  };

  return {
    forceReconnect,
    /** A transport error drops the socket; keep an earlier wake/online cause. */
    // TASK-3013: a wake whose attempt failed (server down) needs the full
    // reconnect schedule, not the quiet one-read wake path.
    noteDropped: () => {
      if (st.resyncReason == null || st.resyncReason === "wake") st.resyncReason = "reconnect";
    },
    /**
     * TASK-1184: the one app:resync per hello, after the stream's own signals.
     * TASK-3181/TASK-3691: when the server will send a `since_replay` verdict
     * (first connect with `since`, or any reconnect), the resync waits for it
     * and is skipped when the replay proved gapless: the stream then holds
     * everything the page missed, so nothing needs a re-read.
     */
    resyncAfterHello: (gapMs: number, replayPending = false, bootId?: unknown): boolean => {
      const reason = st.resyncReason ?? (st.connectedOnce ? "reconnect" : "connect");
      st.resyncReason = null;
      st.connectedOnce = true;
      // A different boot id means the app restarted: its in-memory state is
      // gone even when the Redis replay is gapless, so read once, now.
      const boot = typeof bootId === "string" && bootId ? bootId : null;
      const restarted = !!boot && !!st.bootId && st.bootId !== boot;
      if (boot) st.bootId = boot;
      if (restarted) replayPending = false;
      // A connection that dropped before its verdict proved nothing: its
      // replay may not have run, and the next cursor doesn't cover its window.
      const unproven = st.sinceVerdictPending;
      if (unproven) emitAppResync(unproven);
      st.sinceVerdictPending = replayPending && !unproven ? { reason, gapMs } : null;
      if (st.sinceVerdictPending) return false;
      emitAppResync({ reason, gapMs });
      caughtUp(true);
      return restarted;
    },
    /**
     * The `since_replay` frame's data; anything but `covered: true` resyncs.
     * Returns the deferred resync it emitted (null when covered or none was
     * pending), so the stream can start its authoritative recovery.
     */
    onSinceReplay: (data: string): AppResyncDetail | null => {
      const pending = st.sinceVerdictPending;
      if (!pending) return null;
      st.sinceVerdictPending = null;
      let covered = false;
      try { covered = (JSON.parse(data) as { covered?: unknown }).covered === true; } catch { /* resync */ }
      if (!covered) emitAppResync(pending);
      caughtUp(!covered);
      if (covered) return null;
      return pending;
    },
    onVisibilityChange,
    onPageShow: () => forceReconnect("pageshow", "wake"),
    onOnline: () => forceReconnect("network online", "online"),
    // Only reconnects (and so resyncs) when the socket has gone quiet.
    onFocus: () => forceReconnect("window focus", "wake"),
  };
}
