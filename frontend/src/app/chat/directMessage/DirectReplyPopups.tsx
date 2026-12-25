"use client";

/**
 * TASK-3548: replies to a `/msg`, shown where the user is.
 *
 * When a bot answers a `/msg` and the user isn't looking at that bot's chat
 * (its route or a split pane), the answer appears here as a callout growing
 * out of the sender's rail avatar: the bot, what was asked, the answer, Open
 * chat and dismiss. Several replies stack newest first; at phone width only
 * the newest shows, with the rest folded behind a button. Opening a bot's
 * chat clears its callouts, since the replies are on screen there.
 *
 * Speech is not started here: a `/msg` already carries that bot's Speak
 * responses setting into its own turn, so the reply is spoken once.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import { asBotSlug } from "@/lib/botSlug";
import { getPalette } from "@/lib/botColorUtils";
import { LazyRichMarkdown } from "@/lib/LazyMarkdown";
import { notify } from "@/app/notifications";
import { useNavigateToBot } from "../../useNavigateToBot";
import { BotChip } from "../BotChip";
import { useBotColors } from "../useBotColors";
import { useChatStore } from "../useChatStore";
import { chatRouteBot } from "@/lib/botRoute";
import { isBotDisplayed } from "../threads/currentDisplayedThread";
import { previewSnippet } from "../../(app)/botRailPreviews";
import { useDirectReplies, type ShownDirectReply } from "./directReplies";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { directReplyRim } from "./directReplyRim";

/** At or below this width only the newest reply shows (the approved phone fold). */
const PHONE_MAX = 700;
/** Room kept clear for the composer below the stack. */
const BOTTOM_RESERVE = 104;
/** Height the stack always gets: one card with a few lines of answer. */
const MIN_STACK = 320;

interface Placement {
  top: number;
  right: number;
  small: boolean;
}

/** Anchor the stack beside the newest sender's rail avatar, or under the top bar. */
function measure(botSlug: string | undefined): Placement {
  const small = window.innerWidth <= PHONE_MAX;
  const item = botSlug
    ? document.querySelector<HTMLElement>(`[data-app-bot-rail] [data-bot-slug="${CSS.escape(botSlug)}"]`)
    : null;
  const rail = item?.closest<HTMLElement>("[data-app-bot-rail]");
  const itemRect = item?.getBoundingClientRect();
  const railRect = rail?.getBoundingClientRect();
  if (itemRect && railRect && itemRect.height > 0 && itemRect.bottom > 0 && itemRect.top < window.innerHeight) {
    // A sender low on the rail would leave the stack too short to show a
    // whole card, so lift it until at least MIN_STACK fits above the composer.
    const anchored = itemRect.top + itemRect.height / 2 - 44;
    const lowest = window.innerHeight - BOTTOM_RESERVE - MIN_STACK;
    return {
      top: Math.max(8, Math.min(anchored, Math.max(52, lowest))),
      right: Math.max(0, window.innerWidth - railRect.left - 4),
      small,
    };
  }
  return { top: 52, right: 4, small };
}

function ReplyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 14" aria-hidden="true" className="mt-0.5 block shrink-0">
      <path d="M2 1v4q0 4 4 4h8m-4-4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

function OpenIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className="block">
      <path d="M3 13 13 3M4 3h9v9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="block">
      <path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

const CALLOUT_BUTTON = "inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-2xl text-caption text-slate-200 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-cyan-200 active:scale-[.97]";

export default function DirectReplyPopups() {
  const shown = useDirectReplies((s) => s.shown);
  const dismiss = useDirectReplies((s) => s.dismiss);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const navigateToBot = useNavigateToBot();
  const pathname = usePathname();
  const routeBot = chatRouteBot(pathname ?? "");
  const [expanded, setExpanded] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const stackRef = useRef<HTMLElement>(null);
  const botsRef = useRef(bots);
  useEffect(() => { botsRef.current = bots; }, [bots]);

  // Match each tracked /msg to its finished reply as the chat store changes
  // (stream commits) or a new /msg is tracked. Event-driven: store subscriptions.
  useEffect(() => {
    const isVisible = (slug: string) => isBotDisplayed(slug) || chatRouteBot(window.location.pathname) === slug;
    const announce = (arrived: ShownDirectReply[]) => {
      for (const reply of arrived) {
        const bot = botsRef.current.find((b) => b.slug === reply.botSlug);
        const slug = asBotSlug(reply.botSlug, botsRef.current);
        // Events history keeps it after the callout is dismissed; the callout is the live UI.
        notify.info(previewSnippet(reply.content), {
          title: `${bot?.name ?? reply.botSlug} replied`,
          source: "Chat",
          historyOnly: true,
          ...(slug ? { action: { label: "Open chat", onClick: () => navigateToBot(slug, { surface: "chat", message: reply.replyId }) } } : {}),
        });
      }
      if (arrived.length) setExpanded(false);
    };
    // Only rescan when a tracked bot's state or active turns actually changed,
    // not on every streaming token for other bots.
    let seen = new Map<string, unknown[]>();
    const check = (force = false) => {
      const { pending } = useDirectReplies.getState();
      if (!pending.length) { seen = new Map(); return; }
      const { bots: botStates, activeTurnsByBot } = useChatStore.getState();
      const next = new Map(pending.map((p) => [p.botSlug, [botStates[p.botSlug], activeTurnsByBot[p.botSlug]]]));
      const changed = force || [...next].some(([slug, refs]) => {
        const before = seen.get(slug);
        return !before || before[0] !== refs[0] || before[1] !== refs[1];
      });
      seen = next;
      if (changed) announce(useDirectReplies.getState().resolve(botStates, activeTurnsByBot, isVisible));
    };
    // Lite mode projects nothing for an off-screen bot, so also take the
    // server's terminal text for a tracked /msg straight from turn_complete.
    const onTurnComplete = (event: Event) => {
      const detail = (event as CustomEvent<TurnCompleteEvent>).detail;
      if (!detail || detail.status !== "completed" || !detail.response_text?.trim()) return;
      const messageId = useChatStore.getState().getBotState(detail.bot_id).turnToMessageId[detail.turn_id];
      if (!messageId) return;
      announce(useDirectReplies.getState().resolveTerminal(
        { messageId, content: detail.response_text, replyId: detail.assistant_message_id ?? null }, isVisible));
    };
    check(true);
    const offChat = useChatStore.subscribe(() => check());
    const offReplies = useDirectReplies.subscribe((s, prev) => { if (s.pending !== prev.pending) check(true); });
    window.addEventListener("app:turn-complete", onTurnComplete);
    return () => { offChat(); offReplies(); window.removeEventListener("app:turn-complete", onTurnComplete); };
  }, [navigateToBot]);

  // Opening a bot's chat puts its replies on screen: clear their callouts.
  useEffect(() => {
    if (routeBot) useDirectReplies.getState().dismissBot(routeBot);
    for (const reply of useDirectReplies.getState().shown) {
      if (isBotDisplayed(reply.botSlug)) useDirectReplies.getState().dismissBot(reply.botSlug);
    }
  }, [routeBot, pathname]);

  const newest = shown[0]?.botSlug;
  useLayoutEffect(() => {
    if (!shown.length) return;
    const place = () => setPlacement(measure(newest));
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [newest, shown.length]);

  // Escape dismisses the newest reply, unless the user is typing elsewhere.
  useEffect(() => {
    if (!shown.length) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      const inStack = !!active && !!stackRef.current?.contains(active);
      if (!inStack && active && active !== document.body) return;
      event.preventDefault();
      dismiss(useDirectReplies.getState().shown[0].messageId);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown.length, dismiss]);

  const open = useCallback((reply: ShownDirectReply) => {
    const slug = asBotSlug(reply.botSlug, bots);
    if (!slug) return;
    useDirectReplies.getState().dismissBot(reply.botSlug);
    navigateToBot(slug, { surface: "chat", message: reply.replyId });
  }, [bots, navigateToBot]);

  if (!shown.length || !placement || typeof document === "undefined") return null;
  const visible = placement.small && !expanded ? shown.slice(0, 1) : shown;
  const more = shown.length - 1;
  const style: CSSProperties = {
    top: placement.top,
    right: placement.right,
    width: `min(${placement.small ? 333 : 399}px, calc(100vw - ${placement.right}px))`,
    maxHeight: `calc(100dvh - ${placement.top}px - ${BOTTOM_RESERVE}px)`,
  };

  return createPortal(
    <section
      ref={stackRef}
      aria-label="Replies from other chats"
      data-direct-replies=""
      className="pointer-events-none fixed z-[90] flex flex-col items-stretch gap-[13px] overflow-y-auto overscroll-contain pb-6 pl-3 pr-5 pt-4 [scrollbar-width:none]"
      style={style}
    >
      {visible.map((reply) => {
        const bot = bots.find((b) => b.slug === reply.botSlug);
        const name = bot?.name ?? reply.botSlug;
        const palette = bot ? getPalette(colorMap, bot.color) : null;
        const prompt = reply.prompt.trim() || "Sent an attachment";
        return (
          <article
            key={reply.messageId}
            data-direct-reply={reply.messageId}
            data-author-id={reply.botSlug}
            data-author-type="bot"
            className="direct-reply-callout floating-glass-surface pointer-events-auto relative flex-none break-words px-[15px] pb-[17px] text-slate-100"
            style={{ border: `1.5px solid ${directReplyRim(palette)}`, borderRadius: 19 }}
          >
            <header className="-mr-[11px] flex h-14 items-center gap-1">
              <span className="min-w-0 flex-[0_1_auto]">
                <BotChip
                  name={name}
                  palette={null}
                  avatar={bot?.avatar}
                  avatarRender={bot?.avatar_render}
                  size="inline"
                  variant="plain"
                  truncateName
                />
              </span>
              <button
                type="button"
                className={`${CALLOUT_BUTTON} ml-auto gap-[5px] px-[3px]`}
                aria-label={`Open chat with ${name}`}
                onClick={() => open(reply)}
              >
                Open chat <OpenIcon />
              </button>
              <button
                type="button"
                className={`${CALLOUT_BUTTON} w-11 p-0 text-slate-300`}
                aria-label={`Dismiss reply from ${name}: ${prompt}`}
                onClick={() => dismiss(reply.messageId)}
              >
                <CloseIcon />
              </button>
            </header>
            <div className="flex gap-[9px] text-label leading-normal text-[#b6c2d3]" aria-label="You asked">
              <ReplyIcon />
              <span className="min-w-0">{prompt}</span>
            </div>
            <LazyRichMarkdown content={reply.content} htmlCards="compact" className="mt-2.5 text-reading leading-[1.35]" />
          </article>
        );
      })}
      {placement.small && more > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={`${CALLOUT_BUTTON} floating-glass-surface pointer-events-auto flex-none self-end rounded-[14px] border px-4 text-label`}
          style={{ borderColor: "rgba(255, 255, 255, 0.22)" }}
        >
          {expanded ? "Show latest only ↑" : `${more} more ${more === 1 ? "reply" : "replies"} ↓`}
        </button>
      )}
    </section>,
    document.body,
  );
}
