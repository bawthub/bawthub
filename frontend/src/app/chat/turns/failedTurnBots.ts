import { create } from "zustand";

/**
 * Bots whose most recent turn died (turn_complete status "error"/"timeout").
 *
 * Drives the blinking red status light on the bot rail so a background
 * failure (e.g. an upstream proxy timeout) is noticed without opening the
 * chat. Set from the `app:turn-complete` window event (re-dispatched by the
 * unified SSE handler for every turn from every client) and cleared when the
 * user looks at the bot or the bot starts a new turn (handleTurnStart).
 * Client-only, not persisted across reloads.
 *
 * "cancelled" is deliberately NOT a failure: it is a user-initiated stop.
 */
const FAILED_STATUSES: ReadonlySet<string> = new Set(["error", "timeout"]);

export function isFailedTurnStatus(status: string | null | undefined): boolean {
  return !!status && FAILED_STATUSES.has(status);
}

interface FailedTurnBotsState {
  failed: Record<string, true>;
  markFailed: (botId: string) => void;
  clearFailed: (botId: string) => void;
}

export const useFailedTurnBots = create<FailedTurnBotsState>((set) => ({
  failed: {},
  markFailed: (botId) =>
    set((s) => (s.failed[botId] ? s : { failed: { ...s.failed, [botId]: true } })),
  clearFailed: (botId) =>
    set((s) => {
      if (!s.failed[botId]) return s;
      const rest = { ...s.failed };
      delete rest[botId];
      return { failed: rest };
    }),
}));

// Module-scope subscription: this module is imported by handleTurnStart's
// module, so it is live whenever the unified event stream is.
if (typeof window !== "undefined") {
  window.addEventListener("app:turn-complete", (e) => {
    const detail = (e as CustomEvent<{ bot_id?: string; status?: string }>).detail;
    if (detail?.bot_id && isFailedTurnStatus(detail.status)) {
      useFailedTurnBots.getState().markFailed(detail.bot_id);
    }
  });
}
