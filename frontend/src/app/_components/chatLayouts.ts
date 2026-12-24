import { chatModeHrefs, chatModeOf } from "./chatModes";

/**
 * TASK-3927: the Chat menu's layout picker. A bot's chat is shown as its
 * messages, its avatar, or both; exactly one is on screen at a time.
 */
export type ChatLayout = "messages" | "avatar" | "both";

/**
 * The layout on screen, read from the page itself so it is right however the
 * page got there. Null on Home, History and every page that is neither a chat
 * nor an avatar. `chatShown` is any chat beside or over the avatar.
 */
export function chatLayoutOf(pathname: string, chatShown: boolean): ChatLayout | null {
  const mode = chatModeOf(pathname, null);
  if (mode === "text") return "messages";
  if (mode === "avatar") return chatShown ? "both" : "avatar";
  return null;
}

export interface LayoutMove {
  /** Page to open; null when already on it. */
  href: string | null;
  /** How the avatar page is arranged; null when it isn't shown. */
  avatar: {
    bot: string | null;
    /** The page's own conversation is open (a pinned chat isn't it). */
    conversation: boolean;
    /** Pinned and extra chats step aside on the avatar page. They stay open
     *  everywhere else. */
    aside: boolean;
  } | null;
}

/** How to get to `to` from whatever is on screen; null when it already is. */
export function planLayout(to: ChatLayout, now: {
  current: ChatLayout | null;
  /** The bot the menu names. */
  bot: string | null;
  /** The bot of an active call; the avatar page always shows it. */
  callBot: string | null;
  /** The pinned chat's bot, if that bot exists. */
  pinnedBot: string | null;
  /** The avatar page has room for a chat beside the avatar. */
  wide: boolean;
}): LayoutMove | null {
  if (to === now.current) return null;
  if (to === "messages") return { href: chatModeHrefs(now.bot, null).text, avatar: null };
  const bot = now.callBot ?? now.bot;
  // Both beside a chat pinned to this same bot uses that chat.
  const usesPin = to === "both" && now.wide && !!bot && now.pinnedBot === bot;
  const onAvatar = now.current === "avatar" || now.current === "both";
  return {
    href: onAvatar ? null : chatModeHrefs(bot, null).avatar,
    avatar: { bot, conversation: to === "both" && !usesPin, aside: !usesPin },
  };
}
