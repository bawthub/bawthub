"use client";

import PreCallHost from "../chat/PreCallHost";
import { useBotColorsLiveSync } from "@/lib/useIdentityColors";
import { useChangedFilesLiveSync } from "@/app/chat/changedFiles/useChangedFilesLiveSync";
import { useEffect, useRef } from "react";
import dynamic, { preloadWhenIdle } from "@/lib/lazyImport";
import { usePathname } from "@/lib/routing";
import { PreferencesProvider } from "@/lib/preferences";
import { useUsablePage } from "@/lib/RecoverySurface";
import { VoiceCallProvider, useVoiceCall } from "../VoiceCallContext";
import CallWindows from "../callWindows/CallWindows";
import CallAttachmentReporter from "../CallAttachmentReporter";
import { VoiceCapabilityProvider } from "../VoiceCapability";
import { ChatStreamProvider } from "../chat/stream/ChatStreamContext";
import AppMainNav from "../AppMainNav";
import SystemStatusBanners from "../system/SystemStatusBanners";
import AppPreferencesSync from "../AppPreferencesSync";
import { DeviceFullscreen } from "@/lib/deviceFullscreen";
import PageTitle from "../PageTitle";
import AppEventStream from "../AppEventStream";
import NativeShellBridge from "../nativeShell/NativeShellBridge";
import PerformanceOverlay from "../PerformanceOverlay";
import ClientConsoleBoot from "../ClientConsoleBoot";
import { shellViewportNote } from "../callAudioDiagnostics";
import IdleAnimationPause from "../IdleAnimationPause";
import SolidNavWhileTurning from "../SolidNavWhileTurning";
import DebugLogPanel from "../DebugLogPanel";
import { SpotlightProvider } from "../spotlight/SpotlightContext";
import SpotlightHost from "../spotlight/SpotlightHost";
import GlobalTaskModal from "../tasks/GlobalTaskModal";
import ChatHosts from "../chat/ChatHosts";
import PendingApprovalsSync from "../notifications/PendingApprovalsSync";
import NotificationHost from "@/app/notifications/NotificationHost";
import NavigationShortcutDispatcher from "../NavigationShortcutDispatcher";
import AppActionHost from "../appActions/AppActionHost";
import BugReportHost from "../bugReports/BugReportHost";
import AutopilotNavigator from "../chat/AutopilotNavigator";
import WorkspaceSplitLayout from "../chat/WorkspaceSplitLayout";
import ArtifactPopupHost from "../chat/ArtifactPopupHost";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { useChatFollowsCall } from "../useChatFollowsCall";
import SwitchRefusedToast from "../avatar/SwitchRefusedToast";
import { settleStartRequestInCall, useVoiceCallControls } from "../voiceCallControls";
import { useFocusSurface } from "../chat/stream/focusRegistry";
import {
  accessoryBarReserve,
  isAppleTouchPlatform,
  reportedKeyboardInset,
  softKeyboardEvidence,
} from "./accessoryBarReserve";
import { installKeyboardFocusRelease } from "@/lib/ui/keyboardFocusRelease";
import { revealField } from "@/lib/ui/revealField";
import { isEditableElement, readVisibleViewport } from "@/lib/ui/visibleViewport";

// Lazy-load heavy components — they aren't needed for initial page render.
// The call host renders no UI, so while its code loads nothing shows: without
// a local fallback the page's startup loader replaced the whole app the first
// time a call started (TASK-2951).
const VoiceCallHost = dynamic(() => import("../VoiceCallHost"), { preload: true, loading: () => null });
const CallFollowerCard = dynamic(
  async () => ({ default: (await import("../chat/CallFollowerCard")).CallFollowerCard }),
  { preload: true, loading: () => null },
);

/** iOS keyboard/accessory transitions animate for ~250-500ms. */
const VIEWPORT_SETTLE_DELAYS_MS = [100, 300, 600] as const;

/** Below this much room Quick reply also goes to one row (QuickBotChat.tsx). */
const TYPING_SHORT_PX = 260;

/**
 * Inner shell — sits inside VoiceCallProvider so it can read isInCall and
 * mount the call engine host only while a call is requested or active.
 */
function AppShell({ children }: { children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const { isInCall, callIsHere } = useVoiceCall();
  useChatFollowsCall();

  // The call engine (WebSocket, audio, timers) mounts only during a call; a
  // call requested from the chat composer mounts it before the call starts.
  const callStartRequested = useVoiceCallControls((st) => st.startRequested);
  // TASK-3497: the call bot always streams in full, even with no pane open.
  useFocusSurface(useVoiceCallControls((st) => (st.controls?.inCall ? st.controls.callBot : null) ?? (st.startRequested ? st.requestedBot : null)));
  const shouldMountCallHost = callIsHere || callStartRequested;
  useEffect(() => settleStartRequestInCall(callIsHere), [callIsHere, callStartRequested]);
  useEffect(() => preloadWhenIdle(), []);
  useEffect(() => installKeyboardFocusRelease(), []);

  // Hand off before paint and stop the static recovery clock as navigation commits.
  useUsablePage();

  // Track visual viewport height so the container fills the visible area on mobile
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const vv = window.visualViewport;
    if (!vv) return;

    // Resize already updated both values together, but scroll-only changes to
    // offsetTop waited 150ms after scrolling stopped. Coalesce both viewport
    // events into the next frame so no scroll-only shell correction lands late
    // during mobile focus/blur.
    let frame = 0;
    // Focus-episode state for the accessory-bar reserve (accessoryBarReserve.ts):
    // armed by the last settle re-measure; software-keyboard evidence is
    // latched for the episode. Blur keeps known keyboard evidence through
    // dismissal, unless a width change invalidates the layout baseline.
    // Moving between fields (the bar's previous/next) keeps the episode.
    let lastLoggedHeight = window.innerHeight;
    let accessoryArmed = false;
    let softKeyboardSeen = false;
    let unfocusedInnerHeight = window.innerHeight;
    let unfocusedInnerWidth = window.innerWidth;
    const touchOnly = typeof window.matchMedia === "function"
      ? window.matchMedia("(hover: none) and (pointer: coarse)")
      : null;
    const appleTouch = isAppleTouchPlatform(typeof navigator === "undefined" ? undefined : navigator);
    const phoneOrTablet = () => appleTouch && touchOnly?.matches === true;
    /** The field last scrolled into view, so scrolling away from it is left alone. */
    let revealed: Element | null = null;
    let shownWidth = window.innerWidth;
    let revealAgain: ReturnType<typeof setTimeout> | undefined;
    /** How far down that field was tapped; null once it has been typed in. */
    let tapped: { field: EventTarget | null; at: number | null } | null = null;
    const noteTap = (event: PointerEvent) => {
      const field = event.target as Element;
      if (isEditableElement(field)) tapped = { field, at: event.clientY - field.getBoundingClientRect().top };
    };
    const noteTyping = (event: Event) => { tapped = { field: event.target, at: null }; };
    const reveal = (field: Element) => revealField(field, el, tapped?.field === field ? tapped.at : 0);
    // Up to iOS 27.2 the page slides up under the keyboard instead of getting
    // shorter (index.html asks for shorter), and the top bars go with it. The
    // avatar's controls are laid out below those bars, so its page stays put:
    // the shell is measured from the top, and update() scrolls back. Chat keeps
    // the slide, which leaves its messages the bars' room (TASK-4606).
    const staysPut = () => phoneOrTablet() && Math.abs(vv.scale - 1) < 0.01
      && isEditableElement(document.activeElement)
      && document.activeElement!.closest("[data-avatar-root]") !== null;
    const measure = () => {
      const { height, offsetTop: reported, innerHeight } = readVisibleViewport()!;
      const offsetTop = staysPut() ? 0 : reported;
      return { height, offsetTop, innerHeight, inset: reportedKeyboardInset(innerHeight, { height, offsetTop }) };
    };
    const hasSoftKeyboard = () => {
      const { innerHeight, inset } = measure();
      return softKeyboardEvidence({ baselineInnerHeight: unfocusedInnerHeight, innerHeight, reportedInset: inset });
    };
    const observeSoftKeyboard = (): boolean => {
      if (hasSoftKeyboard()) {
        softKeyboardSeen = true;
        accessoryArmed = false;
      }
      return softKeyboardSeen;
    };
    const update = () => {
      frame = 0;
      const editableFocused = isEditableElement(document.activeElement);
      if (!editableFocused) {
        accessoryArmed = false;
        // Touch Send can blur before a known software keyboard dismisses.
        // Retain that baseline only while dismissal is plausible. Unfocused
        // rotation/split-view changes must establish a new layout baseline.
        const awaitingKeyboardDismissal = softKeyboardSeen
          && window.innerWidth === unfocusedInnerWidth
          && hasSoftKeyboard();
        if (!awaitingKeyboardDismissal) {
          softKeyboardSeen = false;
          unfocusedInnerHeight = window.innerHeight;
          unfocusedInnerWidth = window.innerWidth;
        }
      } else {
        observeSoftKeyboard();
      }
      const visible = measure();
      const reserve = accessoryBarReserve({
        armed: accessoryArmed,
        editableFocused,
        touchOnly: touchOnly?.matches === true,
        appleTouch,
        reportedInset: visible.inset,
      });
      const height = `${Math.round(visible.height - reserve)}px`;
      const top = `${Math.round(visible.offsetTop)}px`;
      // Turning an iPhone can report the new height before the new width.
      const moved = el.style.height !== height || el.style.top !== top || shownWidth !== window.innerWidth;
      shownWidth = window.innerWidth;
      if (el.style.height !== height) {
        el.style.height = height;
        // The lists that open above the chat box fit inside this.
        el.style.setProperty("--shell-height", height);
        // TASK-3248: record each real shell resize (not every animation
        // frame) so a page left shorter than the screen explains itself.
        const h = Math.round(visible.height - reserve);
        if (Math.abs(h - lastLoggedHeight) >= 40) {
          lastLoggedHeight = h;
          shellViewportNote({
            shellH: h,
            vvH: Math.round(vv.height),
            vvTop: Math.round(vv.offsetTop),
            innerH: window.innerHeight,
            screenH: window.screen?.height,
            reserve,
            active: document.activeElement?.tagName ?? null,
            editableFocused,
          });
        }
      }
      if (el.style.top !== top) {
        el.style.top = top;
        // How far the bars, fixed to the page's top, have slid off the shell's.
        // On html, for the reasoning drawer, which sits outside the shell.
        document.documentElement.style.setProperty("--shell-top", top);
      }
      // TASK-4255: an iPhone held sideways keeps about 110px above its keyboard.
      // While something is written there the bars fold away. "chat" also makes
      // the composer one row; "page" is a field on any other page and "popup" one
      // in a dialog, which then scrolls as a whole (globals.css).
      const field = editableFocused && phoneOrTablet() ? document.activeElement : null;
      const place = !field ? false
        : field.matches("[data-chat-composer]") ? "chat"
        : field.closest("[data-popup-panel]") ? "popup"
        : el.contains(field) && !field.closest(".chat-history-pane, [data-typing-fold]") && "page";
      const short = visible.height - reserve < TYPING_SHORT_PX && place;
      const refolded = (document.documentElement.dataset.typingShort ?? false) !== short;
      if (short) document.documentElement.dataset.typingShort = short;
      else delete document.documentElement.dataset.typingShort;
      if (!field) {
        // Unfolding gives a page or dialog another layout; keep the field's place.
        if (refolded && revealed?.isConnected) reveal(revealed);
        revealed = null;
      } else if (!field.closest(".chat-history-pane") && (moved || refolded || revealed !== field)) {
        revealed = field;
        reveal(field);
        // iOS lays a dialog out a moment after it reports the size.
        clearTimeout(revealAgain);
        revealAgain = setTimeout(() => { if (document.activeElement === field) reveal(field); }, VIEWPORT_SETTLE_DELAYS_MS[0]);
      }
      // Buttons floating over the page would cover the field (globals.css).
      document.documentElement.toggleAttribute("data-soft-keyboard",
        editableFocused && softKeyboardSeen && phoneOrTablet());
      // The page itself never scrolls, except when iOS moves it for a keyboard
      // it has misjudged (visibleViewport.ts) or on the avatar page (staysPut);
      // that took the top bar off screen.
      if (visible.offsetTop === 0 && vv.offsetTop > 0) window.scrollTo(0, 0);
    };
    const scheduleUpdate = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    // iOS can finish a focus-driven viewport change without a visualViewport
    // event; with a hardware keyboard attached, the floating accessory bar
    // covered the composer. Re-measure after focus changes and window resize
    // until the browser's own animation has settled. All measurements flow
    // through the same writer, with no write when nothing moved.
    const settleTimers = new Set<ReturnType<typeof setTimeout>>();
    const lastSettleDelay = VIEWPORT_SETTLE_DELAYS_MS[VIEWPORT_SETTLE_DELAYS_MS.length - 1];
    const scheduleSettle = () => {
      for (const timer of settleTimers) clearTimeout(timer);
      settleTimers.clear();
      scheduleUpdate();
      for (const delay of VIEWPORT_SETTLE_DELAYS_MS) {
        const timer = setTimeout(() => {
          settleTimers.delete(timer);
          if (delay === lastSettleDelay && isEditableElement(document.activeElement)) {
            accessoryArmed = !observeSoftKeyboard();
          }
          scheduleUpdate();
        }, delay);
        settleTimers.add(timer);
      }
    };

    update();
    vv.addEventListener("resize", scheduleUpdate);
    vv.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    document.addEventListener("pointerdown", noteTap, true);
    document.addEventListener("input", noteTyping, true);
    document.addEventListener("focusin", scheduleSettle);
    document.addEventListener("focusout", scheduleSettle);

    return () => {
      vv.removeEventListener("resize", scheduleUpdate);
      vv.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      document.removeEventListener("pointerdown", noteTap, true);
      document.removeEventListener("input", noteTyping, true);
      document.removeEventListener("focusin", scheduleSettle);
      document.removeEventListener("focusout", scheduleSettle);
      for (const timer of settleTimers) clearTimeout(timer);
      settleTimers.clear();
      clearTimeout(revealAgain);
      if (frame) cancelAnimationFrame(frame);
      delete document.documentElement.dataset.typingShort;
      document.documentElement.removeAttribute("data-soft-keyboard");
      document.documentElement.style.removeProperty("--shell-top");
    };
  }, []);

  return (
    <>
      <ClientConsoleBoot />
      <IdleAnimationPause />
      <SolidNavWhileTurning />
      <AppEventStream />
      <NativeShellBridge />
      <CallWindows />
      <CallAttachmentReporter />
      <NavigationShortcutDispatcher />
      <AppActionHost />
      <BugReportHost />
      <AutopilotNavigator />
      {!DESKTOP_AVATAR && <PerformanceOverlay />}
      <PageTitle />
      <PendingApprovalsSync />
      <BotColorsLiveSync />
      <ChangedFilesLiveSync />
      <div
        ref={containerRef}
        className="app-page-background text-white fixed inset-x-0 overscroll-y-none"
        style={{ height: "100dvh", top: 0 }}
      >
        {/* TASK-3300: the desktop avatar window has no app chrome. */}
        {!DESKTOP_AVATAR && <AppMainNav />}
        {!DESKTOP_AVATAR && <SystemStatusBanners />}
        {shouldMountCallHost && <VoiceCallHost />}
        {(shouldMountCallHost || isInCall) && <CallFollowerCard />}
        {/* Shown by ?call=ready before any call exists, so not gated on the call host. */}
        <PreCallHost />

        {/* Route viewport. On wide windows a pinned chat gets a stable left pane,
            kept mounted across every route, while the URL-driven page or chat
            owns an independent right-hand scroll container. */}
        <WorkspaceSplitLayout pathname={pathname}>{children}</WorkspaceSplitLayout>
      </div>
      <ArtifactPopupHost />
      {!DESKTOP_AVATAR && <DebugLogPanel />}
    </>
  );
}

export default function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <PreferencesProvider>
      <AppPreferencesSync />
      <DeviceFullscreen />
      <VoiceCallProvider>
        <VoiceCapabilityProvider>
          <ChatStreamProvider>
            <SpotlightProvider>
              <AppShell>{children}</AppShell>
              {/* Global Cmd+K search modal — singleton portal. Listens for the
                  keyboard shortcut while mounted; the trigger button lives in
                  AppMainNav. */}
              {!DESKTOP_AVATAR && <SpotlightHost />}
              {/* Shared task detail popup — singleton portal opened from anywhere
                  via useTaskModalStore (overview, activity feed, notifications,
                  all-tasks grid) instead of navigating to a task route. */}
              {!DESKTOP_AVATAR && <GlobalTaskModal />}
              {!DESKTOP_AVATAR && <ChatHosts />}
              {/* Transient toast/banner portal (TASK-523) — app-wide ephemeral
                  feedback via the imperative `notify()` API. Distinct from the
                  DB-backed bell above; dies on reload. */}
              {/* TASK-3300: the desktop avatar window shows no toasts or relay pills. */}
              {!DESKTOP_AVATAR && <NotificationHost />}
              {!DESKTOP_AVATAR && <SwitchRefusedToast />}
            </SpotlightProvider>
          </ChatStreamProvider>
        </VoiceCapabilityProvider>
      </VoiceCallProvider>
    </PreferencesProvider>
  );
}

/** TASK-3207: keeps every cached chat changed-file list current from the stream. */
function ChangedFilesLiveSync() {
  useChangedFilesLiveSync();
  return null;
}

/** TASK-3183: keeps the shared bot-color palette current from the stream. */
function BotColorsLiveSync() {
  useBotColorsLiveSync();
  return null;
}
