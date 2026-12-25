"use client";

import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "@/lib/routing";
import { chatRouteBot } from "@/lib/botRoute";
import {
  BOT_RAIL_BOUNDS_EVENT,
  BOTTOM_STACK_SELECTOR,
  SCROLL_CONTROLS_SELECTOR,
  botRailFillHeight,
  botRailLimitBottom,
  notifyBotRailBounds,
  untransformedRect,
} from "./botRailFill";
import { ArrowUpRight, ChevronDown, ChevronUp, Cpu, EyeOff, Eye, ListTodo, Loader2, MessageCircle, MessagesSquare, MessageSquarePlus, MessageSquareText, PanelLeft, Pencil, Pin, Plus, PinOff, Send, Square, X } from "lucide-react";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import { isOpsApprover } from "@/lib/botTags";
import { CatalogBotTagChips } from "./BotTagChips";
import { useBotColors } from "../chat/useBotColors";
import { emojiizeText } from "@/lib/chatUtils";
import { bubbleStyle, getPalette, type BotColorPalette } from "@/lib/botColorUtils";
import { LazyRichMarkdown } from "@/lib/LazyMarkdown";
import { HTML_CARD_OVERLAY_SELECTOR } from "@/lib/htmlCard/overlay";
import {
  BotAvatar,
  BotPickerAvatar,
  OPS_APPROVER_LABEL,
  botAvatarColorAlpha as hexAlpha,
} from "../chat/BotAvatar";
import { useChatStream, useChatStreamActions, type StreamMessage } from "../chat/stream/ChatStreamContext";
import { useStreamingBotIds } from "../chat/stream/useStreamingBotIds";
import { useActiveBotStream } from "../chat/useMessageStreamState";
import { useChatStore, type Message } from "../chat/useChatStore";
import { useFailedTurnBots } from "../chat/turns/failedTurnBots";
import { reportStopOutcome, requestTurnStop, selectBotStopping, useStopRequests } from "../chat/turns/stopTurn";
import { selectAssistantPreviews, selectUserPreviews } from "./botRailPreviews";
import { useBotRailUnread } from "./botRailUnread";
import { useDirectReplies } from "../chat/directMessage/directReplies";
import { directReplyRim } from "../chat/directMessage/directReplyRim";
import { useLongPress } from "./longPress";
import { useRailHover } from "./railHover";
import { botStripFaces, useBotStrip, useBotStripRoom } from "./botStrip";
import { isActionCardKey, isKeyboardClick } from "./railAvatarKeys";
import { makeMessageId } from "../chat/makeMessageId";
import { normalizeHistoryPayload } from "../chat/history/normalize";
import { useAppStore } from "../useAppStore";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import type { BotSlug } from "@/lib/botSlug";
import { openThreadSwitcher } from "../chat/threadSwitcherEvents";
import ThreadSwitcher from "../chat/ThreadSwitcher";
import { useIsWide, useSplitLayout, useSplitView } from "../chat/useSplitView";
import { assignMain } from "../chat/splitPanes";
import { useAvatarChatSide } from "../chat/workspaceChatPane";
import { isAvatarRoute, useAvatarPane } from "../avatar/avatarPane";
import { usePreferences } from "@/lib/preferences";
import { BOT_ORDER_KEY, sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { runAppAction } from "../appActions/appActionStore";
import { nextActiveBot, setBotCycleHandler } from "../appActions/botCycle";
import { BotActivityAvatar } from "../_components/BotActivityAvatar";
import { placeBesideAnchor } from "./anchorPlacement";
import { useObservedHeight } from "@/lib/ui/useObservedHeight";
import { BOT_ACTIONS_REQUEST, botActionsReceiver, type BotActionsRequest } from "./botActionsRequest";
import { BotActionTaskRows } from "./BotActionTaskRows";
import ImagePreviewStrip from "../chat/ImagePreviewStrip";
import { IMAGE_LIGHTBOX_SELECTOR } from "../chat/ImageLightbox";
import { useImageAttachments } from "../chat/useImageAttachments";
import { getChatDraft, useChatUiStore } from "../chat/useChatUiStore";
import { withdrawUnsentSend } from "../chat/stream/privateAttachments";
import { notify } from "../notifications";
import { QuickMessageAttachments, imagesBeforeUpload, uploadQuickImages } from "./quickChatImages";
import { tidyReferenceGap } from "./(dashboard)/playground/artifactReply";
import { ACCOUNT_PREF_KEYS, DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { readDevicePreference, switchFormat, writeDevicePreference } from "@/app/devicePreference";

// Vertical distance from the tooltip's top edge to the CENTER of the Left|Right
// pane-control row (py-2 card pad + p-0.5 wrapper + half the button height).
// When the control is shown we top-anchor the tooltip by this much so the
// buttons sit level with the avatar — a straight sideways mouse move.
const TOOLTIP_PANE_ROW_CENTER = 23;
/** Expanded unless the user explicitly collapsed it. */
const EXPANDED_FORMAT = switchFormat("true", "false", true);
const EMPTY_MESSAGES: Message[] = [];
const POPUP_ASSISTANT_BUBBLE_DARKEN = 0.36;
const BOT_BAR_CONTROL_CLASS =
  "flex h-9 w-full min-w-0 items-center justify-center text-white/70 transition-colors hover:bg-white/[0.055] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/55 disabled:pointer-events-none disabled:opacity-35";
const BOT_STRIP_CLASS =
  "relative flex h-7 min-w-11 items-center justify-center text-white/70 transition-colors hover:bg-white/[0.055] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/55";

interface AnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
  portal?: HTMLElement;
}

function loadExpanded(): boolean {
  return EXPANDED_FORMAT.read(readDevicePreference(DEVICE_PREF_KEYS.botBarExpanded));
}

function saveExpanded(v: boolean) {
  writeDevicePreference(DEVICE_PREF_KEYS.botBarExpanded, EXPANDED_FORMAT.write(v));
}


// ── Component ── Renders inline inside the right nav panel ──

export interface AnchoredBotCard extends BotActionsRequest {
  id: number;
  trigger: HTMLButtonElement;
  focusCard?: boolean;
  portal?: HTMLElement;
  hover?: Pick<ReturnType<typeof useRailHover>, "cardEnter" | "cardLeave">;
}

export default function FloatingBotList({ actionsOnly: headless = false, visible = true, anchored }: {
  actionsOnly?: boolean;
  visible?: boolean;
  anchored?: { card: AnchoredBotCard | null; onDismiss: (id: number) => void };
}) {
  // A controlled host, such as Campus, uses the same card without registering
  // a second set of rail avatars or listening for other surfaces' requests.
  const actionsOnly = headless || !!anchored;
  const { bots } = useBots();
  const colorMap = useBotColors();
  // Last-turn previews only (TASK-1238). These selectors keep their output
  // identity until a preview's key/snippet changes, so streaming store
  // updates that don't touch a preview no longer re-render the rail.
  const assistantPreviews = useChatStore(selectAssistantPreviews);
  const userPreviews = useChatStore(selectUserPreviews);
  // Actions only: the full stream context changes per token (TASK-1339).
  const { cancelStream } = useChatStreamActions();

  // Stop a bot mid-turn straight from the rail. Cancels any local HTTP stream
  // (non-agent bots) AND aborts every SSE-tracked active turn (turns started by
  // any client — other tabs, CLI, agent bridges). Mirrors the chat page's
  // abortTurn path so a rail-stop and an in-chat stop behave identically.
  const handleStopBot = useCallback(async (slug: string) => {
    const turnIds = [...(useChatStore.getState().activeTurnsByBot[slug] ?? [])];
    if (turnIds.length === 0) cancelStream(slug);
    await Promise.all(
      turnIds.map(async (turnId) => {
        const outcome = await requestTurnStop({ turnId, botId: slug, source: "bot_list_stop" });
        reportStopOutcome(outcome, { botId: slug, turnId });
        // Authoritative turn_complete owns cleanup, including failed requests.
      }),
    );
  }, [cancelStream]);
  const router = useRouter();
  const pathname = usePathname();
  // Match the composer even before saved preferences finish loading.
  const routeBotSlug = chatRouteBot(pathname ?? "");
  const selectedBot = useAppStore((s) => routeBotSlug ?? s.selectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const setSelectedBot = useSetSelectedBot();
  const prefs = usePreferences();

  // Split-view: which bot is pinned to the right pane, and whether the viewport
  // is wide enough to show the split at all. Drives the per-bot pane controls
  // in each avatar's hover tooltip (replaces the old in-pane split bar).
  const desktopWide = useIsWide();
  const extraPanes = useSplitView((s) => s.extraPanes);
  const toggleExtraPaneStore = useSplitView((s) => s.toggleExtraPane);
  const setExtraPanes = useSplitView((s) => s.setExtraPanes);
  const clearExtraPanes = useSplitView((s) => s.clearExtraPanes);
  const { orientation, maxPanes, maxStackedPanes, maxColumnPanes } = useSplitLayout();
  // Side-by-side controls show wherever two columns fit (an unfolded Fold
  // too, TASK-2782), not only from desktop width.
  const splitWide = maxColumnPanes >= 2;
  const setOrientation = useSplitView((s) => s.setOrientation);
  // Pin (TASK-498): the pinned bot always owns the LEFT pane, so while a pin is
  // active the manual Left/Right controls are superseded and shown disabled.
  const pinnedBot = useSplitView((s) => s.pinnedBot);
  const togglePinned = useSplitView((s) => s.togglePinned);
  const setPinnedBot = useSplitView((s) => s.setPinnedBot);

  const [expanded, setExpanded] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [quickChat, setQuickChat] = useState<{
    botSlug: string;
    anchor: AnchorRect;
  } | null>(null);
  // Unread dots live in a shared store (TASK-1593) so the notification
  // center's "Mark all" can clear them. Its actions are stable references, so
  // markBotRead never rebuilds on preview changes (every stream chunk); that
  // rebuild used to re-fire the mark-read effect below in a self-sustaining
  // loop → React "Maximum update depth exceeded".
  const unreadBots = useBotRailUnread((s) => s.unread);
  const observePreviews = useBotRailUnread((s) => s.observePreviews);
  const markUnread = useBotRailUnread((s) => s.markUnread);
  const markBotRead = useBotRailUnread((s) => s.markRead);

  // Drag-reorder state — we DON'T mutate order during drag.
  const [dragState, setDragState] = useState<{
    slug: string;
    originIndex: number;
    targetIndex: number;
    offsetY: number;
    centers: number[];
  } | null>(null);
  const dragStateRef = useRef(dragState);
  useEffect(() => { dragStateRef.current = dragState; }, [dragState]);
  const dragStartYRef = useRef(0);
  const itemCentersRef = useRef<number[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const railRootRef = useRef<HTMLDivElement>(null);
  const railPanelRef = useRef<HTMLDivElement>(null);
  const safeBottomProbeRef = useRef<HTMLSpanElement>(null);

  // TASK-2049: let the expanded strip grow down to the chat scroll controls
  // (else the composer, else the bottom safe area), measured from the layout.
  // `railRendered` re-runs this once the rail exists: the saved expanded state
  // is restored before the bot list loads, while the component still renders
  // nothing, so a run keyed on `expanded` alone found no refs and never retried.
  const railRendered = mounted && bots.length > 0;
  // Home's headless action host is intentional; a collapsed/off-screen rail
  // is not an action host and must leave requests to the originating surface.
  const actionsEnabled = railRendered && (actionsOnly || (expanded && visible));
  useLayoutEffect(() => {
    if (!expanded || !railRendered || actionsOnly) return;
    const vv = window.visualViewport;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const root = railRootRef.current;
      const panel = railPanelRef.current;
      const list = listRef.current;
      if (!root || !panel || !list) return;
      const railRect = root.getBoundingClientRect();
      const railTop = railRect.top;
      // offsetHeight ignores the panel's scale transition, so this stays exact mid-animation.
      const trailing = Math.max(0, root.offsetHeight - panel.offsetHeight);
      const safeBottom = safeBottomProbeRef.current?.offsetHeight ?? 0;
      const viewportBottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - safeBottom;
      const rects = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector), untransformedRect);
      const limit = botRailLimitBottom(railTop, rects(SCROLL_CONTROLS_SELECTOR), rects(BOTTOM_STACK_SELECTOR), viewportBottom, railRect);
      const next = `${botRailFillHeight(railTop, trailing, limit)}px`;
      if (list.style.getPropertyValue("--bot-rail-fill") !== next) list.style.setProperty("--bot-rail-fill", next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    // TASK-2889: a rail slid off-screen misses the composer's horizontal
    // overlap, so re-measure once the panel holding it finishes sliding back.
    const onTransitionEnd = (event: TransitionEvent) => {
      const root = railRootRef.current;
      if (root && event.target instanceof Node && event.target.contains(root)) schedule();
    };
    measure();
    const observer = new ResizeObserver(schedule);
    if (railRootRef.current) observer.observe(railRootRef.current);
    window.addEventListener("resize", schedule);
    window.addEventListener(BOT_RAIL_BOUNDS_EVENT, schedule);
    document.addEventListener("transitionend", onTransitionEnd);
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener(BOT_RAIL_BOUNDS_EVENT, schedule);
      document.removeEventListener("transitionend", onTransitionEnd);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
    };
  }, [expanded, railRendered, actionsOnly, visible]);

  // AppMainNav writes the keyboard cap on the strip itself, so a strip that
  // mounts later has to ask for it.
  useLayoutEffect(() => {
    if (railRendered && listRef.current) notifyBotRailBounds();
  }, [railRendered, actionsOnly, visible]);

  // Preferences: hidden bots + bot order
  const hiddenBotsRaw = prefs.get<string[]>(ACCOUNT_PREF_KEYS.hiddenBots, []);
  const hiddenBots = useMemo(() => new Set(Array.isArray(hiddenBotsRaw) ? hiddenBotsRaw : []), [hiddenBotsRaw]);
  const botOrder = useBotOrder();

  // Ordered + filtered bots (shared botbar order)
  const orderedBots = useMemo(() => sortBySavedOrder(bots, botOrder), [bots, botOrder]);

  const headlessRequestListener = actionsOnly && !anchored;
  const visibleBots = useMemo(
    () => (headlessRequestListener || showHidden ? orderedBots : orderedBots.filter((b) => !hiddenBots.has(b.slug))),
    [orderedBots, hiddenBots, showHidden, headlessRequestListener],
  );

  const hiddenCount = useMemo(() => bots.filter((b) => hiddenBots.has(b.slug)).length, [bots, hiddenBots]);

  const toggleHideBot = useCallback((slug: string) => {
    const next = new Set(hiddenBots);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    prefs.set(ACCOUNT_PREF_KEYS.hiddenBots, Array.from(next));
  }, [hiddenBots, prefs]);

  const saveBotOrder = useCallback((slugs: string[]) => {
    prefs.set(BOT_ORDER_KEY, slugs);
  }, [prefs]);

  /** Move a bot up or down in the visible list and persist the new order. */
  const moveBot = useCallback((slug: string, direction: "up" | "down") => {
    const slugs = visibleBots.map((b) => b.slug);
    const idx = slugs.indexOf(slug);
    if (idx < 0) return;
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= slugs.length) return;
    // Swap
    [slugs[idx], slugs[targetIdx]] = [slugs[targetIdx], slugs[idx]];
    // Rebuild full order preserving hidden bot positions
    const allSlugs = orderedBots.map((b) => b.slug);
    const fullOrder = botOrder.length > 0
      ? [...botOrder, ...allSlugs.filter((s) => !botOrder.includes(s))]
      : [...allSlugs];
    const visibleSet = new Set(slugs);
    const hiddenOnly = fullOrder.filter((s) => !visibleSet.has(s));
    const newOrder: string[] = [];
    let vi = 0;
    let hi = 0;
    for (const s of fullOrder) {
      if (visibleSet.has(s)) {
        newOrder.push(slugs[vi++]);
      } else {
        newOrder.push(hiddenOnly[hi++]);
      }
    }
    saveBotOrder(newOrder);
  }, [visibleBots, orderedBots, botOrder, saveBotOrder]);

  // SSR guard + load persisted state. queueMicrotask wraps the state writes in
  // a callback so react-hooks/set-state-in-effect doesn't fire.
  useEffect(() => {
    queueMicrotask(() => {
      setMounted(true);
      setExpanded(loadExpanded());
    });
  }, []);

  // Unified set of bots currently mid-turn (local streams + refresh-hydration
  // + SSE turn lifecycle). Shared with the Chat nav badge so both agree — see
  // useStreamingBotIds for the source breakdown.
  const streamingBotIds = useStreamingBotIds();

  // Streaming bot count — derived from the unioned set so the "spine glow"
  // 2+-bot effect also kicks in for refresh-hydrated activity.
  const streamingCount = streamingBotIds.size;

  // Ordered list of currently-streaming bot records, used for the toggle's mini-avatar stack
  const streamingBots = useMemo(
    () => orderedBots.filter((b) => streamingBotIds.has(b.slug)),
    [orderedBots, streamingBotIds],
  );
  const strip = botStripFaces(streamingBots.length, useBotStripRoom());
  const minimized = railRendered && !actionsOnly && !expanded;
  useLayoutEffect(() => {
    if (!minimized) return;
    useBotStrip.setState({ minimized: true });
    return () => useBotStrip.setState({ minimized: false });
  }, [minimized]);
  const viewedBotSlug = quickChat?.botSlug ?? routeBotSlug;

  useEffect(() => {
    // The hidden actionsOnly instance shares the store but leaves tracking to the rail.
    if (actionsOnly) return;
    // observePreviews advances the seen keys, so mark synchronously: a deferred
    // add cancelled by a dependency change would lose the dot for good.
    markUnread(observePreviews(assistantPreviews, viewedBotSlug));
  }, [actionsOnly, assistantPreviews, viewedBotSlug, observePreviews, markUnread]);

  const failedBots = useFailedTurnBots((s) => s.failed);
  const clearFailed = useFailedTurnBots((s) => s.clearFailed);
  // Looking at a bot acknowledges its failure (the error is visible in chat).
  // Keyed on failedBots too so a failure landing while already viewing clears.
  useEffect(() => {
    if (viewedBotSlug && failedBots[viewedBotSlug]) clearFailed(viewedBotSlug);
  }, [viewedBotSlug, failedBots, clearFailed]);

  useEffect(() => {
    if (!viewedBotSlug) return;
    let alive = true;
    queueMicrotask(() => {
      if (alive) markBotRead(viewedBotSlug);
    });
    return () => {
      alive = false;
    };
  }, [markBotRead, viewedBotSlug]);

  // ── Bot click → navigate to the bot's chat, UNLESS the user is currently on
  // the /voice page, in which case keep them on /voice/<slug>. The voice page
  // is a single persistent call surface; jumping away to /chat in the middle of
  // a call (or while picking a bot for the next one) is jarring. Every other
  // surface (chat, agents, tools, avatar, etc.) routes to /chat so
  // bot switches land somewhere conversational by default.
  // Quick reply lives in the hover tooltip (desktop) / long-press tooltip
  // (touch) so the primary tap is never ambiguous.
  // Navigate to a bot's chat. Surface preservation (stay on /voice, /avatar,
  // else /chat) + the last-bot pref live in the shared `useNavigateToBot` — the
  // one canonical URL writer — so this no longer hand-rolls the path (TASK-498
  // cleanup). `keepSplit` preserves the MANUAL right pane; default clears it so
  // a plain bot-bar click returns to single-pane (consistent gesture). While a
  // pin is active the pinned bot keeps its pane, so a plain click just
  // re-points the URL — the layout derives fullscreen-vs-split from the pin.
  // The tooltip's "Left" control passes keepSplit=true to swap the left pane
  // WITHOUT closing a manual split (TASK-155).
  const navigate = useNavigateToBot();
  const navigateToBot = useCallback(
    (slug: string, keepSplit = false) => {
      markBotRead(slug);
      setSelectedBot(slug);
      setQuickChat(null);
      if (!keepSplit) clearExtraPanes();
      // TASK-3272: beside the avatar the pinned chat is the conversation, so a
      // bot click switches the pin; the avatar follows it via the URL.
      // A pin that stepped aside there (TASK-3927) is left alone.
      if (desktopWide && pinnedBot && pathname?.startsWith("/avatar") && !useAvatarPane.getState().aside) setPinnedBot(slug);
      navigate(slug as BotSlug);
    },
    [markBotRead, navigate, setSelectedBot, clearExtraPanes, desktopWide, pinnedBot, pathname, setPinnedBot],
  );
  const handleBotClick = useCallback((slug: string) => navigateToBot(slug), [navigateToBot]);

  // TASK-2928: the next/previous-active-bot actions step through bots in bar
  // order that are working or have an unread reply. Only the main bar owns it.
  useEffect(() => {
    if (actionsOnly) return;
    return setBotCycleHandler((direction) => {
      const next = nextActiveBot(
        visibleBots.map((bot) => bot.slug),
        (slug) => streamingBotIds.has(slug) || !!unreadBots[slug],
        routeBotSlug,
        direction,
      );
      if (next) navigateToBot(next);
    });
  }, [actionsOnly, visibleBots, streamingBotIds, unreadBots, routeBotSlug, navigateToBot]);

  // Conversations from the bot rail: chat surfaces mount the switcher-modal
  // event listener (Composer). On non-chat pages (/tools, /tasks…) nobody is
  // listening, so the dispatch reports unhandled and we mount the SAME
  // ThreadSwitcher modal (bot picker included) right here instead of punting
  // to the legacy full-page threads view.
  const [conversationsBot, setConversationsBot] = useState<string | null>(null);
  const handleOpenConversations = useCallback((slug: string) => {
    if (!slug) return;
    if (!openThreadSwitcher(slug)) setConversationsBot(slug);
  }, [setConversationsBot]);

  // "Main" pane control: make `slug` the URL-driven main pane while keeping
  // the split open. A bot already in a pane swaps places with the current main
  // bot; otherwise the current main bot moves into the split, so nothing on
  // screen silently disappears. Never the same bot twice. (TASK-155, TASK-969)
  const handleAssignLeft = useCallback(
    (slug: string) => {
      setExtraPanes(assignMain(extraPanes, routeBotSlug ?? null, slug));
      navigateToBot(slug, true);
    },
    [routeBotSlug, extraPanes, setExtraPanes, navigateToBot],
  );

  // Panes on screen, mirroring useChatSplitState: pinned bot, URL bot, extras.
  const onScreen = useMemo(() => {
    const out: string[] = [];
    for (const s of [pinnedBot, routeBotSlug, ...extraPanes]) if (s && !out.includes(s)) out.push(s);
    return out;
  }, [pinnedBot, routeBotSlug, extraPanes]);
  // Below desktop width, "Stack below" is offered wherever two rows fit. Where
  // columns fit too (an unfolded Fold), the card offers both orientations.
  const canStack = !desktopWide && !!routeBotSlug && maxStackedPanes >= 2;
  const bothOrientations = splitWide && canStack;
  const paneRoomLeft = onScreen.length < (bothOrientations ? maxColumnPanes : canStack ? maxStackedPanes : maxPanes);
  const stackRoomLeft = onScreen.length < maxStackedPanes;
  // TASK-3654: on /avatar, extra panes live on the chat side beside the avatar
  // (WorkspaceSplitLayout), so the card reads that side's panes and room.
  const avatarSide = useAvatarChatSide(pathname ?? "");
  const onAvatar = isAvatarRoute(pathname ?? "");

  // Choosing an orientation for a bot that already has a pane in the other
  // one switches the layout instead of closing the pane.
  const showPaneAs = useCallback(
    (slug: string, next: "columns" | "rows") => {
      setOrientation(next);
      if (orientation === next || !extraPanes.includes(slug)) toggleExtraPaneStore(slug);
    },
    [orientation, extraPanes, setOrientation, toggleExtraPaneStore],
  );

  // "Add pane" / "Remove pane" control (TASK-969): toggles `slug` as an extra
  // pane beside whatever is open. The pinned and URL bots already have panes.
  const handleAssignRight = useCallback(
    (slug: string) => {
      if (bothOrientations) showPaneAs(slug, "columns");
      else toggleExtraPaneStore(slug);
    },
    [bothOrientations, showPaneAs, toggleExtraPaneStore],
  );
  const handleStackBelow = useCallback((slug: string) => showPaneAs(slug, "rows"), [showPaneAs]);

  // ── Quick reply → spawn the inline chat popover anchored to the avatar.
  const handleOpenQuickChat = useCallback(
    (slug: string, anchor: AnchorRect) => {
      markBotRead(slug);
      setSelectedBot(slug);
      setQuickChat((prev) =>
        prev?.botSlug === slug ? null : { botSlug: slug, anchor },
      );
    },
    [markBotRead, setSelectedBot],
  );

  const quickChatBot = useMemo(
    () => quickChat ? bots.find((bot) => bot.slug === quickChat.botSlug) ?? null : null,
    [bots, quickChat],
  );

  // An action request from outside the rail (Home tile, task-card bot badge)
  // can name a bot this rail doesn't render: one the user hid, or any bot
  // while prefs load. Mount a detached item for it so the same action card
  // opens. An actionsOnly list renders every bot, so it never summons.
  const [summoned, setSummoned] = useState<{ request: BotActionsRequest; nonce: number } | null>(null);
  const renderedSlugs = useMemo(
    () => new Set(prefs.loading ? [] : visibleBots.map((bot) => bot.slug)),
    [prefs.loading, visibleBots],
  );
  const knownSlugs = useMemo(() => new Set(bots.map((bot) => bot.slug)), [bots]);
  useEffect(() => {
    if (!actionsEnabled || actionsOnly) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<BotActionsRequest>).detail;
      if (!detail || botActionsReceiver(detail.slug, renderedSlugs, knownSlugs) !== "summon") return;
      event.preventDefault(); // tells requestBotActions the card opened
      // A new nonce remounts the detached item, so a repeat request moves
      // its one card to the new anchor.
      setSummoned((prev) => ({ request: detail, nonce: (prev?.nonce ?? 0) + 1 }));
    };
    window.addEventListener(BOT_ACTIONS_REQUEST, onRequest);
    return () => window.removeEventListener(BOT_ACTIONS_REQUEST, onRequest);
  }, [actionsEnabled, actionsOnly, renderedSlugs, knownSlugs]);
  // Once the rail renders the summoned bot (the user un-hid it, or prefs
  // loaded), its rail item answers requests, so the detached copy goes.
  // Adjusting state while rendering is React's pattern for state derived from
  // props; it re-renders before commit, so both items never show at once.
  if (summoned && (!actionsEnabled || botActionsReceiver(summoned.request.slug, renderedSlugs, knownSlugs) !== "summon")) {
    setSummoned(null);
  }
  if (!actionsEnabled && quickChat) setQuickChat(null);
  const summonedBot = summoned ? bots.find((bot) => bot.slug === summoned.request.slug) ?? null : null;

  if (!mounted || bots.length === 0) return null;

  const prefsReady = !prefs.loading;

  // Props shared by rail items and the detached summoned item. Rail-only
  // concerns (order, drag) are passed at each call site.
  const anchoredCard = anchored?.card;
  const detachedBot = anchoredCard ? bots.find((bot) => bot.slug === anchoredCard.slug) : summonedBot;
  const detachedAnchor = anchoredCard?.anchor ?? summoned?.request.anchor;
  const anchoredIndex = anchoredCard && detachedBot ? visibleBots.indexOf(detachedBot) : -1;
  const itemProps = (bot: BotRecord) => ({
    bot,
    actionsEnabled,
    palette: getPalette(colorMap, bot.color),
    isStreaming: streamingBotIds.has(bot.slug),
    isHidden: hiddenBots.has(bot.slug),
    isSelected: selectedBot === bot.slug,
    hasUnread: !!unreadBots[bot.slug],
    hasFailed: !!failedBots[bot.slug],
    promptSnippet: userPreviews[bot.slug]?.snippet,
    replySnippet: assistantPreviews[bot.slug]?.snippet,
    splitWide,
    canStack,
    isRightPane: onAvatar
      ? bot.slug !== avatarSide.lead && avatarSide.panes.includes(bot.slug)
      : extraPanes.includes(bot.slug) && (bothOrientations ? orientation === "columns" : splitWide || orientation === "rows"),
    isStackedPane: extraPanes.includes(bot.slug) && orientation === "rows",
    isMainPane: bot.slug === routeBotSlug || bot.slug === pinnedBot || (onAvatar && bot.slug === avatarSide.lead),
    paneRoomLeft: onAvatar ? avatarSide.panes.length < avatarSide.maxPanes : paneRoomLeft || (canStack && extraPanes.includes(bot.slug)),
    stackRoomLeft: stackRoomLeft || extraPanes.includes(bot.slug),
    onStackBelow: () => handleStackBelow(bot.slug),
    isPinned: pinnedBot === bot.slug,
    onTogglePin: () => togglePinned(bot.slug),
    onAssignLeft: () => handleAssignLeft(bot.slug),
    onAssignRight: () => handleAssignRight(bot.slug),
    onClick: () => handleBotClick(bot.slug),
    onOpenQuickChat: (anchor: AnchorRect) => handleOpenQuickChat(bot.slug, anchor),
    onOpenBotEditor: () => router.push(`/bots?bot=${encodeURIComponent(bot.slug)}`),
    onOpenConversations: () => handleOpenConversations(bot.slug),
    onOpenTasks: () => router.push(`/tasks/projects?bot=${encodeURIComponent(bot.slug)}`),
    onStop: () => handleStopBot(bot.slug),
    onToggleHide: () => toggleHideBot(bot.slug),
  });

  return (
    <div ref={railRootRef} className={actionsOnly ? "hidden" : `flex ${expanded ? "w-11" : "min-w-11"} flex-col items-end`}>
      {/* Reads env(safe-area-inset-bottom) as a pixel height for the fill measure. */}
      <span
        ref={safeBottomProbeRef}
        aria-hidden
        className="pointer-events-none invisible absolute left-0 top-0 w-0"
        style={{ height: "env(safe-area-inset-bottom, 0px)" }}
      />
      {/* Bot list panel */}
      <div
        ref={railPanelRef}
        className={`w-full origin-bottom transition-all duration-200 motion-reduce:transition-none ${
          expanded
            ? "opacity-100 scale-y-100 max-h-[100dvh]"
            : "opacity-0 scale-y-0 max-h-0 overflow-hidden"
        }`}
      >
        {/* `.bot-rail-scroll` caps the strip height at `--bot-rail-fill`, measured
            above (TASK-2049) down to the chat scroll controls / composer. `dvh`
            does NOT shrink when the iOS soft keyboard pops up, so AppMainNav also
            sets `--app-bot-rail-max` from the visual viewport; the CSS takes the
            MIN, keeping the strip off the composer's send button on mobile. */}
        {/* Extend only the transparent scroll viewport to the left. The glass
            stays 44px wide; asymmetric padding preserves screen-edge clearance.
            overflow-x:visible cannot escape an overflow-y:auto scrollport. */}
        <div ref={listRef} className="bot-rail-scroll relative -ml-2 w-[calc(100%+8px)] py-2 pl-2.5 pr-1.5 flex flex-col gap-1 sm:gap-1.5 items-center overflow-y-auto scrollbar-none">
          {/* Streaming "spine" — soft cyan glow up the left edge when 2+ bots are working in parallel */}
          {streamingCount >= 2 && (
            <span
              aria-hidden
              className="pointer-events-none absolute top-3 bottom-3 left-2 w-[2px] rounded-full animate-spine-glow"
              style={{
                background: "linear-gradient(to bottom, transparent, rgba(103, 232, 249, 0.55), transparent)",
                boxShadow: "0 0 8px rgba(103, 232, 249, 0.45)",
              }}
            />
          )}
          {!prefsReady ? (
            <div className="flex items-center justify-center w-10 h-10">
              <div className="w-4 h-4 border-2 border-white/20 border-t-white/60 rounded-full animate-spin" />
            </div>
          ) : (<>
          {!anchored && visibleBots.map((bot, index) => {
            const isDragged = dragState?.slug === bot.slug;

            let transformY = 0;
            if (dragState) {
              if (isDragged) {
                transformY = dragState.offsetY;
              } else {
                const { originIndex, targetIndex } = dragState;
                if (originIndex < targetIndex) {
                  if (index > originIndex && index <= targetIndex) {
                    transformY = dragState.centers[index - 1] - dragState.centers[index];
                  }
                } else if (originIndex > targetIndex) {
                  if (index >= targetIndex && index < originIndex) {
                    transformY = dragState.centers[index + 1] - dragState.centers[index];
                  }
                }
              }
            }
            return (
              <FloatingBotItem
                key={bot.slug}
                {...itemProps(bot)}
                isDragging={!!isDragged}
                transformY={transformY}
                onMoveUp={index > 0 ? () => moveBot(bot.slug, "up") : null}
                onMoveDown={index < visibleBots.length - 1 ? () => moveBot(bot.slug, "down") : null}
                onDragStart={(startY) => {
                  const centers: number[] = [];
                  if (listRef.current) {
                    const items = listRef.current.querySelectorAll<HTMLElement>("[data-bot-slug]");
                    items.forEach((el) => {
                      const rect = el.getBoundingClientRect();
                      centers.push(rect.top + rect.height / 2);
                    });
                  }
                  itemCentersRef.current = centers;
                  dragStartYRef.current = startY;
                  setDragState({
                    slug: bot.slug,
                    originIndex: index,
                    targetIndex: index,
                    offsetY: 0,
                    centers,
                  });
                }}
                onDragMove={(clientY) => {
                  setDragState((prev) => {
                    if (!prev) return null;
                    const dy = clientY - dragStartYRef.current;
                    const draggedCenter = itemCentersRef.current[prev.originIndex] + dy;
                    let target = prev.originIndex;
                    const centers = itemCentersRef.current;
                    for (let i = 0; i < centers.length; i++) {
                      if (i === prev.originIndex) continue;
                      if (prev.originIndex < i) {
                        if (draggedCenter > centers[i]) target = i;
                      } else {
                        if (draggedCenter < centers[i] && i < target) target = i;
                      }
                    }
                    if (dy < 0) {
                      for (let i = 0; i < prev.originIndex; i++) {
                        if (draggedCenter < centers[i]) {
                          target = i;
                          break;
                        }
                      }
                    }
                    return { ...prev, offsetY: dy, targetIndex: target };
                  });
                }}
                onDragEnd={() => {
                  const ds = dragStateRef.current;
                  if (ds && ds.originIndex !== ds.targetIndex) {
                    const slugs = visibleBots.map((b) => b.slug);
                    const [moved] = slugs.splice(ds.originIndex, 1);
                    slugs.splice(ds.targetIndex, 0, moved);
                    const allSlugs = orderedBots.map((b) => b.slug);
                    const fullOrder = botOrder.length > 0
                      ? [...botOrder, ...allSlugs.filter((s) => !botOrder.includes(s))]
                      : [...allSlugs];
                    const visibleSet = new Set(slugs);
                    const hiddenOnly = fullOrder.filter((s) => !visibleSet.has(s));
                    const newOrder: string[] = [];
                    let vi = 0;
                    let hi = 0;
                    for (const s of fullOrder) {
                      if (visibleSet.has(s)) {
                        newOrder.push(slugs[vi++]);
                      } else {
                        newOrder.push(hiddenOnly[hi++]);
                      }
                    }
                    saveBotOrder(newOrder);
                  }
                  setDragState(null);
                }}
              />
            );
          })}
          {/* Hidden bots toggle */}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setShowHidden((v) => !v); }}
              className="flex items-center justify-center w-8 h-5 mx-auto rounded-full transition-colors hover:bg-white/10"
              title={showHidden ? `Hide ${hiddenCount} bot${hiddenCount !== 1 ? "s" : ""}` : `Show ${hiddenCount} hidden bot${hiddenCount !== 1 ? "s" : ""}`}
            >
              {showHidden ? (
                <Eye className="w-2.5 h-2.5 text-cyan-400/60" />
              ) : (
                <div className="flex items-center gap-0.5">
                  <EyeOff className="w-2.5 h-2.5 text-white/25" />
                  <span className="text-caption text-white/30 font-semibold">{hiddenCount}</span>
                </div>
              )}
            </button>
          )}
          </>)}
        </div>
      </div>

      {/* Detached item for a summoned bot: outside listRef so drag-reorder
          measurements never see it; its action card is portalled. */}
      {detachedAnchor && detachedBot && (
        <div className="hidden">
          <FloatingBotItem
            key={`${detachedBot.slug}:${anchoredCard?.id ?? summoned?.nonce}`}
            {...itemProps(detachedBot)}
            isDragging={false}
            transformY={0}
            onMoveUp={anchoredIndex > 0 ? () => moveBot(detachedBot.slug, "up") : null}
            onMoveDown={anchoredIndex >= 0 && anchoredIndex < visibleBots.length - 1 ? () => moveBot(detachedBot.slug, "down") : null}
            onDragStart={() => {}}
            onDragMove={() => {}}
            onDragEnd={() => {}}
            summonAnchor={detachedAnchor}
            anchoredCard={anchoredCard ?? undefined}
            onSummonDismissed={() => {
              if (anchoredCard) anchored?.onDismiss(anchoredCard.id);
              else setSummoned((prev) => (prev?.nonce === summoned?.nonce ? null : prev));
            }}
          />
        </div>
      )}

      {/* Minimized: one low strip, all of it the open button. The arrow stays
          put at the end; faces join and leave to its left (TASK-3882). */}
      {!expanded ? (
        <button
          type="button"
          onClick={() => { setExpanded(true); saveExpanded(true); }}
          // A full-height tap area on phones: rows beside the strip leave its
          // width free, and pages and chat start below it.
          className={`${BOT_STRIP_CLASS} ${streamingBots.length > 0 ? "gap-2 pl-2.5 pr-3.5" : ""} max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:top-0 max-sm:after:h-11`}
          aria-label={streamingBots.length > 0 ? `Expand bot list, ${streamingBots.length} running` : "Expand bot list"}
          title={streamingBots.length > 0 ? `Running: ${streamingBots.map((bot) => bot.name || bot.slug).join(", ")}` : "Expand bot list"}
        >
          {streamingBots.length > 0 && (
            <span className="flex items-center gap-1">
              {streamingBots.slice(0, strip.faces).map((bot) => {
                const palette = getPalette(colorMap, bot.color);
                return (
                  <span
                    key={bot.slug}
                    className="relative inline-flex rounded-full ring-1 ring-slate-900/80 animate-aura-breathe"
                    style={{ boxShadow: `0 0 6px 0px ${hexAlpha(palette.hex, 0.85)}` }}
                  >
                    <BotAvatar
                      avatar={bot.avatar}
                      palette={palette}
                      size="sm"
                      bg="rgba(2, 6, 23, 0.55)"
                      bubbleShadow="inset 0 0 0 1px rgba(255,255,255,0.05)"
                    />
                  </span>
                );
              })}
              {strip.more > 0 && (
                <span className="text-caption font-semibold leading-none text-cyan-300">+{strip.more}</span>
              )}
            </span>
          )}
          <ChevronDown className="h-4 w-4 shrink-0 text-sky-200/80" strokeWidth={1.8} />
        </button>
      ) : (
      <div className="w-full overflow-hidden border-t border-cyan-200/20">
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); runAppAction("feedback"); }}
          className={BOT_BAR_CONTROL_CLASS}
          aria-label="Feedback"
          title="Feedback"
        >
          <MessageSquareText className="h-4 w-4 text-sky-200/80" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          disabled={!selectedBot}
          onClick={() => handleOpenConversations(selectedBot)}
          className={`${BOT_BAR_CONTROL_CLASS} border-t border-cyan-200/15`}
          aria-label={`Open ${selectedBot || "bot"} conversations`}
          title="Conversations"
        >
          <MessagesSquare className="h-4 w-4 text-sky-200/80" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          onClick={() => { setExpanded(false); saveExpanded(false); }}
          className={`${BOT_BAR_CONTROL_CLASS} border-t border-cyan-200/15`}
          aria-label="Collapse bot list"
          title="Collapse bot list"
        >
          <ChevronUp className="h-4 w-4 text-sky-200/80" strokeWidth={1.8} />
        </button>
      </div>
      )}
      {quickChat &&
        quickChatBot &&
        typeof document !== "undefined" &&
        createPortal(
          <QuickBotChat
            key={quickChat.botSlug}
            bot={quickChatBot}
            palette={getPalette(colorMap, quickChatBot.color)}
            anchor={quickChat.anchor}
            selectedUser={selectedUser}
            onClose={() => setQuickChat(null)}
            onOpenFullChat={() => {
              markBotRead(quickChatBot.slug);
              setQuickChat(null);
              router.push(`/chat/${encodeURIComponent(quickChatBot.slug)}`);
            }}
            onOpenBotEditor={() => {
              markBotRead(quickChatBot.slug);
              setQuickChat(null);
              router.push(`/bots?bot=${encodeURIComponent(quickChatBot.slug)}`);
            }}
          />,
          quickChat.anchor.portal ?? document.body,
        )}
      {/* Fallback host for the conversation switcher on non-chat pages.
        * selectedBot="" (never equal to viewBot) keeps the primary action as
        * "Open bot" → navigate to that chat, since there is no live composer
        * here to start a new thread through the /new send path. */}
      {conversationsBot && (
        <ThreadSwitcher
          open
          onClose={() => setConversationsBot(null)}
          selectedBot=""
          initialBot={conversationsBot}
          selectedUser={selectedUser}
          onNewThread={() => router.push(`/chat/${encodeURIComponent(conversationsBot)}`)}
        />
      )}
    </div>
  );
}

// ── Individual bot avatar with hover tooltip ──

interface FloatingBotItemProps {
  bot: BotRecord;
  /** False while the rail is collapsed or its controls are off-screen. */
  actionsEnabled: boolean;
  palette: BotColorPalette;
  isStreaming: boolean;
  isHidden: boolean;
  isSelected: boolean;
  isDragging: boolean;
  hasUnread: boolean;
  /** Bot's last turn errored/timed out — blinking red light until viewed. */
  hasFailed: boolean;
  /** Last turn context, shown in the hover tooltip. */
  promptSnippet?: string | null;
  replySnippet?: string | null;
  transformY: number;
  /** Viewport is wide enough for side-by-side pane controls. */
  splitWide: boolean;
  /** A narrow chat window has enough height to explicitly enable rows. */
  canStack: boolean;
  /** This bot has an extra split pane (TASK-969), as the side control shows it. */
  isRightPane: boolean;
  /** This bot has an extra pane stacked as a row. */
  isStackedPane: boolean;
  /** Another stacked row fits on screen. */
  stackRoomLeft: boolean;
  /** Stack this bot below the current chat, or remove its stacked pane. */
  onStackBelow: () => void;
  /** This bot is the pinned bot (owns the left pane). */
  isPinned: boolean;
  /** Pin this bot, or unpin it if it's already pinned. */
  onTogglePin: () => void;
  /** Assign this bot to the left/primary pane (navigate to its chat). */
  onAssignLeft: () => void;
  /** Add this bot as a split pane, or remove its pane. */
  onAssignRight: () => void;
  /** This bot is the main (URL) or pinned pane, so it already has a pane. */
  isMainPane: boolean;
  /** Another pane fits on screen. */
  paneRoomLeft: boolean;
  onClick: () => void;
  onOpenQuickChat: (anchor: AnchorRect) => void;
  onOpenBotEditor: () => void;
  onOpenConversations: () => void;
  onOpenTasks: () => void;
  onStop: () => void;
  onToggleHide: () => void;
  onMoveUp: (() => void) | null;
  onMoveDown: (() => void) | null;
  onDragStart: (startY: number) => void;
  onDragMove: (clientY: number) => void;
  onDragEnd: () => void;
  /** Detached item (bot not in the rail): open the action card here on mount. */
  summonAnchor?: BotActionsRequest["anchor"];
  anchoredCard?: AnchoredBotCard;
  /** Detached item: the action card it was mounted for has closed. */
  onSummonDismissed?: () => void;
}

function FloatingBotItem({
  bot,
  actionsEnabled,
  palette,
  isStreaming,
  isHidden,
  isSelected,
  isDragging,
  hasUnread,
  hasFailed,
  promptSnippet,
  replySnippet,
  transformY,
  splitWide,
  canStack,
  isRightPane,
  isStackedPane,
  stackRoomLeft,
  onStackBelow,
  isMainPane,
  paneRoomLeft,
  isPinned,
  onTogglePin,
  onAssignLeft,
  onAssignRight,
  onClick,
  onOpenQuickChat,
  onOpenBotEditor,
  onOpenConversations,
  onOpenTasks,
  onStop,
  onMoveUp,
  onMoveDown,
  onToggleHide,
  onDragStart,
  onDragMove,
  onDragEnd,
  summonAnchor,
  anchoredCard,
  onSummonDismissed,
}: FloatingBotItemProps) {
  const stopping = useStopRequests(selectBotStopping(bot.slug));
  // TASK-3548: the newest /msg reply callout grows out of its sender's avatar.
  const replyCallout = useDirectReplies((s) => s.shown[0]?.botSlug === bot.slug);
  // A detached (summoned) item mounts with its action card already open.
  const [showTooltip, setShowTooltip] = useState(!!summonAnchor);
  // Don't resurrect a previously open card when the rail becomes visible.
  if (!actionsEnabled && showTooltip) setShowTooltip(false);
  // Right-clicks from Home use the exact same card and actions, anchored to its tile.
  const [externalAnchor, setExternalAnchor] = useState<BotActionsRequest["anchor"] | null>(summonAnchor ?? null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(
    summonAnchor ? { x: summonAnchor.left, y: summonAnchor.bottom + 8 } : null,
  );
  const btnRef = useRef<HTMLButtonElement>(null);
  // Positioning anchors to the item's OUTER wrapper, not `btnRef`: the avatar
  // button carries `hover:scale-[1.15]`, so its getBoundingClientRect() shifts
  // with hover state. Anchoring the portalled tooltip to the scaled button made
  // every re-measure (see updatePosition callers) jump the menu horizontally as
  // the avatar scaled/un-scaled. The wrapper is never scaled, so its rect is
  // stable and re-measures are idempotent.
  const itemRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const openChatRef = useRef<HTMLButtonElement>(null);
  const focusRailCard = useRef(false);
  const cardVisible = actionsEnabled && showTooltip && !!tooltipPos && !isDragging;
  useLayoutEffect(() => {
    if (cardVisible && (anchoredCard?.focusCard || focusRailCard.current)) {
      openChatRef.current?.focus({ preventScroll: true });
      focusRailCard.current = false;
    }
  }, [anchoredCard, cardVisible]);
  const isDragActiveRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const pointerStartYRef = useRef(0);

  const isTouchDevice = useRef(false);
  const statusLabel = isStreaming ? "working" : hasFailed ? "last turn failed" : hasUnread ? "new reply" : "idle";
  const opsApprover = isOpsApprover(bot);
  const accessibleLabel = `${bot.name} — ${statusLabel}${opsApprover ? `, ${OPS_APPROVER_LABEL.toLowerCase()}` : ""}${isSelected ? ", selected" : ""}`;

  useEffect(() => {
    isTouchDevice.current = window.matchMedia("(pointer: coarse)").matches;
  }, []);

  const updatePosition = useCallback(() => {
    setExternalAnchor(null);
    const el = itemRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // Rough initial placement centered on the avatar; the real vertical clamp
    // happens in useLayoutEffect below once the tooltip's true height is known.
    // (A hardcoded estimate here can't account for the variable-height content —
    // conversation preview + up to three action buttons — so a tall tooltip
    // would otherwise spill off the top of the viewport.)
    // `itemRef` (the unscaled wrapper) is used deliberately — see its declaration
    // — so this is scale-invariant and safe to call repeatedly.
    const x = rect.left;
    const y = rect.top + rect.height / 2;
    setTooltipPos({ x, y });
  }, []);

  // What the open card is anchored to: this rail avatar, the anchored card's
  // trigger, or (a summoned Home card) just the tile's centre.
  const cardAnchor = useCallback((): Node | { x: number; y: number } | null => {
    if (!externalAnchor) return itemRef.current;
    if (anchoredCard?.trigger) return anchoredCard.trigger;
    return { x: externalAnchor.left + externalAnchor.width / 2, y: externalAnchor.top + externalAnchor.height / 2 };
  }, [externalAnchor, anchoredCard]);

  const openAtRail = useCallback(() => {
    if (!actionsEnabled) return;
    updatePosition();
    setShowTooltip(true);
  }, [actionsEnabled, updatePosition]);
  const closeCard = useCallback(() => setShowTooltip(false), []);
  const hoverHost = useMemo(() => ({ openAtRail, close: closeCard }), [openAtRail, closeCard]);
  const hover = useRailHover(hoverHost);
  useLayoutEffect(() => {
    if (!actionsEnabled) hover.cancel();
  }, [actionsEnabled, hover]);
  useEffect(() => {
    hover.setTouch(window.matchMedia("(pointer: coarse)").matches);
  }, [hover]);
  // Rail hover leaves an externally anchored card alone (TASK-1591).
  useLayoutEffect(() => {
    hover.setAnchoredOpen(showTooltip && !!externalAnchor);
  }, [hover, showTooltip, externalAnchor]);

  const openAtAnchor = useCallback((anchor: BotActionsRequest["anchor"]) => {
    hover.cancel();
    hover.setAnchoredOpen(true);
    setExternalAnchor(anchor);
    setTooltipPos({ x: anchor.left, y: anchor.bottom + 8 });
    setShowTooltip(true);
  }, [hover]);

  useEffect(() => {
    if (!actionsEnabled || anchoredCard) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<BotActionsRequest>).detail;
      if (detail?.slug !== bot.slug) {
        setShowTooltip(false);
        return;
      }
      // A detached item never answers: the list owns requests for a bot it
      // doesn't render and remounts this item for each one.
      if (summonAnchor) return;
      event.preventDefault(); // tells requestBotActions the card opened
      openAtAnchor(detail.anchor);
    };
    window.addEventListener(BOT_ACTIONS_REQUEST, onRequest);
    return () => window.removeEventListener(BOT_ACTIONS_REQUEST, onRequest);
  }, [actionsEnabled, anchoredCard, bot.slug, openAtAnchor, summonAnchor]);

  // A detached item exists only for the request that mounted it: once that
  // card closes, report back so the list unmounts it.
  useEffect(() => {
    if (!showTooltip) onSummonDismissed?.();
  }, [showTooltip, onSummonDismissed]);


  // Touch: a hold opens the card (hide / quick reply); a swipe scrolls the rail.
  const openFromHold = useCallback(() => {
    if (!actionsEnabled) return;
    updatePosition();
    setShowTooltip(true);
  }, [actionsEnabled, updatePosition]);
  const longPress = useLongPress(openFromHold);

  // Re-clamp with the measured height, including changes from the async
  // task rows. Keep the same anchors and side preference as the action card.
  useLayoutEffect(() => {
    if (!cardVisible) return;
    const card = tooltipRef.current;
    const anchor = itemRef.current;
    if (!card || (!anchor && !externalAnchor)) return;
    const margin = 8;
    const place = () => {
      const h = card.offsetHeight;
      let x: number, y: number;
      if (externalAnchor) {
        ({ left: x, top: y } = placeBesideAnchor(
          externalAnchor,
          { width: card.offsetWidth, height: h },
          { width: window.innerWidth, height: window.innerHeight },
          { gap: 10, margin, prefer: "right" },
        ));
      } else {
        const rect = anchor!.getBoundingClientRect();
        const center = rect.top + rect.height / 2;
        const offset = splitWide ? TOOLTIP_PANE_ROW_CENTER : h / 2;
        const lo = margin + offset;
        const hi = window.innerHeight - margin - h + offset;
        x = rect.left;
        y = Math.max(lo, Math.min(center, hi));
      }
      setTooltipPos((prev) => prev && (Math.abs(x - prev.x) > 0.5 || Math.abs(y - prev.y) > 0.5) ? { x, y } : prev);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    return () => observer.disconnect();
  }, [cardVisible, tooltipPos, splitWide, externalAnchor]);

  // TASK-2843: desktop opens the card on right-click only; hovering flashed it
  // on every click. A second right-click on the same avatar closes it. Touch
  // keeps its long-press, and the native menu stays suppressed on avatars.
  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    if (isTouchDevice.current) return;
    hover.cancel();
    if (showTooltip && !externalAnchor) setShowTooltip(false);
    else openAtRail();
  }, [hover, showTooltip, externalAnchor, openAtRail]);

  // After a move-up/down reorder the avatar shifts position but the portalled
  // tooltip stays at its old fixed coordinates, so re-anchor it once layout has
  // settled. Triggered explicitly from the ▲/▼ handlers below — NOT from an
  // effect watching `onMoveUp`/`onMoveDown`. Those props are fresh arrow
  // functions on every parent render, so an effect keyed on them re-ran
  // updatePosition on unrelated rail re-renders (streaming, previews) while the
  // tooltip was open — which was the source of the horizontal drift.
  const reanchorAfterLayout = useCallback(() => {
    if (externalAnchor) return;
    // Double-rAF: let React commit + the browser settle layout before measuring.
    requestAnimationFrame(() => requestAnimationFrame(() => updatePosition()));
  }, [externalAnchor, updatePosition]);

  // Touch devices: dismiss the tooltip on a tap anywhere outside it.
  // (Mouse devices use the outside-click/Escape/scroll effect below.)
  useEffect(() => {
    if (!showTooltip || !isTouchDevice.current) return;
    const handler = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (tooltipRef.current?.contains(target)) return;
      if (btnRef.current?.contains(target)) return;
      setShowTooltip(false);
    };
    // Defer so the long-press release (pointerup → click sequence on the
    // same target) doesn't immediately dismiss the tooltip we just opened.
    const t = setTimeout(() => {
      document.addEventListener("pointerdown", handler, true);
    }, 100);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", handler, true);
    };
  }, [showTooltip]);

  useEffect(() => {
    // A right-clicked rail card (desktop) closes like an anchored one.
    if (!showTooltip || (!externalAnchor && isTouchDevice.current)) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (tooltipRef.current?.contains(target)) return;
      // Its own avatar: the contextmenu that follows toggles it instead.
      if (!externalAnchor && btnRef.current?.contains(target)) return;
      setShowTooltip(false);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || (anchoredCard && event.defaultPrevented)) return;
      if (anchoredCard) event.preventDefault(); // keep the parent fullscreen map open
      if (anchoredCard && tooltipRef.current?.contains(document.activeElement)) {
        anchoredCard.trigger.focus({ preventScroll: true });
      }
      setShowTooltip(false);
    };
    // TASK-3008: only a scroll that moves the card's anchor closes it. Live
    // updates auto-scroll the chat transcript beside the rail; closing on
    // every scroll shut the card whenever a tool line arrived.
    const dismissScroll = (event: Event) => {
      if (shouldDismissOnScroll(event.target, tooltipRef.current, cardAnchor())) setShowTooltip(false);
    };
    const dismissResize = () => setShowTooltip(false);
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("keydown", dismissEscape);
    window.addEventListener("scroll", dismissScroll, true);
    if (anchoredCard) window.addEventListener("resize", dismissResize);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("keydown", dismissEscape);
      window.removeEventListener("scroll", dismissScroll, true);
      window.removeEventListener("resize", dismissResize);
    };
  }, [showTooltip, externalAnchor, anchoredCard, cardAnchor]);

  return (
    <div
      ref={itemRef}
      className={`relative ${isDragging ? "z-30" : ""}`}
      data-bot-slug={bot.slug}
      style={{
        transform: transformY ? `translateY(${transformY}px)` : undefined,
        transition: isDragging ? "none" : "transform 200ms cubic-bezier(0.2, 0, 0, 1)",
        willChange: isDragging ? "transform" : undefined,
      }}
    >
      <button
        ref={btnRef}
        type="button"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          pointerIdRef.current = e.pointerId;
          pointerStartYRef.current = e.clientY;
          // Capture for MOUSE only. On touch, capturing (with touch-none) stole
          // the vertical-swipe gesture for drag-reorder, so the rail couldn't be
          // scrolled — the bottom bots were unreachable when the list overflowed
          // (TASK: bot bar mobile scroll). The button now uses touch-action:
          // pan-y so a touch swipe scrolls the rail natively; if the browser
          // starts that pan it fires pointercancel and our cleanup runs. Mouse
          // drag-reorder is unchanged.
          if (!isTouchDevice.current) {
            btnRef.current?.setPointerCapture(e.pointerId);
          }
          isDragActiveRef.current = false;
          // Touch devices: long-press opens the tooltip with the hide-bot button.
          // Cancelled by movement, release or pointercancel before it fires.
          if (isTouchDevice.current) longPress.down(e);
          else longPress.cancel();
        }}
        onPointerMove={(e) => {
          if (pointerIdRef.current !== e.pointerId) return;
          // Touch: never convert a swipe into a reorder drag — let it scroll the
          // rail (touch-action: pan-y). Drag-reorder is mouse-only. A stationary
          // long-press still opens the tooltip (hide / quick-reply); the gesture
          // drops a pending hold once the finger moves, so a scroll swipe doesn't
          // pop the tooltip mid-scroll.
          if (isTouchDevice.current) {
            longPress.move(e);
            return;
          }
          const dy = Math.abs(e.clientY - pointerStartYRef.current);
          if (!isDragActiveRef.current && dy < 5) return; // threshold before starting drag
          if (!isDragActiveRef.current) {
            isDragActiveRef.current = true;
            onDragStart(pointerStartYRef.current);
          }
          onDragMove(e.clientY);
        }}
        onPointerUp={(e) => {
          if (pointerIdRef.current !== e.pointerId) return;
          if (btnRef.current?.hasPointerCapture(e.pointerId)) {
            btnRef.current.releasePointerCapture(e.pointerId);
          }
          pointerIdRef.current = null;
          const held = longPress.up(e);
          // Skip click if it was a drag OR a long-press (tooltip is now showing).
          if (!isDragActiveRef.current && !held) {
            onClick();
            // A tap/click leaves focus on this button; with a physical keyboard
            // the next Enter would re-click it instead of reaching the composer.
            // Keyboard activation (onClick below) keeps focus as before.
            btnRef.current?.blur();
          }
          onDragEnd();
          isDragActiveRef.current = false;
        }}
        onPointerCancel={() => {
          pointerIdRef.current = null;
          longPress.cancel();
          onDragEnd();
          isDragActiveRef.current = false;
        }}
        // Keyboard: Enter/Space navigate like a tap; pointer clicks (detail > 0)
        // already navigated in onPointerUp.
        // A pointer click fires last, after the compat mousedown that a touch tap
        // emits after pointerup and that focuses the button; blur here so a
        // physical-keyboard Enter reaches the composer, not this button.
        onClick={(e) => {
          if (isKeyboardClick(e)) onClick();
          else btnRef.current?.blur();
        }}
        onKeyDown={(e) => {
          if (!isActionCardKey(e)) return;
          e.preventDefault();
          hover.cancel();
          focusRailCard.current = true;
          if (cardVisible) {
            openChatRef.current?.focus({ preventScroll: true });
            focusRailCard.current = false;
          } else {
            openAtRail();
          }
        }}
        onContextMenu={handleContextMenu}
        className={`relative cursor-grab active:cursor-grabbing transition-transform hover:scale-[1.15] active:scale-95 touch-pan-y select-none rounded-full ${isHidden ? "opacity-40" : ""} ${isDragging ? "scale-110" : ""}`}
        style={{ WebkitTouchCallout: "none" }}
        aria-label={accessibleLabel}
        title={accessibleLabel}
      >
        <BotActivityAvatar
          slug={bot.slug}
          avatar={bot.avatar}
          avatarRender={bot.avatar_render}
          palette={palette}
          size="md"
          selected={isSelected}
          busy={isStreaming}
          failed={hasFailed}
          opsApprover={opsApprover}
          unread={hasUnread && !isSelected}
        />
        {replyCallout && (
          <span
            aria-hidden
            data-direct-reply-ring=""
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{ boxShadow: `inset 0 0 0 1.5px ${directReplyRim(palette)}` }}
          />
        )}
        {/* Pin badge — this bot is pinned to the left split pane (TASK-498). */}
        {isPinned && (
          <span
            aria-hidden
            title="Pinned to the left pane"
            className="absolute -left-0.5 -top-0.5 z-20 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-400/90 text-slate-900 ring-2 ring-slate-900"
          >
            <Pin className="h-2 w-2" />
          </span>
        )}
      </button>

      {/* Tooltip — portalled to body */}
      {cardVisible &&
        tooltipPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tooltipRef}
            data-bot-action-card={bot.slug}
            className="fixed z-[200] max-h-[calc(100dvh-16px)] w-[260px] max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-lg border border-white/15 bg-slate-950/95 px-3 py-2 shadow-xl backdrop-blur animate-fade-in"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || externalAnchor) return;
              event.preventDefault();
              hover.cancel();
              setShowTooltip(false);
              btnRef.current?.focus({ preventScroll: true });
            }}
            style={{
              left: tooltipPos.x,
              top: tooltipPos.y,
              // With the pane control shown, top-anchor so the Left|Right row is
              // level with the avatar (straight sideways move); otherwise center.
              transform: externalAnchor ? undefined : splitWide
                ? `translate(calc(-100% - 10px), -${TOOLTIP_PANE_ROW_CENTER}px)`
                : "translate(calc(-100% - 10px), -50%)",
            }}
            onPointerEnter={(event) => { if (event.pointerType === "mouse") anchoredCard?.hover?.cardEnter(); }}
            onPointerLeave={(event) => { if (event.pointerType === "mouse") anchoredCard?.hover?.cardLeave(); }}
          >
            {/* Side-by-side controls — wherever two columns fit (desktop, an
                unfolded Fold). Pin (TASK-498) keeps a bot in the first pane;
                Main makes this bot the URL pane; Add/Remove pane toggles an
                extra pane (TASK-969), disabled when no more fit at this window
                size. Kept first so the pane row stays level with the avatar. */}
            {splitWide && (
              <div className="mb-2 flex flex-col gap-1">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
                  className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-caption font-semibold transition-colors ${
                    isPinned
                      ? "border-amber-400/40 bg-amber-400/15 text-amber-100 hover:bg-amber-400/25"
                      : "border-white/10 bg-white/[0.03] text-white/65 hover:bg-white/10 hover:text-white/90"
                  }`}
                  title={isPinned ? `Unpin ${bot.name}` : `Pin ${bot.name} to the left pane`}
                >
                  {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                  <span>{isPinned ? "Unpin" : "Pin left"}</span>
                </button>

                <div className="flex items-stretch gap-1 rounded-md border border-white/10 bg-white/[0.03] p-0.5">
                  <button
                    type="button"
                    disabled={isPinned}
                    onClick={(e) => { e.stopPropagation(); setShowTooltip(false); onAssignLeft(); }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1.5 text-caption font-semibold text-white/65 transition-colors hover:bg-white/10 hover:text-white/90 disabled:pointer-events-none disabled:opacity-40 disabled:hover:bg-transparent"
                    title={isPinned ? "The pinned bot already leads the split" : `Make ${bot.name} the main pane and keep the split`}
                  >
                    <PanelLeft className="h-3.5 w-3.5" />
                    <span>Main</span>
                  </button>
                  <button
                    type="button"
                    disabled={isMainPane || (!isRightPane && !paneRoomLeft)}
                    onClick={(e) => { e.stopPropagation(); onAssignRight(); }}
                    className={`flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded px-2 py-1.5 text-caption font-semibold transition-colors disabled:pointer-events-none disabled:opacity-40 disabled:hover:bg-transparent ${
                      isRightPane
                        ? "bg-cyan-500/20 text-cyan-100 ring-1 ring-inset ring-cyan-400/45 hover:bg-cyan-500/25"
                        : "text-white/65 hover:bg-white/10 hover:text-white/90"
                    }`}
                    title={isMainPane ? `${bot.name} already has a pane` : isRightPane ? `Close ${bot.name}'s pane` : paneRoomLeft ? `Open ${bot.name} in another pane` : "No room for another pane at this window size"}
                  >
                    {isRightPane ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                    <span>{isRightPane ? "Remove pane" : canStack ? "Side by side" : "Add pane"}</span>
                  </button>
                </div>
              </div>
            )}
            {/* Stacked rows below desktop width (TASK-2782: beside the
                side-by-side controls where both orientations fit). */}
            {canStack && (
              <button
                type="button"
                disabled={isMainPane || (!isStackedPane && !stackRoomLeft)}
                onClick={(e) => { e.stopPropagation(); setShowTooltip(false); onStackBelow(); }}
                className="mb-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.03] px-2 text-caption font-semibold text-white/75 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80 disabled:cursor-not-allowed disabled:opacity-40"
                title={isMainPane ? `${bot.name} already has a pane` : isStackedPane ? `Close ${bot.name}'s pane` : stackRoomLeft ? `Stack ${bot.name} below the current chat` : "No room for another pane at this window size"}
              >
                {isStackedPane ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                <span>{isStackedPane ? "Remove pane" : "Stack below"}</span>
              </button>
            )}
            <div className="flex items-start gap-2">
              <div className="min-w-0">
                <p className="text-caption font-semibold text-white/90 whitespace-nowrap">
                  {bot.name}
                </p>
                {bot.default_model ? (
                  <p className="mt-0.5 flex items-center gap-1 text-caption font-mono text-white/45">
                    <Cpu className="h-2.5 w-2.5 shrink-0 text-white/30" />
                    <span className="truncate">{bot.default_model}</span>
                  </p>
                ) : null}
                <CatalogBotTagChips bot={bot} />
                <p className="mt-0.5 text-caption text-white/55 whitespace-nowrap">
                  {isStreaming ? "Working" : hasFailed ? <span className="text-red-400">Last turn failed</span> : hasUnread ? "New reply" : "Idle"}
                </p>
                {/* Last turn context — the last user prompt + the bot's reply. */}
                <div className="mt-1.5 space-y-1">
                  {promptSnippet ? (
                    <div className="flex gap-1.5">
                      <span className="shrink-0 text-caption font-semibold uppercase tracking-wide text-white/35">
                        You
                      </span>
                      <p className="line-clamp-2 text-caption leading-snug text-white/70">
                        {promptSnippet}
                      </p>
                    </div>
                  ) : null}
                  <TooltipReplySnippet
                    botSlug={bot.slug}
                    botName={bot.name}
                    palette={palette}
                    isStreaming={isStreaming}
                    committedSnippet={replySnippet}
                  />
                  {!promptSnippet && !replySnippet ? (
                    <p className="text-caption leading-snug text-white/40">
                      No recent activity yet.
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-col items-center gap-0.5 ml-auto shrink-0">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={!onMoveUp}
                    onClick={(e) => { e.stopPropagation(); onMoveUp?.(); reanchorAfterLayout(); }}
                    className="p-0.5 rounded transition-colors text-white/30 hover:text-white/70 hover:bg-white/10 disabled:opacity-20 disabled:pointer-events-none"
                    title="Move up"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!onMoveDown}
                    onClick={(e) => { e.stopPropagation(); onMoveDown?.(); reanchorAfterLayout(); }}
                    className="p-0.5 rounded transition-colors text-white/30 hover:text-white/70 hover:bg-white/10 disabled:opacity-20 disabled:pointer-events-none"
                    title="Move down"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggleHide(); }}
                  className={`p-0.5 rounded transition-colors ${
                    isHidden
                      ? "text-cyan-400/70 hover:text-cyan-300 hover:bg-cyan-400/10"
                      : "text-white/30 hover:text-white/70 hover:bg-white/10"
                  }`}
                  title={isHidden ? "Show bot" : "Hide bot"}
                >
                  {isHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </button>
              </div>
            </div>
            {/* Stop — abort the bot's in-flight turn without leaving the rail.
                Only shown while streaming. */}
            {isStreaming || stopping ? (
              <button
                type="button"
                disabled={stopping}
                aria-busy={stopping}
                onClick={(e) => {
                  e.stopPropagation();
                  onStop();
                }}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-caption font-medium text-red-300 transition-colors hover:border-red-400/60 hover:bg-red-500/20 hover:text-red-200 disabled:cursor-wait disabled:opacity-80"
                title={stopping ? `Stopping ${bot.name}` : `Stop ${bot.name}`}
              >
                {stopping
                  ? <Loader2 aria-hidden="true" className="h-2.5 w-2.5 animate-spin motion-reduce:animate-none" />
                  : <Square className="h-2.5 w-2.5 fill-current" />}
                <span role="status">{stopping ? "Stopping…" : "Stop"}</span>
              </button>
            ) : null}
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTooltip(false);
                  onClick();
                }}
                ref={openChatRef}
                className="col-span-2 flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1.5 text-caption font-medium text-white/80 transition-colors hover:border-emerald-400/40 hover:bg-emerald-400/10 hover:text-emerald-200"
                title={`Open ${bot.name || bot.slug} chat`}
              >
                <MessageCircle className="h-3 w-3" />
                <span>Open chat</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTooltip(false);
                  onOpenConversations();
                }}
                className="flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1.5 text-caption font-medium text-white/76 transition-colors hover:border-violet-400/40 hover:bg-violet-400/10 hover:text-violet-200"
                title={`View ${bot.name || bot.slug} conversations`}
              >
                <MessagesSquare className="h-3 w-3" />
                <span>Conversations</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTooltip(false);
                  onOpenTasks();
                }}
                className="flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1.5 text-caption font-medium text-white/76 transition-colors hover:border-amber-400/40 hover:bg-amber-400/10 hover:text-amber-200"
                title={`View ${bot.name || bot.slug} tasks`}
              >
                <ListTodo className="h-3 w-3" />
                <span>View tasks</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTooltip(false);
                  onOpenBotEditor();
                }}
                className="flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1.5 text-caption font-medium text-white/76 transition-colors hover:border-cyan-400/40 hover:bg-cyan-400/10 hover:text-cyan-200"
                title={`Edit ${bot.name || bot.slug}`}
              >
                <Pencil className="h-3 w-3" />
                <span>Edit bot</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = externalAnchor ?? btnRef.current?.getBoundingClientRect();
                  const anchor: AnchorRect = rect
                    ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, portal: anchoredCard?.portal }
                    : { left: tooltipPos?.x ?? 0, top: tooltipPos?.y ?? 0, width: 0, height: 0 };
                  setShowTooltip(false);
                  onOpenQuickChat(anchor);
                }}
                className="flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1.5 text-caption font-medium text-white/80 transition-colors hover:border-cyan-400/40 hover:bg-cyan-400/10 hover:text-cyan-200"
                title={`Quick reply to ${bot.name}`}
              >
                <MessageSquarePlus className="h-3 w-3" />
                <span>Quick reply</span>
              </button>
            </div>
            <BotActionTaskRows bot={bot.slug} onOpen={closeCard} />
          </div>,
          anchoredCard?.portal ?? document.body,
        )}
    </div>
  );
}

/** Bot reply line in the hover tooltip. Rendered only while the tooltip is open
 *  (its parent portal is conditional on showTooltip), so its per-token
 *  subscription to the live stream stays scoped to the single hovered bot — the
 *  rail itself keeps subscribing to the stable streaming summary and never
 *  re-renders on token flushes. While the bot is working, live SSE content is
 *  the source of truth (Zustand only holds the committed reply from the PRIOR
 *  turn until this one finishes); idle falls back to the committed snippet. */
function TooltipReplySnippet({
  botSlug,
  botName,
  palette,
  isStreaming,
  committedSnippet,
}: {
  botSlug: string;
  botName: string;
  palette: BotColorPalette;
  isStreaming: boolean;
  committedSnippet?: string | null;
}) {
  const live = useActiveBotStream(botSlug);
  const text = isStreaming && live.content ? live.content : committedSnippet;
  if (!text) return null;
  return (
    <div className="flex gap-1.5">
      <span
        className="shrink-0 truncate text-caption font-semibold uppercase tracking-wide"
        style={{ color: palette.accentColor, maxWidth: 48 }}
      >
        {botName}
      </span>
      <p className="line-clamp-2 text-caption leading-snug text-white/70">
        {text}
      </p>
    </div>
  );
}

interface QuickBotChatProps {
  bot: BotRecord;
  palette: BotColorPalette;
  anchor: AnchorRect;
  selectedUser: string;
  onClose: () => void;
  onOpenFullChat: () => void;
  onOpenBotEditor: () => void;
  /** Text the box opens with, e.g. a Playground artifact reference (TASK-3493). */
  initialDraft?: string;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

function messageTimeMs(message: Message): number {
  const ts = message.timestamp;
  if (typeof ts === "number") return ts > 10_000_000_000 ? ts : ts * 1000;
  if (typeof ts === "string") {
    const parsed = new Date(ts).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function darkenPopupBubbleStyle(style: CSSProperties): CSSProperties {
  const overlay = `linear-gradient(rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}), rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}))`;
  if (typeof style.background === "string") {
    return { ...style, background: `${overlay}, ${style.background}` };
  }
  if (typeof style.backgroundColor === "string") {
    const { backgroundColor, ...rest } = style;
    return { ...rest, background: `${overlay}, ${backgroundColor}` };
  }
  return style;
}

/** True when a scroll should close an open bot card: the page itself scrolled,
 * or a scroller that holds the card's anchor (so the anchor moved). Scrolls
 * inside the card or in an unrelated pane (the chat transcript following a
 * live update) leave it open (TASK-3008). */
export function shouldDismissOnScroll(
  target: EventTarget | null,
  card: Node | null,
  anchor: Node | { x: number; y: number } | null,
): boolean {
  if (!target) return false;
  const node = target as Node;
  if (card && typeof node.nodeType === "number" && card.contains(node)) return false;
  if (node.nodeType === 9) return true; // document
  if (!anchor) return true;
  // An anchor element moved only if the scroller holds it.
  if ("nodeType" in anchor) return typeof node.contains === "function" && node.contains(anchor);
  // A bare anchor rect: the scroller covers where the anchor sits.
  const el = target as Partial<Element>;
  if (typeof el.getBoundingClientRect !== "function") return true;
  if (typeof document !== "undefined" && (el === document.documentElement || el === document.body)) return true;
  const rect = el.getBoundingClientRect!();
  return anchor.x >= rect.left && anchor.x <= rect.right && anchor.y >= rect.top && anchor.y <= rect.bottom;
}

/** True when a pointerdown should dismiss Quick reply: outside its panel, its
 * bot chips, and any full-screen html-card (TASK-1546) or picture it portaled to <body>. */
export function isQuickChatOutsidePointer(target: Node | null, panel: Node | null): boolean {
  if (!target) return false;
  if (panel?.contains(target)) return false;
  const el = target as Partial<Element>;
  if (typeof el.closest === "function") {
    if (el.closest("[data-bot-slug]")) return false;
    if (el.closest(HTML_CARD_OVERLAY_SELECTOR) || el.closest(IMAGE_LIGHTBOX_SELECTOR)) return false;
  }
  return true;
}

export interface QuickTranscriptInput {
  slug: string;
  historyMessages: Message[];
  messages: Message[];
  botStreams: ActiveStreamLike[];
  /** Bot is mid-turn per the rail's lifecycle sources. */
  busy: boolean;
  /** Live SSE text of the running turn ("" when none). */
  liveContent: string;
  /** Last SSE-only reply, held after the turn ends until history carries it. */
  settlingReply: { content: string; at: number } | null;
}

type ActiveStreamLike = Pick<
  ReturnType<typeof useChatStream>["streams"][string],
  "status" | "content" | "userMessage" | "assistantMessage" | "startedAt"
>;

const hasPictures = (message: Message) => Boolean(message.attachments?.length || message.imageDataUrls?.length);

/** Quick reply's transcript rows (exported for its test). */
export function composeQuickTranscript({
  slug, historyMessages, messages, botStreams, busy, liveContent, settlingReply,
}: QuickTranscriptInput): { transcriptMessages: Message[]; liveMessageIds: Set<string> } {
  const map = new Map<string, Message>();
  // Assistant messages still streaming: their html-card fences stay
  // provisional until the stream completes (TASK-1546).
  const live = new Set<string>();
  const put = (message: Message) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    if (!message.content.trim() && !hasPictures(message)) return;
    const key = message.id || `${message.role}:${message.timestamp ?? ""}:${message.content}`;
    // A copy of the row without its pictures never drops them.
    const earlier = map.get(key);
    map.set(key, earlier && hasPictures(earlier) && !hasPictures(message)
      ? { ...message, attachments: earlier.attachments, imageDataUrls: earlier.imageDataUrls }
      : message);
  };

  for (const message of historyMessages) put(message);
  for (const message of messages) put(message);
  for (const stream of botStreams) {
    put(stream.userMessage);
    if (stream.content.trim()) {
      put({
        id: stream.assistantMessage.id,
        role: "assistant",
        content: stream.content,
        timestamp: stream.assistantMessage.timestamp,
      });
      if (stream.status === "streaming") live.add(stream.assistantMessage.id);
    } else if (stream.status === "streaming" || stream.status === "admitting") {
      put({
        id: `${stream.assistantMessage.id}:pending`,
        role: "assistant",
        content: "Thinking",
        timestamp: new Date(stream.startedAt).toISOString(),
      });
    }
  }
  const sorted = Array.from(map.values()).sort((a, b) => messageTimeMs(a) - messageTimeMs(b));
  // An SSE-driven turn (queued agent send, or one started elsewhere) has no
  // local stream: show its live text, or "Thinking", as the newest reply.
  const localActive = botStreams.some((stream) => stream.status === "streaming" || stream.status === "admitting");
  const tailMs = sorted.length > 0 ? messageTimeMs(sorted[sorted.length - 1]) + 1 : 0;
  if (!localActive && busy) {
    const id = `quick-live:${slug}`;
    sorted.push({
      id,
      role: "assistant",
      content: liveContent.trim() ? liveContent : "Thinking",
      timestamp: new Date(tailMs).toISOString(),
    });
    if (liveContent.trim()) live.add(id);
  } else if (!busy && settlingReply) {
    // Hold the finished reply only while no row carries it yet (a committed
    // store/history message or a settled local stream).
    const held = settlingReply.content.trim();
    const shown = sorted.some((message) => message.role === "assistant" && message.content.trim() === held);
    if (!shown) {
      sorted.push({
        id: `quick-settling:${slug}`,
        role: "assistant",
        content: settlingReply.content,
        timestamp: new Date(Math.max(tailMs, settlingReply.at)).toISOString(),
      });
    }
  }
  return { transcriptMessages: sorted.slice(-30), liveMessageIds: live };
}

/** Exported for its placement test. */
export function QuickBotChat({
  bot,
  palette,
  anchor,
  selectedUser,
  onClose,
  onOpenFullChat,
  onOpenBotEditor,
  initialDraft = "",
}: QuickBotChatProps) {
  const chatStream = useChatStream();
  // Its own slot, so a picture pasted here never shows in the main composer.
  const imageScope = `__quick-reply:${bot.slug}`;
  // A send that failed after this box closed left its text here.
  const [draft, setDraft] = useState(() => getChatDraft(imageScope) || initialDraft);
  const imageAttach = useImageAttachments(imageScope);
  const { clearImages } = imageAttach;
  const [uploading, setUploading] = useState(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    if (getChatDraft(imageScope)) useChatUiStore.getState().setDraft(imageScope, "");
    return () => {
      mountedRef.current = false;
      // Unsent pictures go with the unsent text.
      clearImages();
    };
  }, [imageScope, clearImages]);
  const [error, setError] = useState<string | null>(null);
  const [historyMessages, setHistoryMessages] = useState<Message[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const committedStreamIdsRef = useRef<Set<string>>(new Set());
  const messages = useChatStore((s) => s.bots[bot.slug]?.messages ?? EMPTY_MESSAGES);
  // Same lifecycle sources as the bot rail (TASK-1742): local streams, refresh
  // hydration and SSE turn_start/turn_complete from any client. Agent sends
  // are usually queued, so the local stream ends at the queue receipt and the
  // turn itself only shows up here and in `live`.
  const busy = useStreamingBotIds().has(bot.slug);
  const failed = useFailedTurnBots((s) => Boolean(s.failed[bot.slug]));
  const live = useActiveBotStream(bot.slug);
  const [historyNonce, setHistoryNonce] = useState(0);
  // Last live reply, held after the turn ends until the refreshed history
  // carries the committed message, so the answer never blinks out.
  const [settlingReply, setSettlingReply] = useState<{ content: string; at: number } | null>(null);

  const botStreams = useMemo(
    () => Object.values(chatStream.streams).filter((stream) => stream.botId === bot.slug),
    [chatStream.streams, bot.slug],
  );
  const latestStream = useMemo(
    () => [...botStreams].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null,
    [botStreams],
  );
  // A send from this popup still in flight (admitting or streaming locally).
  const isStreaming = botStreams.some((stream) => stream.status === "streaming" || stream.status === "admitting");
  const running = busy || isStreaming;
  const liveContent = live.isStreaming ? live.content : "";
  // Only an SSE-only reply needs holding after the turn ends: a local stream's
  // answer stays in the transcript as its own row (Codex r1 on TASK-1742).
  const sseOnlyLive = busy && !isStreaming ? liveContent : "";
  const lastLiveRef = useRef("");
  useEffect(() => {
    if (sseOnlyLive) lastLiveRef.current = sseOnlyLive;
  }, [sseOnlyLive]);
  const wasRunningRef = useRef(running);
  useEffect(() => {
    const was = wasRunningRef.current;
    wasRunningRef.current = running;
    if (was && !running) {
      // Turn finished (here or elsewhere): pull the committed reply.
      const last = lastLiveRef.current.trim();
      lastLiveRef.current = "";
      if (last) setSettlingReply({ content: last, at: Date.now() });
      setHistoryNonce((n) => n + 1);
    }
  }, [running]);
  const isAgent = isAgentBot(bot);
  const popupAssistantBubbleStyle = useMemo(
    () => darkenPopupBubbleStyle(bubbleStyle(palette, false)),
    [palette],
  );

  const { transcriptMessages, liveMessageIds } = useMemo(
    () => composeQuickTranscript({ slug: bot.slug, historyMessages, messages, botStreams, busy, liveContent, settlingReply }),
    [botStreams, historyMessages, messages, busy, liveContent, settlingReply, bot.slug],
  );

  const width = Math.min(440, Math.max(320, window.innerWidth - 24));
  // Place by the panel's real height: the 540 guess overstates it (the
  // transcript caps at 380px) and on a short phone that rules out "below" and
  // clamps the panel over its card. The guess only covers the first layout.
  const panelHeight = useObservedHeight(panelRef) ?? 540;
  // Left of the rail as always; beside (or below/above) any other anchor so the
  // panel never covers the card it opened from (TASK-1540).
  const { left, top, originX, originY, side } = placeBesideAnchor(
    anchor,
    { width, height: panelHeight },
    { width: window.innerWidth, height: window.innerHeight },
  );
  const panelStyle = {
    left,
    top,
    width,
    transformOrigin: `${originX}px ${originY}px`,
    "--quick-chat-origin-y": `${originY}px`,
    "--quick-chat-bot": palette.hex,
    "--quick-chat-bot-soft": hexAlpha(palette.hex, 0.2),
  } as CSSProperties;

  useEffect(() => {
    const t = window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      // A prefilled box puts the caret after the prefill, ready to type.
      el.setSelectionRange(el.value.length, el.value.length);
    }, 90);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    const fetchRecentMessages = async (includeUser: boolean) => {
      const params = new URLSearchParams({ botId: bot.slug, limit: "20" });
      if (includeUser && selectedUser) params.set("user_id", selectedUser);
      const response = await fetch(`/api/chat/history?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return [];
      return normalizeHistoryPayload(await response.json()).messages;
    };

    void (async () => {
      try {
        const scoped = await fetchRecentMessages(true);
        if (controller.signal.aborted) return;
        if (scoped.length > 0) {
          setHistoryMessages(scoped);
          setSettlingReply(null);
          return;
        }
        if (!selectedUser) return;
        const unscoped = await fetchRecentMessages(false);
        if (!controller.signal.aborted) {
          setHistoryMessages(unscoped);
          setSettlingReply(null);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    })();

    return () => controller.abort();
  }, [bot.slug, selectedUser, historyNonce]);

  // Follow SSE-only text growth too: it changes the tail row's content
  // without adding rows or touching a local stream (Codex r1 on TASK-1742).
  const tailContent = transcriptMessages.at(-1)?.content;
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [transcriptMessages.length, latestStream?.content, tailContent]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (isQuickChatOutsidePointer(event.target as Node | null, panelRef.current)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape closes an open full-screen card first, not the whole chat.
      if (event.key === "Escape" && !document.querySelector(HTML_CARD_OVERLAY_SELECTOR)) onClose();
    };
    const t = window.setTimeout(() => {
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeyDown, true);
    }, 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  useEffect(() => {
    for (const stream of botStreams) {
      // Still in flight: an agent send sits in "admitting" before it streams.
      if (stream.status === "streaming" || stream.status === "admitting") continue;
      if (committedStreamIdsRef.current.has(stream.assistantMessageId)) continue;
      committedStreamIdsRef.current.add(stream.assistantMessageId);

      if (stream.status === "error" && stream.error) {
        useChatStore.getState().upsertMessage(bot.slug, {
          id: `error-${stream.userMessageId}`,
          role: "assistant",
          content: `Error: ${stream.error}`,
          timestamp: new Date().toISOString(),
        });
        continue;
      }

      if (stream.content.trim()) {
        const userMs = new Date(stream.userMessage.timestamp).getTime();
        const timestamp = Number.isFinite(userMs)
          ? new Date(userMs + 1).toISOString()
          : stream.assistantMessage.timestamp;
        useChatStore.getState().upsertMessage(bot.slug, {
          id: stream.assistantMessage.id,
          role: "assistant",
          content: stream.content,
          timestamp,
        });
      }
    }
  }, [bot.slug, botStreams]);

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const content = emojiizeText(tidyReferenceGap(draft.trim()));
    if ((!content && !imageAttach.hasImages) || isStreaming || uploading) return;
    if (!selectedUser) {
      setError("Waiting for user auth.");
      return;
    }

    setError(null);
    setDraft("");
    const images = imageAttach.takeImages();
    const timestamp = new Date().toISOString();
    let userMessage: StreamMessage = {
      id: makeMessageId(),
      role: "user",
      content,
      timestamp,
    };

    useChatStore.getState().upsertMessage(bot.slug, { ...userMessage, ...imagesBeforeUpload(images, bot) });
    if (images.length > 0) {
      setUploading(true);
      const { sent, failed } = await uploadQuickImages(images, bot, selectedUser)
        .catch(() => ({ sent: null, failed: images }));
      setUploading(false);
      imageAttach.putBack(failed);
      if (!sent) {
        // Nothing was sent: the bubble goes, its text and pictures return.
        withdrawUnsentSend(bot.slug, userMessage.id, false);
        if (mountedRef.current) {
          setDraft((typed) => [content, typed].filter((text) => text.trim()).join("\n\n"));
          setError("Couldn't upload the picture, so nothing was sent. Try again.");
        } else {
          useChatUiStore.getState().setDraft(imageScope, content);
          notify.error(`Couldn't upload the picture, so nothing was sent to ${bot.name || bot.slug}. It's waiting in Quick reply.`, { source: "Chat" });
        }
        return;
      }
      imageAttach.releaseImages(images.filter((img) => !failed.some((f) => f.id === img.id)));
      userMessage = { ...userMessage, ...sent };
      useChatStore.getState().upsertMessage(bot.slug, {
        ...userMessage, imageDataUrls: undefined, uploading: undefined,
      });
    }
    useChatStore.getState().setLastStreamUserMsgId(bot.slug, userMessage.id);
    useChatStore.getState().setActiveStreamMessageId(bot.slug, userMessage.id);

    try {
      await chatStream.startStream({
        botId: bot.slug,
        userId: selectedUser,
        userMessage,
        isAgentBot: isAgent,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to send.";
      setError(message);
    }
  };

  const statusLabel = !selectedUser
    ? "Auth"
    : running
      ? "Working"
      : latestStream?.status === "error" || failed
        ? "Error"
        : latestStream?.content
          ? "Done"
          : "Idle";

  return (
    <div
      ref={panelRef}
      className="quick-chat-popover fixed z-[220] rounded-lg"
      style={panelStyle}
      role="dialog"
      aria-label={`Quick chat with ${bot.name || bot.slug}`}
    >
      {(side === "left" || side === "right") && (
        <span
          aria-hidden
          className={`quick-chat-popover-arrow absolute h-3 w-3 rotate-45 ${side === "left" ? "right-[-7px] border-r border-t" : "left-[-7px] border-b border-l"}`}
          style={{ top: `calc(var(--quick-chat-origin-y) - 6px)` }}
        />
      )}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-lg"
        style={{
          background:
            `radial-gradient(130% 90% at ${side === "right" ? 6 : 94}% ${clamp(originY, 0, panelHeight)}px, ${hexAlpha(palette.hex, 0.18)}, transparent 42%), ` +
            "linear-gradient(180deg, rgba(255,255,255,0.045), transparent 38%)",
        }}
      />
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{ background: `linear-gradient(90deg, transparent, ${hexAlpha(palette.hex, 0.82)}, transparent)` }}
      />
      <div className="relative flex items-center gap-2.5 px-3 py-2.5">
        <BotPickerAvatar
          avatar={bot.avatar}
          avatarRender={bot.avatar_render}
          palette={palette}
          size="md"
          busy={running}
          failed={failed}
          showIdleStatus
          opsApprover={isOpsApprover(bot)}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-label font-semibold text-white/92">{bot.name || bot.slug}</div>
          <div
            className={`text-caption font-medium uppercase tracking-[0.12em] ${running ? "text-emerald-300/85" : "text-white/42"}`}
            role="status"
            aria-live="polite"
            data-quick-chat-status={statusLabel.toLowerCase()}
          >
            {statusLabel}
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenBotEditor}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Edit bot"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenFullChat}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Open full chat"
        >
          <ArrowUpRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {(transcriptMessages.length > 0 || error || latestStream?.error) && (
        <div
          ref={transcriptRef}
          className="quick-chat-transcript relative mx-3 flex max-h-[min(58dvh,380px)] flex-col gap-2.5 overflow-y-auto rounded-md px-3 py-3 scrollbar-none"
        >
          {transcriptMessages.map((message) => {
            const isUser = message.role === "user";
            return (
              <div
                key={message.id || `${message.role}:${message.timestamp ?? ""}:${message.content}`}
                className={`flex ${isUser ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`quick-chat-message max-w-[90%] break-words rounded-lg px-3.5 py-2.5 ${
                    isUser
                      ? "whitespace-pre-wrap border border-cyan-200/22 bg-cyan-500/[0.18] text-cyan-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_18px_rgba(2,6,23,0.16)]"
                      : "text-white"
                  }`}
                  style={isUser ? undefined : popupAssistantBubbleStyle}
                >
                  <QuickMessageAttachments message={message} />
                  {isUser ? (
                    message.content
                  ) : (
                    <LazyRichMarkdown content={message.content} htmlCards="compact" streaming={Boolean(message.id && liveMessageIds.has(message.id))} className="text-reading leading-6" />
                  )}
                </div>
              </div>
            );
          })}
          {(error || latestStream?.error) && (
            <div className="flex justify-start">
              <div className="quick-chat-message max-w-[90%] whitespace-pre-wrap rounded-lg border border-rose-300/20 bg-rose-400/12 px-3.5 py-2.5 text-rose-100">
                {error || latestStream?.error}
              </div>
            </div>
          )}
        </div>
      )}

      {imageAttach.hasImages && (
        <div className="relative px-1 pt-2">
          <ImagePreviewStrip images={imageAttach.images} onRemove={imageAttach.removeImage} />
        </div>
      )}
      <form onSubmit={handleSubmit} className="relative flex items-end gap-2 p-3">
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={imageAttach.handlePaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void handleSubmit();
            }
          }}
          rows={2}
          placeholder={`Message ${bot.name || bot.slug}...`}
          className="quick-chat-input min-h-16 flex-1 resize-none rounded-md px-3 py-2 text-reading leading-6 text-white outline-none transition-all duration-200 placeholder:text-white/48"
        />
        <button
          type="submit"
          disabled={(!draft.trim() && !imageAttach.hasImages) || isStreaming || uploading || !selectedUser}
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md text-white shadow-lg transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35"
          style={{
            background: `linear-gradient(135deg, ${palette.hex}, ${palette.accentColor})`,
            boxShadow: `0 10px 24px ${hexAlpha(palette.hex, 0.22)}`,
          }}
          title={!selectedUser ? "Waiting for user auth" : uploading ? "Uploading the picture" : isStreaming ? "Bot is streaming" : "Send"}
        >
          {isStreaming || uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
    </div>
  );
}
