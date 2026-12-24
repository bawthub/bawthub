import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { useDesktopFrame } from "@/app/avatar/desktopMode";
import { dismissStartupSplash } from "./dismissStartupSplash";

export type RecoveryPhase = "app" | "signin" | "identity" | "setup" | "route" | "error";
interface RecoveryOptions {
  phase: RecoveryPhase;
  failed?: boolean;
  error?: unknown;
  retry?: () => void;
  contextual?: boolean;
  returnToChat?: () => void;
}
export const ChatRecoveryContext = createContext<{ returnToChat?: () => void } | null>(null);
interface StartupRecovery {
  mount(host: HTMLElement, options: RecoveryOptions): { dispose(): void };
  ready(): void;
  build(value: string): void;
  record(error: unknown): void;
  report(): string;
}
declare global {
  interface Window { __bawtStartup?: StartupRecovery }
}

/** A commit, not entry-point scheduling, is the handoff from static HTML. */
export function useUsablePage(): void {
  useLayoutEffect(() => {
    if (window.__bawtStartup) window.__bawtStartup.ready();
    else dismissStartupSplash();
  }, []);
}

export function UsablePage({ children }: { children: ReactNode }) {
  useUsablePage();
  return children;
}

/**
 * Reuses the bootstrap's actual markup, styles, finite clock and sanitizer.
 * In a routed pane this is normal flow, never a viewport-blocking overlay.
 */
export function RecoverySurface({ phase, failed, error, retry }: RecoveryOptions) {
  const host = useRef<HTMLDivElement>(null);
  const chat = useContext(ChatRecoveryContext);
  const returnToChat = chat?.returnToChat;
  const contextual = chat !== null;
  const hasController = typeof window !== "undefined" && Boolean(window.__bawtStartup);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element || !window.__bawtStartup) return;
    const panel = window.__bawtStartup.mount(element, { phase, failed, error, retry, contextual, returnToChat });
    // A usable recovery UI is now present; it is safe to hand off the splash.
    window.__bawtStartup.ready();
    return () => panel.dispose();
  }, [phase, failed, error, retry, contextual, returnToChat]);
  useUsablePage();
  useDesktopFrame(Boolean(failed));
  return (
    <div ref={host} style={{ minWidth: 0, width: "100%" }}>
      {/* Last resort if an extension/CSP blocked the inline controller too. */}
      {!hasController && <section style={{ padding: 24, color: "#e2e8f0", background: "#0f172a", font: "16px/1.5 system-ui" }}>
        <h1>{failed ? "This page could not open" : "Opening BawtHub"}</h1>
        <p>Phase: {phase}. Startup diagnostics are unavailable if the recovery script was blocked.</p>
        {retry && <button onClick={retry} style={{ minHeight: 44 }}>Retry</button>}{" "}
        <button onClick={() => window.location.reload()} style={{ minHeight: 44 }}>Reload</button>{" "}
        <a href="/" style={{ display: "inline-block", padding: 12 }}>Home</a>
      </section>}
    </div>
  );
}
