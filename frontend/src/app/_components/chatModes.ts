import { botRoute, chatRouteBot } from "@/lib/botRoute";

export type ChatMode = "text" | "call" | "avatar" | "history" | "turns";

/**
 * The Chat dropdown row the route is on (TASK-3485), or null on Home and
 * every non-chat page. A chat with the bot you are calling is the call.
 */
/** Query flag for the pre-call view: a bot's chat opened as "ready to call". */
export const PRE_CALL_PARAM = "call";

/** The bot whose pre-call view the route shows, or null. */
export function preCallBotOf(pathname: string, search: string): string | null {
  const slug = chatRouteBot(pathname);
  return slug && new URLSearchParams(search).get(PRE_CALL_PARAM) === "ready" ? slug : null;
}

export function chatModeOf(pathname: string, callBot: string | null, search = ""): ChatMode | null {
  if (pathname === "/chat/history" || pathname.startsWith("/chat/history/")) return "history";
  if (pathname === "/ops/turn-logs" || pathname.startsWith("/ops/turn-logs/")) return "turns";
  if (isBotAvatarRoute(pathname)) return "avatar";
  const slug = chatRouteBot(pathname);
  if (!slug) return null;
  if (callBot && slug === callBot) return "call";
  return preCallBotOf(pathname, search) ? "call" : "text";
}

/** /avatar or /avatar/<bot> (not its tool pages). */
function isBotAvatarRoute(pathname: string): boolean {
  return pathname === "/avatar" || botRoute(pathname)?.surface === "avatar";
}

const enc = encodeURIComponent;

/**
 * Where each row goes for the selected bot. Voice call opens that bot's
 * pre-call view (no mic until Start call is pressed); during a call it
 * returns to the bot the call is pinned to.
 */
export function chatModeHrefs(slug: string | null, callBot: string | null): Record<ChatMode, string | null> {
  return {
    text: slug ? `/chat/${enc(slug)}` : "/chat",
    call: callBot ? `/chat/${enc(callBot)}` : slug ? `/chat/${enc(slug)}?${PRE_CALL_PARAM}=ready` : null,
    avatar: "/avatar",
    history: slug ? `/chat/history?bot=${enc(slug)}` : "/chat/history",
    turns: slug ? `/ops/turn-logs?bot=${enc(slug)}` : "/ops/turn-logs",
  };
}
