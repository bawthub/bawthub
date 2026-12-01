import { useEffect } from "react";
import { createCrossBotApprovalsSync } from "./crossBotApprovalsSync";
import { installApprovalHydrationTriggers } from "./approvalHydrationTriggers";

/**
 * App-level cold-start/recovery hydration of pending approvals for every agent
 * bot (TASK-1363). Mounted once in the layout so the bell, the tab title and
 * the home "Needs you" panel all read the same complete per-bot buckets, not
 * just the selected bot's.
 *
 * Signal-driven, no polling: initial load, tab focus/visibility, SSE
 * (re)connect, pageshow, online, and the `approvals:refresh` event (dispatched
 * when the bell opens). A silently dead mobile stream is caught by the SSE idle
 * watchdog, whose reconnect fires app:sse-connected (TASK-1672). Live
 * `tool_approval_required` / `approval_resolved` events keep the store fresh
 * between hydrations. The loader adds convergence-bounded rechecks only while
 * an ID is held locally but omitted by the server, never while hidden; the
 * visibility signal here resumes them.
 */
export function useCrossBotApprovalsHydration(botIdsKey: string, userId: string) {
  useEffect(() => {
    const botIds = botIdsKey ? botIdsKey.split("\0") : [];
    if (!botIds.length || !userId) return;
    const sync = createCrossBotApprovalsSync(botIds);

    void sync.load("initial");
    const uninstall = installApprovalHydrationTriggers((trigger) => void sync.load(trigger));
    return () => {
      sync.dispose();
      uninstall();
    };
  }, [botIdsKey, userId]);
}
