import type { ConversationPhase } from "../useVoiceCallEngine";

/**
 * TASK-3049: the phone's ongoing-call notification shows the call's state in
 * one word and offers Mute/Unmute and End, on the lock screen too.
 */
export type CallNotificationStatus = "Listening" | "Thinking" | "Talking" | "Paused" | "Muted";

/** Matches the in-app call label (callStatusLabel): Muted wins, then the bot
 *  working, speaking, or listening with auto-reply paused. */
export function callNotificationStatus(
  phase: ConversationPhase | null | undefined,
  isMuted: boolean,
  isPaused = false,
): CallNotificationStatus {
  if (isMuted) return "Muted";
  if (phase === "waiting_llm" || phase === "streaming_text") return "Thinking";
  if (phase === "speaking_tts") return "Talking";
  return isPaused ? "Paused" : "Listening";
}

/** The key that changes only when the notification would read differently. */
export function callNotificationKey(status: CallNotificationStatus, isMuted: boolean): string {
  return `${status}|${isMuted ? 1 : 0}`;
}
