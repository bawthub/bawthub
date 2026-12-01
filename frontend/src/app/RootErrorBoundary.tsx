/**
 * RootErrorBoundary — the app must never render a blank screen.
 * ─────────────────────────────────────────────────────────────
 * Without a root boundary, ANY uncaught render error (including a lazy route
 * chunk that fails to load) makes React 19 unmount the whole tree. The splash
 * is already gone by then, so the user is left staring at the bare body
 * background — and because `useVersionGate` lives inside the unmounted tree,
 * the auto-update escape hatch dies with it. On mobile that state persists
 * across tab resumes until the browser cache is wiped ("reinstall the app").
 *
 * Common trigger: a backgrounded mobile tab resumes holding an old module
 * graph (prod deploy replaced hashed chunks; dev server restarted / re-
 * optimized deps), so the next `import()` rejects.
 *
 * Chunk recovery waits for the server before a guarded reload. A different
 * failing module can get one follow-up. If the guard refuses, show Retry.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError, recoverFromStaleChunk } from "@/lib/staleChunkRecovery";
import { RecoverySurface } from "@/lib/RecoverySurface";
import { sanitizedCrashTrace } from "@/lib/crashTrace";

interface State {
  error: Error | null;
  reloading: boolean;
}

export default class RootErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, State> {
  state: State = { error: null, reloading: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[RootErrorBoundary]", error, info.componentStack);
    window.__bawtStartup?.record(error);
    // Report directly: the opt-in console forwarder lives inside the tree that
    // just crashed, so without this a mobile-only crash leaves no trace.
    try {
      void fetch("/api/clog", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entries: [{
            ts: Date.now(),
            level: "error",
            url: window.location.origin,
            text: `${window.__bawtStartup?.report() ?? "Sanitized startup report unavailable."}\n${sanitizedCrashTrace(error, info.componentStack)}`,
          }],
        }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      /* reporting is best-effort */
    }
    if (isChunkLoadError(error) && recoverFromStaleChunk(error)) {
      this.setState({ reloading: true });
    }
  }

  componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey?: string }>): void {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, reloading: false });
    }
  }

  retryChunk = (): void => {
    if (recoverFromStaleChunk(this.state.error)) this.setState({ reloading: true });
    else window.location.reload(); // Explicit user action, never a silent no-op.
  };

  render(): ReactNode {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;

    return <RecoverySurface phase={reloading ? "route" : "error"} failed={!reloading} error={error}
      retry={!reloading && isChunkLoadError(error) ? this.retryChunk : undefined} />;
  }
}
