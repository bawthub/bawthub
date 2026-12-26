import type { AppEventName } from "@/lib/appEvents";
import type { StateTopic } from "@/lib/notifications/liveRefresh";

/** What refreshes the delivery queue page: delivery moves, plus turn start and
 *  end so "Open turn" follows the bot, plus the server's `deliveries` state
 *  change. Missed events are repaired by app:resync (TASK-1308 C0b). */
export const QUEUE_REFRESH = {
  windowEvents: ["app:inter-bot-delivery", "app:turn-announced", "app:turn-start", "app:turn-complete"] satisfies AppEventName[],
  stateTopics: ["deliveries"] as StateTopic[],
  delayMs: 500,
};
