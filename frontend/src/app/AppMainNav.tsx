"use client";

import { useLocation } from "react-router-dom";
import Link from "@/lib/AppLink";
import { usePathname, useRouter } from "@/lib/routing";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBots } from "@/lib/useBots";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { getNavPageConfig } from "@/lib/navPageConfig";
import { attachWheelScrollsSideways } from "@/lib/ui/wheelScrollsSideways";
import { observeMotionVisibility } from "@/lib/motion";
import { Bookmark, Bot, BookmarkCheck, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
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
import AccountMenu from "./AccountMenu";
import { useMenuPanels } from "./useMenuPanels";
import { useShellMetrics } from "./useShellMetrics";
import NavBadge from "./NavBadge";
import { useBlockedTaskCount } from "./tasks/useBlockedTaskCount";
import { chatNavBusyState, chatNavJumpTarget } from "./chatNavBusy";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import type { BotSlug } from "@/lib/botSlug";
import { useAppStore } from "@/lib/useAppStore";
import NotificationCenterControl from "./NotificationCenterControl";
import ApprovalCountChip from "./notifications/ApprovalCountChip";
import { usePendingApprovalCount } from "./notifications/PendingApprovalsSync";
import { approvalCountLabel } from "./notifications/pendingApprovals";
import ProviderHealthIndicator from "./providers/ProviderHealthIndicator";
import FloatingBotList from "./(app)/FloatingBotList";
import SpotlightTrigger from "./spotlight/SpotlightTrigger";
import {
  NAVIGATION_QUERY_KEY,
  saveNavigationFavorites,
  useNavigationQuery,
} from "@/lib/navigation/client";
import { activeMainSection, isMainMenuItemActive, resolveMainMenu } from "@/lib/navigation/main";
import type { NavigationPayload, ResolvedMainMenuGroup, ResolvedMainMenuItem } from "@/lib/navigation/types";
import NavGroupMenu from "./_components/NavGroupMenu";
import NavSectionMenu, { type NavSubmenu } from "./_components/NavSectionMenu";
import ChatModesPanel from "./_components/ChatModesPanel";
import { chatModeOf } from "./_components/chatModes";
import { pickBot } from "./avatar/overlayBotPick";
import { BotAvatar } from "@/lib/bots/BotAvatar";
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
import { onAppEvent } from "@/lib/appEvents";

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
            // The padding (cancelled by the margin) keeps truncate from cutting off a "g".
            ? "-mb-0.5 block max-w-full truncate pb-0.5 text-caption leading-none tracking-normal normal-case"
            : labelFromXl
              // TASK-3121: one row at every width above phone; the label
              // shows from 1024 px, the link's title/aria-label carry it below.
              ? "sr-only text-caption uppercase tracking-[0.08em] lg:not-sr-only"
              : "hidden text-caption uppercase tracking-[0.08em] sm:inline"
        } font-semibold`}
        style={{
          color: labelColor,
          transition: "color 0.2s ease",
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
  const navPageConfig = useMemo(() => getNavPageConfig(pathname), [pathname]);
  const showBotUserControls = navPageConfig.botControls;
  const showBookmarkControl = navPageConfig.bookmark;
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
  const pinLeadsAvatar = isAvatarRoute(pathname) && workspacePane.split && !workspacePane.ownChat;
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
        onSelectBot={(picked) => pickBot(pathname, picked, (slug) => {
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
        })}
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
  const queryClient = useQueryClient();
  const [pendingNavHref, setPendingNavHref] = useState<string | null>(null);
  const [hoveredNavKey, setHoveredNavKey] = useState<string | null>(null);
  const { leftHidden, setLeftHidden, rightHidden, chooseRightHidden } = useMenuPanels(navPageConfig.autoHideBotBar);
  const hiddenApprovalCount = usePendingApprovalCount();
  // TASK-1368: tasks only the user can unblock, counted across all rows.
  const blockedTaskCount = useBlockedTaskCount();
  const blockedBadge = <NavBadge count={blockedTaskCount} label={`${blockedTaskCount} task${blockedTaskCount === 1 ? "" : "s"} blocked on you`} />;
  const primaryNavRef = useRef<HTMLDivElement>(null);
  const {
    topBarRef, leftPanelRef, rightPanelRef, rightExpandHandleRef,
    leftPanelWidth, rightPanelWidth, rightPanelKeyboardTop, rightPanelMaxHeight, stripMinimized,
  } = useShellMetrics({ primaryNavRef, phoneNav, activeSectionId, rightHidden, hasRightPanel: showBotUserControls });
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

  const [favoritesSaving, setFavoritesSaving] = useState(false);
  const [favoritesError, setFavoritesError] = useState<string | null>(null);


  useEffect(() => {
    const onBotsUpdated = () => invalidateBots();
    return onAppEvent("app:bots-updated", onBotsUpdated);
  }, [invalidateBots]);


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


  // Chat doesn't reserve the bot rail's width (its content is centred and
  // drag-resizable): `--app-right-panel-width` is pinned to 0 in globals.css.
  // Dashboard pages do, through `--app-bot-rail-width` above.
  // Every favorite gets a small icon at the end of the bar, including pages
  // that are also in a section dropdown (TASK-2497 reverses TASK-2178 choice E).
  const inlineFavoriteLinks = favoriteLinks.slice(0, INLINE_FAVORITES_MAX);
  const currentFavoriteHref = normalizeSiteHref(`${pathname}${location.search}${location.hash}`) ?? "/";
  const currentFavoriteTarget = targetFromHref(currentFavoriteHref);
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
  const callControlsHandle = showBotUserControls && rightHidden ? (hiddenApprovalCount > 0 ? "chip" : "slim") : undefined;

  return (
    <>
      {/* ── Primary menu: docked to the current route pane's left edge ── */}
      <div
        ref={leftPanelRef}
        data-app-primary-nav=""
        data-typing-fold=""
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
          // Folded, it leaves the screen, not just the pane: a chat pinned on
          // the left is right beside that edge.
          left: leftHidden
            ? `${-Math.max(leftPanelWidth, 1)}px`
            : "var(--workspace-route-pane-left, 0px)",
          "--app-right-panel-width": `${rightHidden ? 0 : rightPanelWidth}px`,
          transition: "left var(--workspace-nav-dock-duration, 0s) cubic-bezier(0.4, 0, 0.2, 1), var(--typing-fold-transition)",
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
          data-nav-reopen-tab=""
          data-typing-fold=""
          className="fixed top-0 z-[96] flex w-10 sm:w-5 min-h-[44px] sm:min-h-[28px] flex-shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-br-md bg-slate-900/70 backdrop-blur-sm border-r border-b border-cyan-200/20 text-white/60 hover:text-white/95 hover:bg-slate-800/80 transition-colors"
          style={{ left: "var(--workspace-route-pane-left, 0px)" }}
          aria-label="Show navigation"
          title="Show navigation"
        >
          <ChevronRight size={11} />
        </button>
      )}

      {/* ── Right panel: voice / user controls + bot list ── */}
      {showBotUserControls && (
        <div
          ref={rightPanelRef}
          data-typing-fold=""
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
            transition: "right 0.28s cubic-bezier(0.4, 0, 0.2, 1), top 0.2s ease-out, max-height 0.2s ease-out, var(--typing-fold-transition)",
          }}
        >
          {/* Tab handle — left edge of right panel, below nav on mobile.
              Close-only now: the expand affordance lives in a separate fixed
              element below (so it's reachable even if the panel slid further
              than its measured width). Render only while the panel is open. */}
          {!rightHidden && (
            <button
              type="button"
              onClick={() => chooseRightHidden(true)}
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
            <div data-app-header-controls="" className="pointer-events-auto app-top-nav-capsule-glass app-top-nav-capsule-merge-down nav-fade-left relative inline-flex h-[var(--app-top-bar-height,var(--app-nav-height,46px))] min-w-max items-center gap-1.5 pl-2 pr-[max(0.5rem,env(safe-area-inset-right,0px))]">
              <div className="relative flex min-w-max items-center gap-1.5">
                <SpotlightTrigger />
                <ProviderHealthIndicator />
                <NotificationCenterControl />
                <AccountMenu />
              </div>
            </div>
            {/* Bot list — flows directly out of the notification capsule above.
                `-merge-up` kills the top border so the seam disappears.
                Minimized it hangs out of flow from the same corner, so a wide
                strip never stretches the capsule or moves the hide handle.
                On a phone held sideways its glass still meets the screen edge
                and the avatars stay clear of the camera cutout. */}
            <div
              data-app-bot-rail=""
              className={`pointer-events-auto pr-[env(safe-area-inset-right,0px)] app-top-nav-capsule-glass ${stripMinimized ? "app-top-nav-capsule-merge-up absolute right-0 top-0 w-max" : "app-top-nav-capsule-glass-airy app-top-nav-capsule-merge-up relative w-fit"} rounded-bl-xl border-l border-b border-cyan-200/20 self-end`}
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
      {showBotUserControls && rightHidden && (
        <button
          type="button"
          ref={rightExpandHandleRef}
          data-app-header-controls=""
          data-typing-fold=""
          onClick={() => chooseRightHidden(false)}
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
