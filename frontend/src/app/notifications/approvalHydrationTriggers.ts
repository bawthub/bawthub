import { onAppResync, type AppResyncReason } from "../chat/stream/appResync";
import type { ApprovalHydrationTrigger } from "./crossBotApprovalsSync";

type Listen = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export interface ApprovalHydrationTriggerDeps {
  win?: Listen;
  isVisible?: () => boolean;
}

/** The trigger name each resync reason reports in the stale-clear clog line. */
const RESYNC_TRIGGER: Record<AppResyncReason, ApprovalHydrationTrigger> = {
  connect: "connect",
  reconnect: "connect",
  wake: "visibility",
  online: "online",
};

/**
 * Wires every signal that re-hydrates pending approvals to `load(trigger)`.
 * No polling and no wake listeners of its own (TASK-1184): the stream
 * controller's `app:resync` covers connect, reconnect (including the idle
 * watchdog), tab wake, bfcache restore and network return. `approvals:refresh`
 * is the bell opening. The loader's inFlight guard coalesces overlapping
 * signals. Each trigger name reaches the stale-clear clog line, so a missed
 * path shows which signal caught it. Returns the uninstaller.
 */
export function installApprovalHydrationTriggers(
  load: (trigger: ApprovalHydrationTrigger) => void,
  deps: ApprovalHydrationTriggerDeps = {},
): () => void {
  const win = deps.win ?? window;
  const isVisible = deps.isVisible ?? (() => document.visibilityState === "visible");

  const onOpen = () => { if (isVisible()) load("open"); };
  win.addEventListener("approvals:refresh", onOpen);
  const offResync = onAppResync(({ reason }) => { if (isVisible()) load(RESYNC_TRIGGER[reason]); }, win);

  return () => {
    win.removeEventListener("approvals:refresh", onOpen);
    offResync();
  };
}
