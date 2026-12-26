import type { BotActionsRequest } from "./(app)/botActionsRequest";
import type { MessagesRemovedEvent } from "./chat/history/messagesRemoved";
import type { ApprovalResolvedEvent, InterBotDeliveryEvent, TurnCompleteEvent, TurnStartEvent } from "./chat/unifiedEventTypes";
import type { SessionResetDetail } from "./chat/unifiedSessionResetHandler";
import type { BalanceUpdate } from "./chat/usage/balanceEvents";

// The rest of the event map in src/lib/appEvents.ts: payloads that are app types.
declare module "@/lib/appEvents" {
  interface AppEvents {
    "app:approval-resolved": ApprovalResolvedEvent;
    /** Claimed by the bot list; see requestBotActions. */
    "app:bot-actions-request": BotActionsRequest;
    "app:inter-bot-delivery": InterBotDeliveryEvent;
    "app:messages-removed": MessagesRemovedEvent;
    /** An ordinary queued message failed or was cancelled. */
    "app:ordinary-delivery-terminal": InterBotDeliveryEvent;
    /** A balance was written to the usage cache. */
    "app:provider-balance": BalanceUpdate;
    "app:session-reset": SessionResetDetail;
    /** A turn was admitted, whichever thread it belongs to. */
    "app:turn-announced": TurnStartEvent;
    "app:turn-complete": TurnCompleteEvent;
    /** A turn started in the thread on screen. */
    "app:turn-start": TurnStartEvent;
    /** A completed turn carried a balance (useProviderBalanceEvents applies it). */
    "app:usage-balance-update": BalanceUpdate;
  }
}
