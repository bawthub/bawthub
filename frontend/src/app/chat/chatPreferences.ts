import { usePreference } from "@/lib/preferences";
import { DEFAULT_INJECT_USER_PREFIX, INJECT_USER_PREFIX_KEY } from "@/lib/productDefaults";
import { DEFAULT_SHOW_CHAT_TIMELINE, SHOW_CHAT_TIMELINE_KEY } from "./timeline/timelinePreference";

/** The "inject user prefix" account preference, shared by both composers. */
export function useInjectUserPrefix() {
  return usePreference<boolean>(INJECT_USER_PREFIX_KEY, DEFAULT_INJECT_USER_PREFIX);
}

/** Whether the chat pane shows its timeline rail. */
export function useShowChatTimeline() {
  return usePreference(SHOW_CHAT_TIMELINE_KEY, DEFAULT_SHOW_CHAT_TIMELINE);
}
