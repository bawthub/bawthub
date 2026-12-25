"use client";

import { peekBootAuth } from "@/lib/auth/bootAuth";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import Link from "@/lib/AppLink";
import { usePathname, useRouter } from "@/lib/routing";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBots } from "@/lib/useBots";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { getNavPageConfig } from "@/lib/navPageConfig";
import { attachWheelScrollsSideways } from "@/lib/ui/wheelScrollsSideways";
import { observeMotionVisibility } from "@/lib/motion";
import {
  Bookmark,
  Bot,
  BookmarkCheck,
  Bug,
  ChevronLeft,
  ChevronRight,
  Loader2,
  List,
  LogOut,
  Maximize2,
  Feather,
  MessagesSquare,
  Settings2,
  UserCircle2,
} from "lucide-react";
import { usePreferences } from "@/lib/preferences";
import { useDeviceFullscreen, useFullscreenSupported } from "@/lib/deviceFullscreen";
import { useLiteMode } from "@/app/chat/stream/liteMode";
import { useBotMessages } from "@/app/notifications/botMessages";
import { resolveNavigationFavorites } from "@/lib/navigation/favorites";
import { navigationTargetIdentity, navigationTargetMatchesHref, normalizeSiteHref, resolveNavigationTarget, targetFromHref, toggleNavigationFavorite } from "@/lib/navigation/targets";
import type { NavigationFavorite } from "@/lib/navigation/types";
import {
  NAV_TONE_COLORS,
  secondaryNavPillClass,
  type SecondaryNavTone,
} from "./SecondaryNav";
import { useVoiceCall } from "./VoiceCallContext";
import dynamic from "@/lib/lazyImport";
import { useStreamingBotIds } from "./chat/stream/useStreamingBotIds";
import NavBadge from "./NavBadge";
import { useBlockedTaskCount } from "./tasks/useBlockedTaskCount";
import { chatNavBusyState, chatNavJumpTarget } from "./chatNavBusy";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import type { BotSlug } from "@/lib/botSlug";
import { useAppStore } from "./useAppStore";
import {
  clearSelection,
  fetchUserProfiles,
  isAuthenticatedSession,
  requireUserSelection,
  selectUserById,
  type UserProfileSummary,
} from "@/lib/selectedUser";
import { sessionsEnabled } from "@/lib/auth/signInState";
import { signOut } from "@/lib/auth/authClient";
import { dropDeviceSubscription } from "@/app/notifications/webPush";
import { notify } from "./notifications/notify";import NotificationCenterControl from "./NotificationCenterControl";
import ApprovalCountChip from "./notifications/ApprovalCountChip";
import { usePendingApprovalCount } from "./notifications/PendingApprovalsSync";
import { approvalCountLabel } from "./notifications/pendingApprovals";
import ProviderHealthIndicator from "./providers/ProviderHealthIndicator";
import { useMoreRoom } from "./system/opsStripVisibility";
import FloatingBotList from "./(app)/FloatingBotList";
import { BOT_RAIL_BOUNDS_EVENT } from "./(app)/botRailFill";
import SpotlightTrigger from "./spotlight/SpotlightTrigger";
import { useDebugLogStore } from "@/lib/clientConsoleLog";
import {
  NAVIGATION_QUERY_KEY,
  saveNavigationFavorites,
  useNavigationQuery,
} from "@/lib/navigation/client";
import { buildDestinationHref, destinationByKey } from "@/lib/navigation/catalog";
import { activeMainSection, isMainMenuItemActive, resolveMainMenu } from "@/lib/navigation/main";
import type { NavigationPayload, ResolvedMainMenuGroup, ResolvedMainMenuItem } from "@/lib/navigation/types";
import NavGroupMenu from "./_components/NavGroupMenu";
import NavSectionMenu, { type NavSubmenu } from "./_components/NavSectionMenu";
import ChatModesPanel from "./_components/ChatModesPanel";
import { chatModeOf } from "./_components/chatModes";
import { BotAvatar } from "./chat/BotAvatar";
import { useAvatarChatSide, useWorkspaceChatPane } from "./chat/workspaceChatPane";
import { useSplitView } from "./chat/useSplitView";
import { chatLayoutOf, planLayout, type ChatLayout } from "./_components/chatLayouts";
import { arrangeAvatarPage, isAvatarRoute, useAvatarPane, useAvatarSplitWide } from "./avatar/avatarPane";
import { useLiveCallBot } from "./voiceCallControls";
import { attachCallPillCompaction } from "./chat/callPillNavCompaction";
import { chatBotSubmenu } from "./_components/chatBotSubmenu";
import { chatRouteBot } from "@/lib/botRoute";
import { withTrackedRepoRows, type TrackedRepoRef } from "@/lib/navigation/trackedRepoRows";
import { navigationIconFor, type NavigationIconComponent } from "./navigationIconRegistry";
import PhoneNavMore, { type PhoneNavMoreLink } from "./_components/PhoneNavMore";
import { DevSurfaceBadge } from "./devSurface";
import { isDrawnAsPhone } from "@/lib/drawAsPhone";
import { botStripNeighbour, useBotStrip, useBotStripRoom } from "./(app)/botStrip";
import { ACCOUNT_PREF_KEYS, DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { readDevicePreference, writeDevicePreference } from "@/app/devicePreference";

const loadCallTopBar = () => import("./chat/CallTopBarPill");
const CallTopBarPill = dynamic(async () => ({ default: (await loadCallTopBar()).CallTopBarPill }), { preload: true, loading: () => null });
const CallTopBarWords = dynamic(async () => ({ default: (await loadCallTopBar()).CallTopBarWords }), { preload: true, loading: () => null });

type NavItem = ResolvedMainMenuItem;

// Phone top bar (TASK-2168, TASK-2489): every section in a 56 px slot, swiped
// sideways when they don't fit; favorite icons follow (TASK-2497), and More at the end
// holds the bookmark.
const PHONE_NAV_QUERY = "(max-width: 639px)";
/** A phone slot cell: a fixed 56 px, so the row scrolls rather than squeezing labels. */
const PHONE_SLOT_CELL = "flex w-14 shrink-0";
const NO_PHONE_MORE_LINKS: PhoneNavMoreLink[] = [];
/** The pill inside a phone slot cell fills it. */
const PHONE_SLOT_CLASS = "w-full min-w-0 min-h-11 flex-col justify-center gap-0.5! px-0.5! py-1!";

const INLINE_FAVORITES_MAX = 6;
const PROFILE_DESTINATION_HREF = requiredDestinationHref("settings.profile");
const SYSTEM_DESTINATION_HREF = requiredDestinationHref("ops.system");
const FAV_TONE_COLORS: Record<SecondaryNavTone, { active: string; inactive: string }> = {
  slate:   { active: "text-white",        inactive: "text-white/60 hover:text-white/85" },
  cyan:    { active: "text-cyan-300",     inactive: "text-cyan-300/60 hover:text-cyan-200/85" },
  blue:    { active: "text-blue-300",     inactive: "text-blue-300/60 hover:text-blue-200/85" },
  violet:  { active: "text-violet-300",   inactive: "text-violet-300/60 hover:text-violet-200/85" },
  amber:   { active: "text-amber-300",    inactive: "text-amber-300/60 hover:text-amber-200/85" },
  emerald: { active: "text-emerald-300",  inactive: "text-emerald-300/60 hover:text-emerald-200/85" },
  pink:    { active: "text-pink-300",     inactive: "text-pink-300/60 hover:text-pink-200/85" },
  orange:  { active: "text-orange-300",   inactive: "text-orange-300/60 hover:text-orange-200/85" },
  rose:    { active: "text-rose-300",     inactive: "text-rose-300/60 hover:text-rose-200/85" },
  teal:    { active: "text-teal-300",     inactive: "text-teal-300/60 hover:text-teal-200/85" },
  indigo:  { active: "text-indigo-300",   inactive: "text-indigo-300/60 hover:text-indigo-200/85" },
};

function requiredDestinationHref(key: string): string {
  const destination = destinationByKey(key);
  const href = destination ? buildDestinationHref(destination) : null;
  if (!href) throw new Error(`Navigation destination ${key} is unavailable`);
  return href;
}

// BotRecord is imported from @/lib/useBots

const isActivePath = (pathname: string, href: string): boolean => {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
};

type NavIconProps = {
  icon: NavigationIconComponent;
  isActive: boolean;
  isHovered: boolean;
  label: string;
  tone?: SecondaryNavTone;
  compact?: boolean;
  labelFromXl?: boolean;
  /** Phone top-bar slot: a narrower label that ellipsizes inside the fixed slot. */
  phoneSlot?: boolean;
  spinning?: boolean;
  /** Overlaid on the icon's top-right corner (e.g. an activity count badge). */
  badge?: React.ReactNode;
};


function NavIcon({
  icon: Icon,
  isActive,
  isHovered,
  label,
  tone = "cyan",
  compact = false,
  labelFromXl = false,
  phoneSlot = false,
  spinning = false,
  badge = null,
}: NavIconProps) {
  const toneColors = NAV_TONE_COLORS[tone];
  // Inactive icons keep a muted section colour (half alpha) and neutral labels;
  // full colour marks the selected one. Alpha goes on the colour, not opacity,
  // so the icon's badge keeps full strength.
  const NEUTRAL = "rgba(226, 232, 240, 0.62)";
  const iconStroke = isActive ? toneColors.active : isHovered ? toneColors.hover : `${toneColors.hover}80`;
  const labelColor = isActive ? toneColors.active : isHovered ? toneColors.hover : NEUTRAL;

  return (
    <>
      <span
        className="relative inline-flex shrink-0"
        style={{
          color: iconStroke,
          transition: "color 0.25s ease",
        }}
      >
        <Icon
          className={`${spinning ? "animate-spin " : ""}${compact ? "h-5 w-5" : "h-[22px] w-[22px]"} shrink-0`}
        />
        {badge}
      </span>
      <span
        data-nav-label={labelFromXl && !phoneSlot ? "" : undefined}
        className={`${
          phoneSlot
            ? "block max-w-full truncate text-caption leading-none tracking-normal normal-case"
            : labelFromXl
              // TASK-3121: one row at every width above phone; the label
              // shows from 1024 px, the link's title/aria-label carry it below.
              ? "sr-only text-caption uppercase tracking-[0.08em] lg:not-sr-only"
              : "hidden text-caption uppercase tracking-[0.08em] sm:inline"
        } font-semibold`}
        style={{
          color: labelColor,
          textShadow: isActive ? `0 0 10px ${toneColors.active}55` : "none",
          transition: "color 0.2s ease, text-shadow 0.2s ease",
        }}
      >
        {label}
      </span>
    </>
  );
}

export default function AppMainNav() {
  const pathname = usePathname();
  const location = useLocation();
  const router = useRouter();
  const navigation = useNavigationQuery();
  // Repos lists the tracked repos live (TASK-2186); a DB read, no Git scan.
  const { data: trackedRepos = [] } = useQuery<TrackedRepoRef[]>({
    queryKey: ["repos", "tracked"],
    queryFn: async () => {
      const res = await fetch("/api/repos/tracked");
      if (!res.ok) return [];
      return ((await res.json()) as { repos?: TrackedRepoRef[] }).repos ?? [];
    },
    staleTime: 60_000,
  });
  const mainNavItems = useMemo(
    () => withTrackedRepoRows(resolveMainMenu(navigation.data), trackedRepos),
    [navigation.data, trackedRepos],
  );
  // One section is lit: the one whose rows own this page (TASK-2174).
  const activeSectionId = activeMainSection(pathname, mainNavItems)?.id;
  const phoneNav = useMediaQuery(PHONE_NAV_QUERY, isDrawnAsPhone);
  const favoriteLinks = useMemo(
    () => resolveNavigationFavorites(navigation.data.favorites, navigation.data),
    [navigation.data],
  );
  const { isInCall, callBot } = useVoiceCall();
  const callLive = !!useLiveCallBot();
  // Unified set of bots currently mid-turn — same shared source the bot rail
  // reads (no extra API call). Drives the badge on the Chat nav icon AND the
  // in-chat click that cycles through bots mid-turn.
  const streamingBotIds = useStreamingBotIds();
  const activeBotCount = streamingBotIds.size;
  const navPageConfig = useMemo(
    () => getNavPageConfig(pathname, navigation.data.catalog),
    [navigation.data.catalog, pathname],
  );
  const showBotUserControls = navPageConfig.botControls;
  const showBookmarkControl = navPageConfig.bookmark;
  const prefs = usePreferences();
  const { bots, invalidateBots } = useBots();
  const botOrder = useBotOrder();
  const setSelectedBot = useSetSelectedBot();
  const navigateToBot = useNavigateToBot();
  // Bot slugs in bot-rail order, so the Chat click's busy-bot cycle visits
  // bots in the same order the rail shows them (see chatNavJumpTarget).
  const railOrderedSlugs = useMemo(
    () => sortBySavedOrder(bots, botOrder).map((b) => b.slug),
    [bots, botOrder],
  );
  // Chat › Conversation › a bot (TASK-2397): the rail's live bot list, in rail order.
  const railOrderedBots = useMemo(() => sortBySavedOrder(bots, botOrder), [bots, botOrder]);
  const currentChatSlug = chatRouteBot(pathname);
  const chatBotSubmenuFor = useCallback((page: ResolvedMainMenuItem): NavSubmenu | null => chatBotSubmenu(
    page,
    railOrderedBots,
    currentChatSlug,
    (bot) => <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={null} size="sm" />,
    setSelectedBot,
  ), [railOrderedBots, currentChatSlug, setSelectedBot]);
  // TASK-3485: Chat's dropdown is the layout picker, Voice call and the review views.
  const storeSelectedBot = useAppStore((s) => s.selectedBot);
  const activeCallBot = isInCall ? callBot : null;
  // TASK-3927: the layout on screen is read from the page: any chat beside or
  // over the avatar (its own conversation, a pin, an extra pane) makes it Both.
  const workspacePane = useWorkspaceChatPane(pathname);
  const avatarSidePanes = useAvatarChatSide(pathname).panes.length;
  const avatarSheetBot = useAvatarPane((s) => s.bot);
  const avatarWide = useAvatarSplitWide();
  const splitPin = useSplitView((s) => s.pinnedBot);
  const pinnedBot = splitPin && bots.some((b) => b.slug === splitPin) ? splitPin : null;
  const chatLayout = chatLayoutOf(pathname, workspacePane.split || avatarSidePanes > 0 || !!avatarSheetBot);
  // The avatar page shows the call's bot, else a leading pinned chat's.
  const pinLeadsAvatar = isAvatarRoute(pathname) && workspacePane.split && !workspacePane.avatarOnly;
  const avatarPageBot = !isAvatarRoute(pathname) ? null : activeCallBot ?? (pinLeadsAvatar ? workspacePane.pinnedBot : null);
  const chatPanelFor = useCallback((page: ResolvedMainMenuItem, close: () => void) => {
    if (page.destinationKey !== "chat") return null;
    return (
      <ChatModesPanel
        bots={railOrderedBots}
        botSlug={currentChatSlug ?? avatarPageBot ?? (storeSelectedBot || null)}
        pathname={pathname}
        search={location.search}
        callBot={activeCallBot}
        tone={page.tone}
        avatarFor={(bot) => <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={null} size="sm" />}
        onSelectBot={(slug) => {
          setSelectedBot(slug);
          // In a text chat or on the avatar page, switching goes to that bot's address,
          // as the bot bar does; elsewhere (Home, review views) it only selects the
          // bot the modes open with.
          const mode = chatModeOf(pathname, activeCallBot, location.search);
          if (mode === "text") { close(); navigateToBot(slug as BotSlug); }
          // In a pre-call view (no call yet), switching readies the new bot's call.
          else if (mode === "call" && !activeCallBot) { close(); router.push(`/chat/${encodeURIComponent(slug)}?call=ready`); }
          else if (mode === "avatar") {
            // Beside a chat pinned to another bot, that chat steps aside for the new one.
            if (pinLeadsAvatar && !activeCallBot && slug !== pinnedBot) arrangeAvatarPage({ conversation: true, aside: true });
            navigateToBot(slug as BotSlug);
          }
        }}
        close={close}
        layout={chatLayout}
        wide={avatarWide}
        onLayout={(to: ChatLayout, bot: string | null) => {
          const move = planLayout(to, { current: chatLayout, bot, callBot: activeCallBot, pinnedBot, wide: avatarWide });
          if (!move) return;
          if (move.avatar) {
            if (!activeCallBot && move.avatar.bot && move.avatar.bot !== storeSelectedBot) setSelectedBot(move.avatar.bot);
            arrangeAvatarPage(move.avatar);
          }
          if (move.href) router.push(move.href);
        }}
      />
    );
  }, [chatLayout, avatarWide, avatarPageBot, pinLeadsAvatar, pinnedBot, railOrderedBots, currentChatSlug, storeSelectedBot, pathname, location.search, activeCallBot, setSelectedBot, navigateToBot, router]);
  const setSelectedBotStore = useAppStore((s) => s.setSelectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const setBotBarHidden = useAppStore((s) => s.setBotBarHidden);
  const [authDisplayName, setAuthDisplayName] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState<string | null>(null);
  // Signed in through the identity proxy: the server binds every request to
  // that actor, so there is nothing to switch (TASK-1337). UserGate settles
  // this before the app mounts, so it is stable for the page's lifetime.
  const authenticated = isAuthenticatedSession();
  const queryClient = useQueryClient();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userButtonRef = useRef<HTMLButtonElement>(null);
  const [userMenuPos, setUserMenuPos] = useState<{ top: number; right: number; width: number; maxWidth: number } | null>(null);
  const [pendingNavHref, setPendingNavHref] = useState<string | null>(null);
  const [hoveredNavKey, setHoveredNavKey] = useState<string | null>(null);
  const [leftHidden, setLeftHidden] = useState(false);
  const [rightHidden, setRightHidden] = useState(isDrawnAsPhone);
  const hiddenApprovalCount = usePendingApprovalCount();
  // TASK-1368: tasks only the user can unblock, counted across all rows.
  const blockedTaskCount = useBlockedTaskCount();
  const blockedBadge = <NavBadge count={blockedTaskCount} label={`${blockedTaskCount} task${blockedTaskCount === 1 ? "" : "s"} blocked on you`} />;
  // (hiddenByKeyboardRef removed — keyboard now truncates the bot rail via
  // --app-bot-rail-max instead of hiding the panel entirely)
  // Measured panel widths drive the collapse slide via animated `left` /
  // `right` instead of `transform`. We avoid `transform` on these wrappers
  // because any transform on a backdrop-filter ancestor kills the filter
  // for every glass element inside (primary/secondary nav, notification
  // capsule, bot rail). Measuring lets us slide the panel by its own
  // rendered width even though percentage positioning resolves against the viewport
  // (not the element) the way `translateX(100%)` does.
  const [leftPanelWidth, setLeftPanelWidth] = useState(0);
  const [rightPanelWidth, setRightPanelWidth] = useState(0);
  const leftPanelRef = useRef<HTMLDivElement>(null);
  const primaryNavRef = useRef<HTMLDivElement>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  // Phone: keep the current section's slot in view when the section changes;
  // --phone-nav-trailing (measured below) keeps it clear of the right controls.
  useLayoutEffect(() => {
    if (!phoneNav) return;
    const slot = primaryNavRef.current?.querySelector<HTMLElement>("[data-active-section]");
    slot?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [phoneNav, activeSectionId]);
  // The bar unmounts on Home, so the wheel listener follows the node, not the ref object.
  const setPrimaryNav = useCallback((node: HTMLDivElement | null) => {
    primaryNavRef.current = node;
    if (!node) return;
    const detach = attachWheelScrollsSideways(node);
    const stopMotion = observeMotionVisibility(node);
    const stopCallCompact = attachCallPillCompaction(node);
    // React 19 calls this cleanup instead of the callback with null, so clear the ref here too.
    return () => {
      detach();
      stopMotion();
      stopCallCompact();
      if (primaryNavRef.current === node) primaryNavRef.current = null;
    };
  }, []);
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const rightExpandHandleRef = useRef<HTMLButtonElement>(null);
  // Phone: the right controls (open panel, or the Show controls tab with its
  // approval chip) float over the bar's right end. Measure how far they cover
  // the bar so its trailing padding lets the last slot scroll fully clear.
  useLayoutEffect(() => {
    const nav = primaryNavRef.current;
    if (!phoneNav || !nav) return;
    const update = () => {
      const navRect = nav.getBoundingClientRect();
      let coverLeft = navRect.right;
      for (const el of [rightPanelRef.current, rightExpandHandleRef.current]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        // Only the part of the overlay that shares the bar's row matters.
        if (r.width > 0 && r.top < navRect.bottom && r.bottom > navRect.top && r.left < coverLeft) coverLeft = Math.max(r.left, navRect.left);
      }
      const clearance = Math.ceil(navRect.right - coverLeft) + 8;
      nav.style.setProperty("--phone-nav-trailing", `${Math.max(clearance, 40)}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(nav);
    if (rightPanelRef.current) ro.observe(rightPanelRef.current);
    if (rightExpandHandleRef.current) ro.observe(rightExpandHandleRef.current);
    // The panel slides via `right` (no resize), so re-measure when it settles.
    const panel = rightPanelRef.current;
    panel?.addEventListener("transitionend", update);
    return () => { ro.disconnect(); panel?.removeEventListener("transitionend", update); };
  }, [phoneNav, rightHidden, activeSectionId]);
  // When the mobile keyboard opens, iOS shifts the visual viewport down
  // (visualViewport.offsetTop > 0) while leaving `position:fixed; top:0`
  // elements anchored to the layout viewport — so the bot bar scrolls above
  // the visible area and only its bottom edge shows. Track offsetTop and push
  // the right panel down by that amount so the bots stay reachable.
  const [rightPanelKeyboardTop, setRightPanelKeyboardTop] = useState(0);
  // When the keyboard is open, cap the right panel height to the visual
  // viewport so it can't extend behind the keyboard and overlap the composer.
  const [rightPanelMaxHeight, setRightPanelMaxHeight] = useState<number | null>(null);

  const [favoritesSaving, setFavoritesSaving] = useState(false);
  const [favoritesError, setFavoritesError] = useState<string | null>(null);

  // List of all `entity_type=user` profiles in llm-bawt — populates the user
  // switcher in the account menu. Only fetched while the menu is open so we
  // don't waste a request on every page load. Cached for 60s afterwards.
  const { data: availableUsers = [] } = useQuery<UserProfileSummary[]>({
    queryKey: ["available-users"],
    enabled: userMenuOpen && !authenticated,
    staleTime: 60_000,
    queryFn: () => fetchUserProfiles(),
  });

  // Switching goes through the same live validator as the gate: a user that
  // was deleted since the list loaded is refused and the gate reopens.
  const handleSelectUser = useCallback(
    async (entityId: string) => {
      setUserMenuOpen(false);
      if (!entityId || entityId === selectedUser) return;
      try {        const profile = await selectUserById(entityId);
        if (!profile) requireUserSelection();
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Couldn't switch users", {
          title: "Switch user",
          dedupeKey: "switch-user-failed",
        });
      }
    },
    [selectedUser],
  );

  // Identity details for the account menu. Who the app acts as is owned by
  // UserGate + src/lib/selectedUser.ts; this only labels the menu.
  const fetchAuthUser = useEffectEvent(async () => {
    try {
      // TASK-3197: SignInGate's load probe already read this; reuse it.
      let data: Record<string, unknown> | null = peekBootAuth();
      if (!data) {
        const res = await fetch("/api/chat/auth");
        if (!res.ok) return;
        data = await res.json();
      }
      if (!data) return;
      const displayName = typeof data.display_name === "string" ? data.display_name.trim() : "";
      const email = typeof data.email === "string" ? data.email : null;
      if (displayName) setAuthDisplayName(displayName);
      if (email) setAuthEmail(email);
    } catch {
      // noop
    }
  });
  useEffect(() => {
    queueMicrotask(() => void fetchAuthUser());
  }, []);


  useEffect(() => {
    const onBotsUpdated = () => invalidateBots();
    window.addEventListener("app:bots-updated", onBotsUpdated);
    return () => window.removeEventListener("app:bots-updated", onBotsUpdated);
  }, [invalidateBots]);


  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (userButtonRef.current?.contains(target)) return;
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;

    const updatePosition = (event?: Event) => {
      if (!userButtonRef.current) return;
      // Scrolling the menu itself doesn't move the button it hangs from.
      if (event?.target instanceof Node && userMenuRef.current?.contains(event.target)) return;
      const rect = userButtonRef.current.getBoundingClientRect();
      const menuWidth = 220;
      // Anchor the menu's right edge to the avatar: its content is wider than
      // menuWidth, so a left anchor pushed it past the viewport edge.
      const viewportWidth = document.documentElement.clientWidth;
      const right = Math.max(8, viewportWidth - rect.right);
      setUserMenuPos({
        top: rect.bottom + 8,
        right,
        width: Math.max(rect.width, menuWidth),
        maxWidth: viewportWidth - right - 8,
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [userMenuOpen]);

  // ── Right panel: restore persisted visibility (mobile defaults collapsed) ──
  // The bot rail is a fixed overlay at every width now (its width reservation is
  // retired — see globals.css). On phones an always-open rail overlays and clips
  // edge-to-edge cards, so narrow viewports default to the reopen handle, giving
  // content the full width; tap the handle to slide the rail open. An explicit
  // user choice saved in this browser always wins over this default.
  // Persisted user preference (mobile defaults collapsed when unset). This is
  // the "default" the panel returns to when no page override applies.
  const computeDefaultRightHidden = useCallback(() => {
    if (typeof window === "undefined") return false;
    const stored = readDevicePreference(DEVICE_PREF_KEYS.rightPanelHidden);
    if (stored === "true") return true;
    if (stored === null && window.matchMedia("(max-width: 767px)").matches) return true;
    return false;
  }, []);

  // Single shared auto-hide control. Reads page config and reacts to the
  // auto-hide flag flipping as the user navigates between pages:
  //   • entering an auto-hide page  → collapse the bot bar (not persisted)
  //   • leaving an auto-hide page   → restore the user's persisted preference
  //   • first mount                 → apply page config, else persisted default
  // Staying within the same auto-hide scope does nothing, so the user can still
  // reopen the bar while browsing that page.
  const prevAutoHideRef = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const auto = navPageConfig.autoHideBotBar;
    const prev = prevAutoHideRef.current;
    prevAutoHideRef.current = auto;
    if (prev === null) {
      // Initial mount: honor page config, else the persisted default.
      queueMicrotask(() => setRightHidden(auto || computeDefaultRightHidden()));
    } else if (auto && !prev) {
      queueMicrotask(() => setRightHidden(true));
    } else if (!auto && prev) {
      queueMicrotask(() => setRightHidden(computeDefaultRightHidden()));
    }
  }, [navPageConfig.autoHideBotBar, computeDefaultRightHidden]);

  // TASK-3412: the avatar view's More room folds both menus (not persisted)
  // and turning it off puts back what it folded. The menu tabs still reopen
  // either menu meanwhile. Diffed during render, like the pathname reset below.
  const moreRoom = useMoreRoom((s) => s.active);
  const [prevMoreRoom, setPrevMoreRoom] = useState(moreRoom);
  const [beforeMoreRoom, setBeforeMoreRoom] = useState<{ left: boolean; right: boolean } | null>(null);
  if (prevMoreRoom !== moreRoom) {
    setPrevMoreRoom(moreRoom);
    if (moreRoom) {
      setBeforeMoreRoom({ left: leftHidden, right: rightHidden });
      setLeftHidden(true);
      setRightHidden(true);
    } else if (beforeMoreRoom) {
      setLeftHidden(beforeMoreRoom.left);
      setRightHidden(beforeMoreRoom.right);
      setBeforeMoreRoom(null);
    }
  }

  // Sync rightHidden → app store so other components (Composer) can react.
  useEffect(() => { setBotBarHidden(rightHidden); }, [rightHidden, setBotBarHidden]);

  // TASK-3580: publish the folded menus on <html> so overlays pinned under the
  // menu (the avatar toolbar) can move up to the top edge while it is folded,
  // keeping clear of the reopen tabs (see --app-nav-cover in globals.css).
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-primary-nav-hidden", leftHidden);
    root.toggleAttribute("data-bot-rail-hidden", rightHidden);
    return () => {
      root.removeAttribute("data-primary-nav-hidden");
      root.removeAttribute("data-bot-rail-hidden");
    };
  }, [leftHidden, rightHidden]);

  // Dismiss right panel on touch outside (mobile) — disabled along with
  // auto-collapse so the panel stays put.
  // useEffect(() => {
  //   if (typeof window === "undefined") return;
  //   const handler = (e: TouchEvent) => {
  //     if (window.innerWidth >= 768) return;
  //     const target = e.target as Node;
  //     if (!rightHidden && rightPanelRef.current && !rightPanelRef.current.contains(target)) {
  //       setRightHidden(true);
  //     }
  //   };
  //   document.addEventListener("touchstart", handler, { passive: true });
  //   return () => document.removeEventListener("touchstart", handler);
  // }, [rightHidden]);

  // Reset menu state when pathname changes. Diff during render so we don't
  // fire react-hooks/set-state-in-effect.
  const [prevPathnameForMenus, setPrevPathnameForMenus] = useState(pathname);
  if (prevPathnameForMenus !== pathname) {
    setPrevPathnameForMenus(pathname);
    setUserMenuOpen(false);
  }

  // Clear pending nav href when we land on the target route. Previously used
  // a diff-during-render pattern guarded by a `prevNavCheck` state — this was
  // fragile because the guard only ran the inner clear-check when *either*
  // pathname or pendingNavHref changed in the same render cycle. If Next's
  // router updated pathname in a render where pendingNavHref was already
  // settled (or vice versa), the guard could swallow the change and the nav
  // icon's spinning Loader2 would stick on forever.
  //
  // Switched to a plain useEffect that re-checks every time pathname or
  // pendingNavHref changes — simpler, no race. Plus a 6-second safety
  // timeout so a stale pendingNavHref can't outlive any reasonable
  // navigation (server redirect chains, slow first-load compile, etc.).
  useEffect(() => {
    if (!pendingNavHref) return;
    const timeout = setTimeout(
      () => setPendingNavHref(null),
      isActivePath(pathname, pendingNavHref) ? 0 : 6000,
    );
    return () => clearTimeout(timeout);
  }, [pathname, pendingNavHref]);

  // NOTE: We deliberately do NOT proactively prefetch every nav route here.
  // Each `router.prefetch` injects `<link rel="preload" as="style">` tags for
  // the target route's layout-chain CSS. When the user stays on the current
  // page (e.g. /chat) those CSS files are never "used", and Chrome emits a
  // steady stream of "preloaded but not used within a few seconds" warnings.
  // Next.js' built-in viewport-based prefetching on visible <Link> components
  // covers the realistic next-click case without the noise. See
  // https://github.com/vercel/next.js/issues/51524 for context.

  // The nav renders on every page, home included (TASK-2962), so the
  // measurement effects below attach on mount.
  const navRendered = true;

  useLayoutEffect(() => {
    const panel = primaryNavRef.current;
    const bar = topBarRef.current;
    if (!panel || !bar) return;
    const setHeight = () => {
      // Preserve subpixel height so the sidebar outline meets the primary
      // border exactly, including browser zoom and fractional font sizing.
      // --app-top-bar-height is the bar itself (the header capsule matches it);
      // --app-nav-height adds the in-flow call row under it (TASK-3047) so
      // every page starts below both.
      const root = document.documentElement.style;
      root.setProperty("--app-top-bar-height", `${panel.getBoundingClientRect().height}px`);
      root.setProperty("--app-nav-height", `${bar.getBoundingClientRect().height}px`);
    };
    setHeight(); // synchronous initial measurement before first paint
    const ro = new ResizeObserver(setHeight);
    ro.observe(panel);
    ro.observe(bar);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty("--app-nav-height");
      document.documentElement.style.removeProperty("--app-top-bar-height");
    };
  }, [navRendered]);

  // ── Measure LEFT panel width → drives non-transform collapse slide ──
  useLayoutEffect(() => {
    const panel = leftPanelRef.current;
    if (!panel) return;
    const measure = () => {
      setLeftPanelWidth(Math.round(panel.getBoundingClientRect().width));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    return () => ro.disconnect();
  }, [navRendered]);

  // TASK-3151: publish the rail's width app-wide so page overlays pinned to the
  // top-right (avatar toolbar) can keep their controls clear of it.
  // --app-bot-rail-width is the open rail, which runs down the page's side.
  // --app-bot-row-clear is what a row right under the top bar (second menu,
  // jobs, call, avatar toolbar) leaves free: the open rail or, minimized, the
  // strip. Beside a menu the strip's share is fixed, so no button moves as
  // bots start and stop (TASK-3882).
  const stripMinimized = useBotStrip((s) => s.minimized);
  const stripBesideMenu = useBotStrip((s) => botStripNeighbour(s) === "menu");
  const stripRoom = useBotStripRoom();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const rail = rightHidden ? null : rightPanelRef.current?.querySelector<HTMLElement>("[data-app-bot-rail]");
    root.toggleAttribute("data-bot-strip", !!rail && stripMinimized);
    const clear = () => {
      root.removeAttribute("data-bot-strip");
      root.style.removeProperty("--app-bot-rail-width");
      root.style.removeProperty("--app-bot-row-clear");
    };
    if (!rail) { clear(); return; }
    const measure = () => {
      const width = `${Math.ceil(rail.getBoundingClientRect().width)}px`;
      root.style.setProperty("--app-bot-rail-width", stripMinimized ? "0px" : width);
      root.style.setProperty("--app-bot-row-clear", stripMinimized && stripBesideMenu ? `${stripRoom}px` : width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(rail);
    return () => { ro.disconnect(); clear(); };
  }, [rightHidden, showBotUserControls, navRendered, stripMinimized, stripBesideMenu, stripRoom]);

  // Keep enough room for the dominant right-hand rail. Measuring avoids a
  // hard-coded max-width adjustment as the controls change width.
  useLayoutEffect(() => {
    const panel = rightPanelRef.current;
    if (!panel) {
      setRightPanelWidth(0);
      return;
    }
    const measure = () => setRightPanelWidth(Math.round(panel.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    return () => ro.disconnect();
  }, [showBotUserControls, navRendered]);


  // ── SINGLE SOURCE OF TRUTH for the bot rail's keyboard-aware bounds. ──
  // This panel (and the FloatingBotList rail inside it) is global furniture
  // mounted on every route, so its keyboard handling MUST live here — not in
  // the chat module, which only mounts on /chat. Previously the rail height
  // cap was computed in BOTH this file and chat's useKeyboardInset.ts with the
  // same `innerHeight - vv.height - vv.offsetTop` formula; they drifted and the
  // rail kept overlapping the keyboard on non-chat pages (the "fixed 10 times"
  // regression). One owner now. The rail TRUNCATES via --app-bot-rail-max
  // rather than hiding; "squashed but visible" is the intended UX.
  //
  // iOS scrolls top:0 fixed elements out of view when the keyboard opens, so we
  // also pin `top` to visualViewport.offsetTop to ride the bar back down.
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const KEYBOARD_THRESHOLD = 100;
    // Header capsule (search / bell / user) sits above the rail inside this panel.
    const RIGHT_PANEL_HEADER_PX = 50;
    const BOT_RAIL_CLEARANCE_PX = 16;
    const update = () => {
      const visibleHeight = Math.round(vv.height);
      // Chat composer (bottom stack) — present only on /chat; 0 elsewhere.
      const stack = document.querySelector<HTMLElement>("[data-chat-bottom-stack='true']");
      const bottomStackHeight = stack ? Math.round(stack.getBoundingClientRect().height) : 0;

      // PRIMARY FIX — threshold-free. Bind the rail's scroll-strip cap DIRECTLY
      // to the live visualViewport height. visualViewport.height shrinks on its
      // own when the iOS keyboard opens, so the rail shrinks automatically and
      // grows back when it closes — with NO "is the keyboard open?" detection.
      // Every previous attempt gated this on `innerHeight - vv.height > 100`,
      // which never tripped on the target device, so the rail never shrank.
      // The CSS clamps this against the normal dvh cap, so the rail only ever
      // gets SMALLER than its usual size, never taller.
      const railMax = Math.max(
        96,
        visibleHeight - bottomStackHeight - RIGHT_PANEL_HEADER_PX - BOT_RAIL_CLEARANCE_PX,
      );
      // On the strip, not <html>: a root variable restyles the whole page, and
      // this runs whenever a bot starts or the composer grows (TASK-3863).
      const value = `${railMax}px`;
      for (const strip of document.querySelectorAll<HTMLElement>(".bot-rail-scroll")) {
        if (strip.style.getPropertyValue("--app-bot-rail-max") !== value) strip.style.setProperty("--app-bot-rail-max", value);
      }

      // Secondary: ride the fixed panel down with the viewport and hard-clip it
      // only when the keyboard is clearly open. Gated so overflow:hidden doesn't
      // clip avatar hover/quick-chat popovers in the normal (no-keyboard) state.
      const keyboardH = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      if (keyboardH > KEYBOARD_THRESHOLD) {
        setRightPanelKeyboardTop(Math.max(0, Math.round(vv.offsetTop)));
        setRightPanelMaxHeight(Math.max(120, visibleHeight - bottomStackHeight - BOT_RAIL_CLEARANCE_PX));
      } else {
        setRightPanelKeyboardTop(0);
        setRightPanelMaxHeight(null);
      }
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    // TASK-2889: the composer stack grows and shrinks on its own (turn changes,
    // navigator bar, menus). Without browser-chrome resizes, as in device full
    // screen, nothing else would re-run this and a stale tall stack kept the
    // rail capped mid-screen.
    window.addEventListener("resize", update);
    window.addEventListener(BOT_RAIL_BOUNDS_EVENT, update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener(BOT_RAIL_BOUNDS_EVENT, update);
    };
  }, []);

  // Chat doesn't reserve the bot rail's width (its content is centred and
  // drag-resizable): `--app-right-panel-width` is pinned to 0 in globals.css.
  // Dashboard pages do, through `--app-bot-rail-width` above.
  const accountLabel =
    authDisplayName?.trim() ||
    authEmail?.split("@")[0]?.trim() ||
    selectedUser.trim() ||
    "Account";
  const accountInitial = accountLabel.charAt(0).toUpperCase() || "A";

  // Every favorite gets a small icon at the end of the bar, including pages
  // that are also in a section dropdown (TASK-2497 reverses TASK-2178 choice E).
  const inlineFavoriteLinks = favoriteLinks.slice(0, INLINE_FAVORITES_MAX);
  const currentFavoriteHref = normalizeSiteHref(`${pathname}${location.search}${location.hash}`) ?? "/";
  const currentFavoriteTarget = targetFromHref(currentFavoriteHref, navigation.data.catalog);
  const currentFavoriteLabel = favoriteLinks.find((link) => currentFavoriteTarget && navigationTargetIdentity(link.target) === navigationTargetIdentity(currentFavoriteTarget))?.label
    ?? (currentFavoriteTarget ? resolveNavigationTarget(currentFavoriteTarget, navigation.data)?.label : undefined) ?? "Page";
  const isCurrentPageFavorite = currentFavoriteTarget !== null && navigation.data.favorites.some((item) => navigationTargetIdentity(item.target) === navigationTargetIdentity(currentFavoriteTarget));


  const saveFavorites = useCallback(async (favorites: NavigationFavorite[]) => {
    const previous = queryClient.getQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY);
    queryClient.setQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY, (current) =>
      current ? { ...current, favorites } : current
    );
    setFavoritesSaving(true);
    setFavoritesError(null);
    try {
      queryClient.setQueryData(NAVIGATION_QUERY_KEY, await saveNavigationFavorites({ favorites }));
    } catch (err) {
      if (previous) queryClient.setQueryData(NAVIGATION_QUERY_KEY, previous);
      setFavoritesError(err instanceof Error ? err.message : "Failed to save favorites.");
    } finally {
      setFavoritesSaving(false);
    }
  }, [queryClient]);

  const toggleCurrentPageFavorite = () => {
    if (!currentFavoriteTarget) {
      setFavoritesError("This page cannot be favorited.");
      return;
    }
    if (!isCurrentPageFavorite && navigation.data.favorites.length >= 10) {
      setFavoritesError("Favorites are limited to 10 links.");
      return;
    }
    void saveFavorites(toggleNavigationFavorite(navigation.data.favorites, currentFavoriteTarget));
  };

  const openUserMenuRoute = useCallback((href: string) => {
    setUserMenuOpen(false);
    router.push(href);
  }, [router]);

  const [isFullscreen, toggleFullscreen] = useDeviceFullscreen();
  const canFullscreen = useFullscreenSupported();
  const [liteMode, setLiteMode] = useLiteMode();
  const [botMessages, setBotMessages] = useBotMessages();

  const openDebugPanel = useDebugLogStore((s) => s.setPanelOpen);
  const handleOpenDebug = useCallback(() => {
    setUserMenuOpen(false);
    openDebugPanel(true);
  }, [openDebugPanel]);
  const handleOpenEvents = useCallback(() => {
    setUserMenuOpen(false);
    window.dispatchEvent(new Event("app:open-event-log"));
  }, []);

  const handleLogout = useCallback(() => {
    setUserMenuOpen(false);

    const proxied = isAuthenticatedSession();
    prefs.remove(ACCOUNT_PREF_KEYS.selectedBot);
    const forgetUser = () => {
      clearSelection();
      setSelectedBotStore("");
      setAuthDisplayName(null);
      setAuthEmail(null);
    };

    const homeUrl = `${window.location.origin}/`;
    // BawtHub's own sign-in (TASK-1467): end the session, back to sign-in.
    if (sessionsEnabled()) {
      forgetUser();
      // A failed sign-out leaves the session alive; reloading would just show
      // the app again, so report it and stay put.
      void signOut().then(
        () => window.location.assign(homeUrl),
        (err) => notify.error(err instanceof Error ? err.message : "Couldn't sign out"),
      );
      return;
    }
    // Notifications belong to this user, so they go while the server still knows who it is.
    const letGo = dropDeviceSubscription().catch(() => undefined).then(forgetUser);
    // No sign-in on this install: the user was picked, so the page reopens on the picker.
    if (!proxied) {
      void letGo.then(() => window.location.assign(homeUrl));
      return;
    }
    const hostParts = window.location.hostname.split(".");
    const authHostname =
      hostParts.length >= 2
        ? ["auth", ...hostParts.slice(1)].join(".")
        : window.location.hostname;
    const oauthBase = `${window.location.protocol}//${authHostname}`;
    void letGo.then(() => window.location.assign(`${oauthBase}/oauth2/sign_out?rd=${encodeURIComponent(homeUrl)}`));
  }, [prefs, setSelectedBotStore]);

  const renderNavLink = (
    item: NavItem,
    options?: {
      compact?: boolean;
      iconOnlyBelowXl?: boolean;
    }
  ) => {
    const compact = options?.compact ?? false;
    const iconOnlyBelowXl = options?.iconOnlyBelowXl ?? false;
    const active = mainNavItems.some((entry) => entry.id === item.id)
      ? item.id === activeSectionId
      : isMainMenuItemActive(pathname, item);
    const ItemIcon = navigationIconFor(item.icon);
    // Chat "on" state — bots are mid-turn: a static red glow (TASK-1355).
    const chatState = item.destinationKey === "chat" ? chatNavBusyState(item.label, activeBotCount) : null;
    const isPending = pendingNavHref === item.shortcutHref;
    // Phone slots share the bar with More: up to 56 px each, label truncated to fit.
    const sizingClass = compact
      ? "gap-1.5 px-2 py-1.5"
      : phoneNav
        ? PHONE_SLOT_CLASS
        : iconOnlyBelowXl
        ? "gap-2 px-2.5 py-1.5 lg:px-3"
        : "gap-2 px-3 py-1.5";

    const renderLink = (menuOpen = false) => (
      <Link
        key={item.id}
        href={item.shortcutHref}
        prefetch={false}
        onClick={(event) => {
          if (pendingNavHref && !isPending) {
            event.preventDefault();
            return;
          }
          // From another page, Chat follows its plain link back to the chat
          // you left. Already in chat, it cycles through bots mid-turn.
          const jumpSlug = item.destinationKey === "chat" && item.shortcutHref === item.href
            ? chatNavJumpTarget(pathname, railOrderedSlugs, streamingBotIds)
            : null;
          if (jumpSlug) {
            event.preventDefault();
            setSelectedBot(jumpSlug);
            router.push(`/chat/${encodeURIComponent(jumpSlug)}`);
            return;
          }
          if (!active) {
            setPendingNavHref(item.shortcutHref);
          }
        }}
        onMouseEnter={() => setHoveredNavKey(item.href)}
        onMouseLeave={() => setHoveredNavKey((c) => (c === item.href ? null : c))}
        onFocus={() => setHoveredNavKey(item.href)}
        onBlur={() => setHoveredNavKey((c) => (c === item.href ? null : c))}
        className={`${secondaryNavPillClass(active, item.tone)} shrink-0 ${sizingClass} ${isPending ? "cursor-progress" : ""}`}
        data-active={active}
        data-busy={chatState?.busy ? "true" : undefined}
        aria-label={chatState?.linkLabel ?? item.label}
        title={chatState?.linkLabel ?? item.label}
      >
        <NavIcon
          icon={isPending ? Loader2 : ItemIcon}
          isActive={active}
          isHovered={hoveredNavKey === item.href || isPending || menuOpen}
          label={item.label}
          tone={item.tone}
          compact={compact}
          labelFromXl={iconOnlyBelowXl}
          phoneSlot={phoneNav && !compact}
          spinning={isPending}
          badge={
            chatState ? <NavBadge count={activeBotCount} label={chatState.countLabel} />
              : item.id === "main-tasks" ? blockedBadge
              : item.destinationKey === "home" ? <DevSurfaceBadge /> : null
          }
        />
        {item.destinationKey === "chat" && isInCall && !active && (
          <span className="relative flex h-2 w-2 -ml-1">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
          </span>
        )}
      </Link>
    );

    // Sections with pages open a hover dropdown (TASK-2178); the pill is unchanged.
    if (!compact && item.children.some((child) => child.kind === "LINK" || child.children.length > 0)) {
      return <NavSectionMenu key={item.id} item={item} renderLink={renderLink} submenuFor={chatBotSubmenuFor} panelFor={chatPanelFor} fill={phoneNav} />;
    }
    return renderLink(false);
  };

  // A top-level group (TASK-1356): same pill as a link, opening its pages.
  // The visible label stays the group name to keep the bar compact; the
  // trigger's accessible name and title carry "Group · Page".
  const renderNavGroup = (group: ResolvedMainMenuGroup) => {
    const GroupIcon = navigationIconFor(group.icon);
    const hoverKey = `group:${group.id}`;
    return (
      <span
        key={group.id}
        className={phoneNav ? "flex w-full min-w-0" : "inline-flex shrink-0"}
        onMouseEnter={() => setHoveredNavKey(hoverKey)}
        onMouseLeave={() => setHoveredNavKey((c) => (c === hoverKey ? null : c))}
      >
        <NavGroupMenu
          group={group}
          triggerClassName={({ activeMember, open }) =>
            `${secondaryNavPillClass(Boolean(activeMember) || open, group.tone)} cursor-pointer ${phoneNav
              ? `w-full ${PHONE_SLOT_CLASS}`
              : "shrink-0 gap-2 px-2.5 py-1.5 lg:px-3"}`}
          renderTrigger={({ activeMember, open }) => (
            <NavIcon
              icon={GroupIcon}
              isActive={Boolean(activeMember)}
              isHovered={open || hoveredNavKey === hoverKey}
              label={group.label}
              tone={group.tone}
              labelFromXl
              phoneSlot={phoneNav}
                  badge={group.id === "main-tasks" ? blockedBadge : null}
            />
          )}
        />
      </span>
    );
  };

  // Bot dropdown removed — bot selection now lives in FloatingBotList
  // const botControl = showBotUserControls ? ( ... ) : null;

  const userControl = showBotUserControls ? (
    <div className="relative inline-flex flex-shrink-0 items-center justify-center">
      <button
        ref={userButtonRef}
        type="button"
        onClick={() => setUserMenuOpen((open) => !open)}
        className="inline-flex cursor-pointer items-center rounded-lg p-0.5"
        style={{
          background: "linear-gradient(135deg, rgba(244,114,182,0.14), rgba(168,85,247,0.08))",
          boxShadow: "inset 0 0 0 1px rgba(244,114,182,0.12)",
          transition: "all 0.25s ease",
        }}
      >
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-caption font-semibold"
          style={{
            color: "#fbcfe8",
            background: "radial-gradient(circle at 30% 30%, rgba(244,114,182,0.45), rgba(168,85,247,0.22) 58%, rgba(17,24,39,0.24) 100%)",
            boxShadow: "0 0 12px rgba(244,114,182,0.2)",
          }}
        >
          {accountInitial}
        </span>
      </button>
      {userMenuOpen && userMenuPos && typeof document !== "undefined"
        ? createPortal(
          <div
            ref={userMenuRef}
            className="fixed z-[9996] overflow-y-auto overscroll-contain rounded-xl border border-cyan-200/20 p-1.5 text-caption text-white/85 shadow-xl backdrop-blur-xl"
            style={{
              top: `${userMenuPos.top}px`,
              right: `${userMenuPos.right}px`,
              minWidth: `${userMenuPos.width}px`,
              maxWidth: `${userMenuPos.maxWidth}px`,
              // Ends on screen in a short window (a phone on its side); the rest scrolls.
              maxHeight: `calc(100dvh - ${userMenuPos.top + 8}px - env(safe-area-inset-bottom, 0px))`,
              background:
                "radial-gradient(120% 180% at 20% 0%, rgba(244,114,182,0.08), transparent 36%), radial-gradient(95% 130% at 82% 100%, rgba(0,240,255,0.05), transparent 42%), linear-gradient(180deg, rgba(5,5,15,0.96) 0%, rgba(16,8,42,0.86) 100%)",
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px rgba(15,23,42,0.64), 0 16px 36px rgba(2,6,23,0.52)",
            }}
          >
            <div className="rounded-xl border border-white/8 px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-caption font-semibold"
                  style={{
                    color: "#fbcfe8",
                    background: "radial-gradient(circle at 30% 30%, rgba(244,114,182,0.45), rgba(168,85,247,0.22) 58%, rgba(17,24,39,0.24) 100%)",
                  }}
                >
                  {accountInitial}
                </span>
                <div className="min-w-0">
                  <div className="text-caption font-semibold uppercase tracking-[0.12em] text-white/42">Signed In</div>
                  <div className="truncate text-label font-medium text-white/92">{accountLabel}</div>
                </div>
              </div>
              <div className="mt-2 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">User ID</div>
              <div className="mt-0.5 truncate text-caption text-white/78">{selectedUser || "Unknown"}</div>
            </div>
            {authEmail ? (
              <>
                <div className="mt-2 px-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">Email</div>
                <div className="mt-0.5 px-1 truncate text-caption text-white/78">{authEmail}</div>
              </>
            ) : null}
            {!authenticated && availableUsers.length > 0 ? (
              <div className="mt-2.5 border-t border-white/10 pt-1.5">
                <div className="px-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">
                  Switch User
                </div>
                <div className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto pr-0.5">
                  {availableUsers.map((profile) => {
                    const isActive = profile.id === selectedUser;
                    const initial = profile.displayName.slice(0, 1).toUpperCase();
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        onClick={() => void handleSelectUser(profile.id)}
                        className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-all ${
                          isActive
                            ? "border-cyan-300/30 bg-cyan-500/[0.08] text-white"
                            : "border-transparent text-white/80 hover:border-white/10 hover:bg-white/[0.04] hover:text-white"
                        }`}
                      >
                        <span
                          className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-caption font-semibold"
                          style={{
                            color: isActive ? "#a5f3fc" : "#cbd5f5",
                            background: isActive
                              ? "radial-gradient(circle at 30% 30%, rgba(34,211,238,0.45), rgba(99,102,241,0.22) 60%, rgba(17,24,39,0.24) 100%)"
                              : "radial-gradient(circle at 30% 30%, rgba(148,163,184,0.32), rgba(71,85,105,0.18) 58%, rgba(17,24,39,0.24) 100%)",
                          }}
                        >
                          {initial}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-label font-medium">
                            {profile.displayName}
                          </span>
                          <span className="block truncate text-caption text-white/50">
                            {profile.id}
                            {profile.email ? ` · ${profile.email}` : ""}
                          </span>
                        </span>
                        {isActive ? (
                          <span className="text-caption font-semibold uppercase tracking-[0.12em] text-cyan-200/80">
                            Active
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="mt-2.5 flex flex-col gap-1 border-t border-white/10 pt-1.5">
              <button
                type="button"
                onClick={() => openUserMenuRoute(PROFILE_DESTINATION_HREF)}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <UserCircle2 className="h-4 w-4 text-rose-200/80" />
                <span>Profile</span>
              </button>
              <button
                type="button"
                onClick={() => openUserMenuRoute(SYSTEM_DESTINATION_HREF)}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <Settings2 className="h-4 w-4 text-cyan-200/80" />
                <span>System</span>
              </button>
              {canFullscreen ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={isFullscreen}
                  onClick={toggleFullscreen}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
                >
                  <Maximize2 className="h-4 w-4 text-emerald-200/80" />
                  <span className="flex-1">Full screen</span>
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${isFullscreen ? "border-emerald-300/60 bg-emerald-400/70" : "border-white/15 bg-white/10"}`}
                  >
                    <span
                      className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${isFullscreen ? "translate-x-[18px]" : "translate-x-0.5"}`}
                    />
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                role="switch"
                aria-checked={liteMode}
                onClick={() => setLiteMode(!liteMode)}
                title="Stream live replies only for the chats on screen. Other bots keep busy and unread dots and approval prompts."
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <Feather className="h-4 w-4 text-emerald-200/80" />
                <span className="flex-1">Lite mode</span>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${liteMode ? "border-emerald-300/60 bg-emerald-400/70" : "border-white/15 bg-white/10"}`}
                >
                  <span
                    className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${liteMode ? "translate-x-[18px]" : "translate-x-0.5"}`}
                  />
                </span>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={botMessages}
                onClick={() => setBotMessages(!botMessages)}
                title="Show messages between bots over the top bar. Off by itself while an avatar is on screen. They stay in Events either way."
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <MessagesSquare className="h-4 w-4 text-emerald-200/80" />
                <span className="flex-1">Bot messages</span>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${botMessages ? "border-emerald-300/60 bg-emerald-400/70" : "border-white/15 bg-white/10"}`}
                >
                  <span
                    className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${botMessages ? "translate-x-[18px]" : "translate-x-0.5"}`}
                  />
                </span>
              </button>
              <button
                type="button"
                onClick={handleOpenEvents}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <List className="h-4 w-4 text-sky-200/80" />
                <span>Events</span>
              </button>
              <button
                type="button"
                onClick={handleOpenDebug}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <Bug className="h-4 w-4 text-rose-200/80" />
                <span>Debug</span>
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-rose-100/90 transition-all hover:border-rose-300/10 hover:bg-rose-400/[0.05] hover:text-rose-50"
              >
                <LogOut className="h-4 w-4 text-rose-300/85" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>,
          document.body
        ) : null}
    </div>
  ) : null;

  const bookmarkControl = (
    <button
      type="button"
      onClick={toggleCurrentPageFavorite}
      disabled={favoritesSaving}
      aria-label={isCurrentPageFavorite ? "Remove page from favorites" : "Add page to favorites"}
      className={`inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-all ${
        isCurrentPageFavorite
          ? "bg-amber-300/[0.1] text-amber-200 hover:bg-amber-300/[0.15]"
          : "text-white/25 hover:text-white/60 hover:bg-white/10"
      } disabled:cursor-not-allowed disabled:opacity-60`}
      title={
        favoritesError
          ? favoritesError
          : (isCurrentPageFavorite
            ? `Remove ${currentFavoriteLabel} from favorites`
            : `Add ${currentFavoriteLabel} to favorites`)
      }
    >
      {isCurrentPageFavorite ? (
        <BookmarkCheck className="h-3 w-3" />
      ) : (
        <Bookmark className="h-3 w-3" />
      )}
    </button>
  );

  const hasContextControls = showBotUserControls;

  // Small icon-only favorite link; the label shows beside it on wide desktop only.
  const renderFavoriteIcon = (link: (typeof inlineFavoriteLinks)[number], phone: boolean) => {
    const favActive = navigationTargetMatchesHref(link.target, currentFavoriteHref, navigation.data);
    const FavIcon = navigationIconFor(link.icon);
    const tc = FAV_TONE_COLORS[link.tone];
    return (
      <Link
        key={link.id}
        href={link.href}
        prefetch={false}
        className={`group relative inline-flex shrink-0 items-center justify-center gap-1 rounded-lg text-caption tracking-wide transition-all ${
          phone ? "h-11 w-9" : "px-1.5 py-1"
        } ${favActive ? tc.active : tc.inactive}`}
        title={link.label}
        aria-label={phone ? link.label : undefined}
        aria-current={favActive ? "page" : undefined}
        data-nav-favorite=""
      >
        <span style={{ opacity: favActive ? 1 : 0.75 }}>
          <FavIcon className={phone ? "h-4 w-4" : "h-3.5 w-3.5"} />
        </span>
        {phone ? null : <span data-nav-label="" className="hidden lg:inline">{link.label}</span>}
      </Link>
    );
  };

  // Sidebar hide handle: slim column (44px tall for touch). System health lives
  // in the notification bell, so the header keeps room for this handle.
  const rightPanelHideHandleClass = [
    "transition-opacity duration-150",
    "flex w-6 min-h-[44px] sm:min-h-[28px] flex-shrink-0 cursor-pointer items-center justify-center",
    "text-white/50 hover:text-white/85 active:text-white/95",
    "opacity-100 md:opacity-0 md:group-hover:opacity-100",
  ].join(" ");

  // The call pill and words keep clear of the "Show controls" handle.
  const callControlsHandle = hasContextControls && rightHidden ? (hiddenApprovalCount > 0 ? "chip" : "slim") : undefined;

  return (
    <>
      {/* ── Primary menu: docked to the current route pane's left edge ── */}
      <div
        ref={leftPanelRef}
        data-app-primary-nav=""
        className="app-primary-nav-dock pointer-events-none fixed top-0 z-[95] flex max-w-screen items-stretch group"
        style={{
          // Animated `left` instead of `transform: translateX(...)`. Using
          // transform on this wrapper would create a stacking context that
          // kills backdrop-filter on every glass descendant (primary nav,
          // secondary nav portal).
          //
          // WorkspaceSplitLayout publishes the route pane's live left edge.
          // ResizeObserver updates it while the divider is dragged, keeping
          // this global nav attached to that pane rather than the viewport.
          left: leftHidden
            ? `calc(var(--workspace-route-pane-left, 0px) - ${Math.max(leftPanelWidth, 1)}px)`
            : "var(--workspace-route-pane-left, 0px)",
          "--app-right-panel-width": `${rightHidden ? 0 : rightPanelWidth}px`,
          transition: "left var(--workspace-nav-dock-duration, 0s) cubic-bezier(0.4, 0, 0.2, 1)",
        } as CSSProperties}
      >
        <div className="@container/topbar flex min-w-0 flex-1 flex-col">
        <div ref={topBarRef} className="relative flex min-w-0 flex-col">
        {/* Nav capsule — flush with the route pane's edges, square at both
            ends, so it runs into the screen (or the right panel) on the right
            as it does on the left. */}
        <div ref={setPrimaryNav} data-phone-nav={phoneNav || undefined} className={`app-primary-nav pointer-events-auto app-top-nav-capsule-glass relative flex items-center border-b border-cyan-200/20 p-1.5 max-sm:pt-0.5 max-sm:pb-px overflow-x-auto max-sm:[scroll-padding-right:var(--phone-nav-trailing,40px)] scrollbar-hide touch-pan-x overscroll-x-contain`}>
          {phoneNav ? (
            // Section slots and More, swiped sideways; the right edge stays clear for the controls tab.
            <div
              data-app-nav-links=""
              className="relative flex min-w-max items-center gap-0.5"
              style={{ paddingLeft: "env(safe-area-inset-left, 0px)", paddingRight: "var(--phone-nav-trailing, 40px)" }}
            >
              {mainNavItems.map((entry) => (
                <span key={entry.id} className={PHONE_SLOT_CELL} data-active-section={entry.id === activeSectionId || undefined}>
                  {entry.kind === "GROUP" ? renderNavGroup(entry) : renderNavLink(entry, { iconOnlyBelowXl: true })}
                </span>
              ))}
              {inlineFavoriteLinks.length > 0 ? <div className="mx-0.5 h-6 w-px shrink-0 bg-white/10" /> : null}
              {inlineFavoriteLinks.map((link) => renderFavoriteIcon(link, true))}
              <PhoneNavMore
                sections={NO_PHONE_MORE_LINKS}
                favorites={NO_PHONE_MORE_LINKS}
                bookmark={showBookmarkControl ? {
                  saved: isCurrentPageFavorite,
                  label: currentFavoriteLabel,
                  disabled: favoritesSaving,
                  error: favoritesError,
                  onToggle: toggleCurrentPageFavorite,
                } : null}
                onHideNavigation={() => setLeftHidden(true)}
              />
            </div>
          ) : (
          <div
            data-app-nav-links=""
            className="app-primary-nav-scroll-content relative flex min-w-max flex-1 items-center gap-1"
            style={{
              paddingInline:
                "env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px)",
            }}
          >
            {mainNavItems.map((entry) =>
              entry.kind === "GROUP" ? renderNavGroup(entry) : renderNavLink(entry, { iconOnlyBelowXl: true }))}
            {(showBookmarkControl || inlineFavoriteLinks.length > 0) && (
              <>
                <div className="mx-1 h-6 w-px shrink-0 bg-white/10" />
                {showBookmarkControl ? bookmarkControl : null}
                {showBookmarkControl && inlineFavoriteLinks.length > 0 ? (
                  <div className="mx-1 h-6 w-px shrink-0 bg-white/10" />
                ) : null}
                {inlineFavoriteLinks.map((link) => renderFavoriteIcon(link, false))}
              </>
            )}
            {/* Inline collapse button — always last in the nav row */}
            <button
              type="button"
              onClick={() => setLeftHidden(true)}
              className="ml-0.5 inline-flex items-center justify-center rounded-lg px-1.5 py-1.5 cursor-pointer text-white/30 hover:text-white/60 hover:bg-white/[0.06] transition-colors"
              aria-label="Hide navigation"
              title="Collapse menu"
            >
              <ChevronLeft size={14} />
            </button>
            {/* TASK-3047: the live call, in the bar's free space before the right-hand controls. */}
            <span className="call-bar-slot-pill" data-controls-handle={callControlsHandle}>{callLive && <CallTopBarPill variant="pill" />}</span>
          </div>
          )}
        </div>
        {/* TASK-3047: a live call outside its chat, where the bar has no room
            for the pill: one slim row in flow under the bar, never over the page. */}
        <div className="call-bar-slot-row pointer-events-auto">{callLive && <CallTopBarPill variant="row" />}</div>
        {/* TASK-3779: the caller's words, floating just under the call controls. */}
        <div className="call-words" data-controls-handle={callControlsHandle}>{callLive && <CallTopBarWords />}</div>
        </div>
        {/* Secondary nav portal — injected by sub-layouts (e.g. ToolsSubNav).
            The dock passes taps through; only the menus themselves take them,
            so the band a scrolled-away second menu leaves stays live. */}
        <div id="secondary-nav-portal" />
        </div>
      </div>

      {/* Expand handle — pinned to the route pane's left edge so it follows
          the workspace divider while the menu is collapsed. */}
      {leftHidden && (
        <button
          type="button"
          onClick={() => setLeftHidden(false)}
          className="fixed top-0 z-[96] flex w-10 sm:w-5 min-h-[44px] sm:min-h-[28px] flex-shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-br-md bg-slate-900/70 backdrop-blur-sm border-r border-b border-cyan-200/20 text-white/60 hover:text-white/95 hover:bg-slate-800/80 transition-colors"
          style={{ left: "var(--workspace-route-pane-left, 0px)" }}
          aria-label="Show navigation"
          title="Show navigation"
        >
          <ChevronRight size={11} />
        </button>
      )}

      {/* ── Right panel: voice / user controls + bot list ── */}
      {hasContextControls && (
        <div
          ref={rightPanelRef}
          className="fixed top-0 z-[95] flex items-start group pointer-events-none"
          style={{
            // Animated `right` instead of `transform: translateX(...)`. The
            // panel slides fully off-screen when hidden — the expand
            // affordance is a separate fixed element pinned to viewport
            // right:0, so we don't need to leave a peeking sliver here.
            right: rightHidden ? "-100vw" : "0px",
            // Ride down with the visual viewport when the mobile keyboard
            // pushes this top:0 fixed panel off-screen (see effect above).
            top: rightPanelKeyboardTop ? `${rightPanelKeyboardTop}px` : undefined,
            // Cap height to visual viewport so the panel can't extend behind the keyboard.
            maxHeight: rightPanelMaxHeight != null ? `${rightPanelMaxHeight}px` : undefined,
            overflow: rightPanelMaxHeight != null && !stripMinimized ? "hidden" : undefined,
            transition: "right 0.28s cubic-bezier(0.4, 0, 0.2, 1), top 0.2s ease-out, max-height 0.2s ease-out",
          }}
        >
          {/* Tab handle — left edge of right panel, below nav on mobile.
              Close-only now: the expand affordance lives in a separate fixed
              element below (so it's reachable even if the panel slid further
              than its measured width). Render only while the panel is open. */}
          {!rightHidden && (
            <button
              type="button"
              onClick={() => { setRightHidden(true); writeDevicePreference(DEVICE_PREF_KEYS.rightPanelHidden, "true"); }}
              className={`${rightPanelHideHandleClass} pointer-events-auto`}
              aria-label="Hide controls"
            >
              <ChevronRight size={11} />
            </button>
          )}
          {/* Context capsule + bot list — two stacked elements, right-aligned.
              Each keeps its own glass + slim-pill shape, but the FACING edges
              (capsule bottom + rail top) use a `-merge-down` / `-merge-up`
              modifier to drop the inset border + drop shadow on those edges
              so they read as one continuous panel where they meet. */}
          <div className="app-nav-joined-outline">
            {/* Sidebar header — notification + profile */}
            <div data-app-header-controls="" className="pointer-events-auto app-top-nav-capsule-glass app-top-nav-capsule-merge-down nav-fade-left relative inline-flex h-[var(--app-top-bar-height,var(--app-nav-height,46px))] min-w-max items-center gap-1.5 px-2">
              <div className="relative flex min-w-max items-center gap-1.5">
                <SpotlightTrigger />
                <ProviderHealthIndicator />
                {showBotUserControls ? <NotificationCenterControl /> : null}
                {showBotUserControls ? userControl : null}
              </div>
            </div>
            {/* Bot list — flows directly out of the notification capsule above.
                `-merge-up` kills the top border so the seam disappears.
                Minimized it hangs out of flow from the same corner, so a wide
                strip never stretches the capsule or moves the hide handle. */}
            <div
              data-app-bot-rail=""
              className={`pointer-events-auto app-top-nav-capsule-glass ${stripMinimized ? "app-top-nav-capsule-merge-up absolute right-0 top-0 w-max" : "app-top-nav-capsule-glass-airy app-top-nav-capsule-merge-up relative w-fit"} rounded-bl-xl border-l border-b border-cyan-200/20 self-end`}
            >
              <div className="relative">
                <FloatingBotList visible={!rightHidden} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right-panel expand handle — separate fixed element pinned to the
          viewport's right edge so it stays reachable even if the panel slid
          further than its measured width. Mirror of the left-panel expand
          handle. Only renders when the right panel is mounted AND hidden. */}
      {hasContextControls && rightHidden && (
        <button
          type="button"
          ref={rightExpandHandleRef}
          data-app-header-controls=""
          onClick={() => { setRightHidden(false); writeDevicePreference(DEVICE_PREF_KEYS.rightPanelHidden, "false"); }}
          data-approval-pending={hiddenApprovalCount > 0 ? "true" : undefined}
          className={`fixed top-0 right-0 z-[96] flex min-h-[48px] sm:min-h-[49px] flex-shrink-0 flex-col items-center justify-center gap-0.5 rounded-bl-md backdrop-blur-sm border-l border-b transition-colors ${
            // TASK-1363: the bell is off-screen while the panel is hidden, so the
            // handle carries the pending-approval chip instead (static, no loop).
            hiddenApprovalCount > 0
              ? "w-auto min-w-10 px-1 border-amber-300/70 bg-amber-950/80 text-amber-100 shadow-[0_0_14px_rgba(245,158,11,0.5)] hover:bg-amber-900/80"
              : "w-10 sm:w-5 bg-slate-900/70 border-cyan-200/20 text-white/60 hover:text-white/95 hover:bg-slate-800/80"
          }`}
          aria-label={hiddenApprovalCount > 0 ? `Show controls, ${approvalCountLabel(hiddenApprovalCount)} waiting on you` : "Show controls"}
          title={hiddenApprovalCount > 0 ? `${approvalCountLabel(hiddenApprovalCount)} waiting on you` : "Show controls"}
        >
          {hiddenApprovalCount > 0
            ? <ApprovalCountChip count={hiddenApprovalCount} />
            : <Bot size={14} className="sm:hidden text-cyan-400/70" />}
          <ChevronLeft size={11} />
        </button>
      )}
    </>
  );
}
