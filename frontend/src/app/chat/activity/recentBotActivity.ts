import { create } from "zustand";
import type { TurnStartEvent } from "../unifiedEventTypes";

export type BotActivityTimes = Readonly<Record<string, number>>;
const EMPTY_ACTIVITY: BotActivityTimes = {};

interface RecentBotActivityState {
  /** Latest turn start, in epoch milliseconds; survives Home unmounting. */
  byUser: Record<string, BotActivityTimes>;
  recordStart: (event: Pick<TurnStartEvent, "user_id" | "bot_id" | "ts">) => void;
}

/** Small projection of the existing global SSE stream, not another subscription. */
export const useRecentBotActivity = create<RecentBotActivityState>((set) => ({
  byUser: {},
  recordStart: ({ user_id, bot_id, ts }) => {
    if (!user_id || !bot_id || !Number.isFinite(ts) || ts <= 0) return;
    const time = ts * 1000;
    set((state) => {
      const previous = state.byUser[user_id] ?? EMPTY_ACTIVITY;
      if ((previous[bot_id] ?? 0) >= time) return state;
      return { byUser: { ...state.byUser, [user_id]: { ...previous, [bot_id]: time } } };
    });
  },
}));

export function selectBotActivity(state: RecentBotActivityState, userId: string): BotActivityTimes {
  return state.byUser[userId] ?? EMPTY_ACTIVITY;
}

export interface RecentBotTurn {
  bot_id: string;
  created_at: string;
}

/** A late HTTP snapshot or replay must never roll a newer streamed start back. */
export function mergeBotActivity(
  turns: readonly RecentBotTurn[],
  live: BotActivityTimes,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const turn of turns) {
    const time = Date.parse(turn.created_at);
    if (Number.isFinite(time) && time > (Date.parse(result.get(turn.bot_id) ?? "") || 0)) {
      result.set(turn.bot_id, turn.created_at);
    }
  }
  for (const [botId, time] of Object.entries(live)) {
    if (time > (Date.parse(result.get(botId) ?? "") || 0)) {
      result.set(botId, new Date(time).toISOString());
    }
  }
  return result;
}
