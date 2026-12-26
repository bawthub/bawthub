/**
 * TASK-3497: the app-side half of lite promotion (see litePromotion.ts).
 * Kept apart so the promotion logic is testable without the chat store.
 */
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import type { PromotionDeps } from "./litePromotion";
import { emitAppEvent } from "@/lib/appEvents";

const HYDRATE_TIMEOUT_MS = 12_000;
/** Rows this recent survive eviction (a just-sent or failed bubble with Retry). */
const EVICT_KEEP_RECENT_MS = 120_000;

function ts(v: unknown): number {
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") { const n = Date.parse(v); return Number.isNaN(n) ? 0 : n; }
  return 0;
}

export function litePromotionDeps(userId: string): PromotionDeps {
  return {
    // Every mounted pane of the bot runs its authoritative tail rebase and
    // hands back the load's promise, which settles only after the resume scan
    // and tool activity. No pane answered (avatar/call only): nothing to read.
    hydrate: (bot) => {
      const hydrations: Promise<void>[] = [];
      const abort = new AbortController();
      emitAppEvent("app:active-history-reconcile", { botIds: [bot], userId, hydrations, signal: abort.signal });
      if (!hydrations.length) return Promise.resolve();
      // Giving up aborts the load first, so its late writes are ignored.
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => { abort.abort(); resolve(); }, HYDRATE_TIMEOUT_MS);
        void Promise.allSettled(hydrations).then(() => { clearTimeout(timer); resolve(); });
      });
    },
    turnCovered: (bot, turn) => !!useChatStore.getState().turnCompletions[`${bot}:${turn}`],
    redispatch: (raw) => dispatchUnifiedEvent(raw, userId, { fromBuffer: true }),
    // Drop an off-screen bot's transcript at once, keeping only rows that are
    // recent or belong to a running turn. Active turns, approvals, questions and
    // completions live outside `messages` and are untouched, so there is
    // nothing to retry later.
    evict: (bot) => {
      const s = useChatStore.getState();
      const messages = s.bots[bot]?.messages ?? [];
      if (!messages.length) return;
      const now = Date.now();
      const activeIds = new Set((s.activeTurnsByBot[bot] ?? []).map((t) => s.bots[bot]?.turnToMessageId?.[t]).filter((id): id is string => !!id));
      const kept = messages.filter((m) => now - ts(m.timestamp) < EVICT_KEEP_RECENT_MS || (m.id != null && activeIds.has(m.id)));
      if (kept.length === messages.length) return;
      if (kept.length) s.setMessages(bot, kept);
      else s.clearMessages(bot);
    },
  };
}
