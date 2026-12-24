/** The two chats of one bot: Main, and the side chat opened beside it (TASK-3888). */
export type ChatLane = "main" | "side";

/** How each chat is named on screen. */
export const LANE_NAME: Record<ChatLane, string> = { main: "Main", side: "Side chat" };

/** Why llm-bawt refused something because of the side chat, in plain words. */
export const SIDE_REFUSAL_TEXT = {
  side_ended: "This side chat has ended.",
  side_running: "Your side chat is still running. Stop it or let it finish, then start a new chat.",
  side_busy: "Side chat is still replying.",
  side_new_unsupported: "New chat starts Main over. Switch to Main first.",
  side_unsupported: "This bot can't have a side chat.",
} as const;

export type SideRefusalCode = keyof typeof SIDE_REFUSAL_TEXT;

export const isSideRefusalCode = (value: unknown): value is SideRefusalCode =>
  typeof value === "string" && Object.hasOwn(SIDE_REFUSAL_TEXT, value);
