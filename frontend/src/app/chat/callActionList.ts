/**
 * TASK-4660: what a bot can do in the app when the user asks, in the window its
 * live call runs in or the one they typed in (TASK-4913). Each entry does what the matching button does and says how it went; the
 * bot repeats that. The names are the `call_action` tool's (llm-bawt
 * `mcp_server/call_tools.py`): a new one goes in both. Sign-in, approvals,
 * credentials and anything that deletes data don't belong here.
 */
import { emitAppEvent } from "@/lib/appEvents";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { closeTopOverlay } from "@/lib/ui/overlayStack";
import { chatRouteBot } from "@/lib/botRoute";
import type { BotRecord } from "@/lib/useBots";
import { runAppAction } from "../appActions/appActionStore";
import { cycleActiveBot } from "../appActions/botCycle";
import { callComposerTakeBack } from "../callComposer";
import { hangUpAfterGoodbye } from "../callHangUpAfterGoodbye";
import { effectiveLayout, resolvePanes } from "./splitPanes";
import { getCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { chatBoxKey } from "./useChatUiStore";
import { chatAreaSize, SPLIT_WIDE_QUERY, useSplitView } from "./useSplitView";
import { stopAllPlayback } from "./voice/stopAllPlayback";

export interface CallActionContext {
  /** The bot that was asked. */
  bot: string;
  onCall: boolean;
  /** The words, or the name of the bot it is about. */
  text: string;
  bots: readonly Pick<BotRecord, "slug" | "name">[];
  /** With these words in it, or as the user left it. */
  openSearch: (words: string) => void;
}

export type CallActionAnswer = { done: string } | { error: string };

const done = (what: string): CallActionAnswer => ({ done: what });
const not = (why: string): CallActionAnswer => ({ error: why });

/** Runs `act` on the bot that `text` names, by its name or slug. */
function named({ text, bots }: CallActionContext, act: (bot: string, name: string) => CallActionAnswer): CallActionAnswer {
  const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const want = plain(text);
  const hits = want ? bots.filter((b) => plain(b.slug) === want || plain(b.name) === want) : [];
  return hits.length === 1 ? act(hits[0].slug, hits[0].name) : not(`No single bot is called “${text}”. Ask which one they mean.`);
}

const openChatFirst = "No chat is open there. Open one with ui_navigate first.";

const step = (direction: 1 | -1) => ({ onCall }: CallActionContext) => {
  const bot = cycleActiveBot(direction);
  return bot ? done(`${bot}'s chat is open.${onCall ? " The call is still with you." : ""}`) : not("No other bot is working or has an unread reply.");
};

const ACTIONS: Readonly<Record<string, (ctx: CallActionContext) => CallActionAnswer>> = {
  hang_up: ({ bot }) => {
    hangUpAfterGoodbye(bot);
    return done("The call ends by itself once you stop speaking. End with one short goodbye, unless you have already said it. "
      + "If the user says something else first, the call stays on.");
  },
  stop_playback: () => {
    stopAllPlayback({ call: false });
    return done("Everything playing outside this call was stopped.");
  },
  back: () => {
    if (!(Number(window.history.state?.idx) > 0)) return not("There is no earlier page to go back to.");
    window.history.back();
    return done("Went back.");
  },
  close_popup: () => (closeTopOverlay(window) ? done("Closed the topmost popup. One with unsaved edits asks first.") : not("Nothing is open over the page.")),
  open_conversations: ({ bot }) => (runAppAction("conversations", { botId: chatRouteBot(window.location.pathname) ?? bot }) ? done("The conversations list is open.") : not(openChatFirst)),
  open_events: () => {
    emitAppEvent("app:open-event-log");
    return done("Events is open.");
  },
  open_search: ({ openSearch, text }) => {
    const words = text.trim();
    openSearch(words);
    return done(words ? `Search is open with "${words}" typed in.` : "Search is open.");
  },
  write_message: ({ bot, text }) => {
    if (!text.trim()) return not("Say what to write.");
    // The conversation in front of them: this also runs with no call on.
    callComposerTakeBack(bot, text, chatBoxKey(bot, getCurrentDisplayedThread(bot)));
    return done("It's in your message box, after anything already there. It is not sent: the user sends it.");
  },
  next_bot: step(1),
  previous_bot: step(-1),
  // "Pin this chat" names nobody: it means the one asked.
  pin_chat: (ctx) => named({ ...ctx, text: ctx.text.trim() || ctx.bot }, (bot, name) => {
    if (!window.matchMedia(SPLIT_WIDE_QUERY).matches) return not("This window is too narrow to pin a chat.");
    useSplitView.getState().setPinnedBot(bot);
    return done(`${name}'s chat is pinned.`);
  }),
  unpin_chat: () => {
    if (!useSplitView.getState().pinnedBot) return not("No chat is pinned.");
    useSplitView.getState().setPinnedBot(null);
    return done("Unpinned.");
  },
  add_pane: (ctx) => named(ctx, (bot, name) => {
    const { extraPanes, pinnedBot, orientation, toggleExtraPane } = useSplitView.getState();
    const open = chatRouteBot(window.location.pathname);
    if (!open) return not(openChatFirst);
    const { w, h } = chatAreaSize();
    const { maxPanes } = effectiveLayout(orientation, w, h);
    // What is on screen: a pin or pane kept from a wider window may not fit here.
    const shown = resolvePanes({ urlBot: open, pinnedBot, extraPanes, isValid: (slug) => ctx.bots.some((b) => b.slug === slug), maxPanes });
    if (shown.includes(bot)) return not(`${name} already has a pane.`);
    if (maxPanes < 2) return not("There is no room for a second chat in this window.");
    if (shown.length >= maxPanes) return not("There is no room for another pane on this screen.");
    toggleExtraPane(bot);
    return done(`${name}'s chat is open in another pane.`);
  }),
  remove_pane: (ctx) => named(ctx, (bot, name) => {
    if (!useSplitView.getState().extraPanes.includes(bot)) return not(`${name} has no extra pane.`);
    useSplitView.getState().removeExtraPane(bot);
    return done(`${name}'s pane is closed.`);
  }),
};

/** The avatar's own window has no pages, chats or popups. */
const IN_AVATAR_WINDOW = new Set(["hang_up", "stop_playback"]);

export function runCallAction(action: string, ctx: CallActionContext, avatarWindow = DESKTOP_AVATAR): CallActionAnswer {
  const run = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!run) return not("This app doesn't know that action yet. It may need a reload.");
  if (avatarWindow && !IN_AVATAR_WINDOW.has(action)) return not("That is the avatar's own window, which has only the avatar. Nothing was done.");
  return run(ctx);
}
