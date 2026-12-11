import { HISTORY_RECONCILE_GAP_MS } from "../history/longGapRecovery";
import { emitAppResync, type AppResyncReason } from "./appResync";

/** Foreground and reconnect signals for the app-level SSE transport. */
interface ResumeState {
  es: EventSource | null;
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
    // Safari may keep a socket OPEN while JS is frozen. An open socket cannot
    // prove the tab processed its events, so reconnect after any hidden spell;
    // the resume cursor (TASK-2029) makes that reconnect replay what was missed.
    if (st.disconnectedAt === null) st.disconnectedAt = Date.now();
    st.es?.close();
    st.es = null;
    forceReconnect("tab visible", "wake");
  };

  return {
    forceReconnect,
    /** A transport error drops the socket; keep an earlier wake/online cause. */
    // TASK-3013: a wake whose attempt failed (server down) needs the full
    // reconnect schedule, not the quiet one-read wake path.
    noteDropped: () => {
      if (st.resyncReason == null || st.resyncReason === "wake") st.resyncReason = "reconnect";
    },
    /** TASK-1184: the one app:resync per hello, after the stream's own signals. */
    resyncAfterHello: (gapMs: number) => {
      const reason = st.resyncReason ?? (st.connectedOnce ? "reconnect" : "connect");
      st.resyncReason = null;
      st.connectedOnce = true;
      emitAppResync({ reason, gapMs });
    },
    onVisibilityChange,
    onPageShow: () => forceReconnect("pageshow", "wake"),
    onOnline: () => forceReconnect("network online", "online"),
    // Only reconnects (and so resyncs) when the socket has gone quiet.
    onFocus: () => forceReconnect("window focus", "wake"),
  };
}
