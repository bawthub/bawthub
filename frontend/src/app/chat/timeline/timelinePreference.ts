import { accountPreferenceDefault } from "@/lib/productDefaults";

// Shared appearance preference for the URL chat pane's left timeline rail.
// Off unless a user turns it on (TASK-2896).
export const SHOW_CHAT_TIMELINE_KEY = "chat-show-timeline";
export const DEFAULT_SHOW_CHAT_TIMELINE = accountPreferenceDefault(SHOW_CHAT_TIMELINE_KEY, false);
