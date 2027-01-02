"use client";

import { useEffect, useRef, useState } from "react";
import ImageLightbox from "../chat/ImageLightbox";
import { useHomeBotOrder } from "@/app/(app)/(dashboard)/useHomeBotOrder";
import { useLastBot } from "../useLastBot";
import { useVoiceCallControls } from "../voiceCallControls";
import { hasCapability, inNativeShell, onShellEvent, shellCall, shellInfo, type ShellInfo } from "@/lib/nativeShell";
import { loadRoutePref, preferredRoute, selectCallRoute, useCallRoute, type CallRoute } from "./callRoute";
import { setPhoneCallPlacer, stopInApp } from "./phoneCall";
import { callRouteNote, callStopNote } from "../callAudioDiagnostics";
import { callComposerKeepOnHangUp } from "../callComposer";
import { onApprovalResolution } from "../notifications/approvalHistory";
import { notify } from "@/lib/notifications/notify";
import { refreshAppDevice } from "@/lib/notifications/webPush";
import { connectCallSounds } from "./callSounds";
import { setWorkingTone } from "./earcons";
import { watchSoundMode } from "./soundMode";
import { callNotificationKey, callNotificationStatus } from "./callNotification";
import { connectDownloads } from "./downloads";
import { connectOutsideAi } from "./outsideAi";
import OutsideAiSheet from "./OutsideAiSheet";
import { drawShareIcon } from "./shareIcon";
import { applyShellShare, type ShellShare } from "./shellShare";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { isSpeechPlaying, onSpeechPlayingChange } from "./speechActivity";
import { readDevicePreference } from "@/lib/devicePreference";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS, DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { closeTopOverlay } from "@/lib/ui/overlayStack";
import { useNavigateUncovered } from "@/lib/useNavigateUncovered";

/** Bot the phone's assistant button calls; unset means the bot last used. */
export function assistantBot(): string | null {
  return readDevicePreference(DEVICE_PREF_KEYS.assistantBot) || null;
}

/**
 * TASK-2951: connects the web app to the BawtHub app shell, when it runs in one.
 *
 * - A voice call becomes a real phone call, so the car, headset buttons and the
 *   system's call controls see it; hanging up there ends the BawtHub call.
 * - The phone's assistant button starts a call with the chosen bot.
 * - Other apps' music pauses while a spoken reply plays outside a call.
 * - A tapped notification opens its bot's chat (TASK-4005); opening that chat
 *   any other way removes it from the phone (TASK-4708).
 * - Shares from other apps, and each bot's Direct Share entry, open that bot's
 *   chat with the shared text and files (shellShare.ts).
 * - A download opens the iPhone's share sheet, or goes to Android's Downloads (downloads.ts).
 *
 * Renders nothing but the viewer for files the shell kept from replacing the
 * app, and the iPhone app's question about outside AI (outsideAi.ts). In a browser it only plays the call's sounds (callSounds.ts).
 */
export default function NativeShellBridge() {
  const navigate = useNavigateUncovered();
  const lastBot = useLastBot();
  const live = useRef({ navigate, lastBot });
  useEffect(() => {
    live.current = { navigate, lastBot };
  }, [navigate, lastBot]);
  useEffect(
    () => connectNativeShell({ navigate: (path) => live.current.navigate(path), lastBot: () => live.current.lastBot }),
    [],
  );
  useEffect(() => connectCallSounds(), []);
  const [workingTone] = usePreference(ACCOUNT_PREF_KEYS.callWorkingTone, true);
  useEffect(() => setWorkingTone(workingTone), [workingTone]);
  useEffect(() => connectDownloads(), []);
  useEffect(() => connectOutsideAi(), []);
  // TASK-3096: the shell asks this on the phone's Back. True: something on top
  // (a menu, popup or viewer) closed. False: the shell goes back a page.
  useEffect(() => {
    const page = window as unknown as { __bawthubBack?: () => boolean };
    page.__bawthubBack = () => closeTopOverlay(window);
    return () => { delete page.__bawthubBack; };
  }, []);
  useShareTargets(lastBot);
  return <><ShellResourceViewer /><OutsideAiSheet /></>;
}

/**
 * TASK-3096: a link to an uploaded file would load it in place of the app, so
 * the shell refuses it and hands the address here; it opens in the viewer.
 */
function ShellResourceViewer() {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(
    () => onShellEvent("openResource", (d: { url?: string }) => {
      if (typeof d?.url === "string" && d.url) setUrl(d.url);
    }),
    [],
  );
  return url ? <ImageLightbox slides={[{ src: url, original: url, alt: "Attachment" }]} onClose={() => setUrl(null)} /> : null;
}

/**
 * Keeps the phone's Direct Share and launcher shortcuts to this install's bots
 * in Home's order (pins first, then recent activity), re-ranked as it changes,
 * and tells the phone which bot was just used. The iPhone also shows each bot's
 * icon, there and with its color on its own call screen; Android ignores both.
 */
function useShareTargets(lastBot: string | null) {
  // Only fetch activity inside the app shell.
  const { sortedBots: ordered } = useHomeBotOrder({ enabled: inNativeShell() });
  const colors = useBotColors();
  const bots = ordered.map((b) => ({
    id: b.slug, name: b.name, avatar: b.avatar, avatar_render: b.avatar_render, palette: getPalette(colors, b.display_color ?? b.color),
  }));
  const key = bots.map((b) => [b.id, b.name, b.avatar, b.avatar_render, b.palette.hex].join("\u0000")).join("\u0001");
  useEffect(() => {
    if (!inNativeShell() || bots.length === 0) return;
    let replaced = false;
    void (async () => {
      if (!hasCapability(await shellInfo(), "share")) return;
      const targets = await Promise.all(bots.map(async ({ id, name, palette, ...bot }) => {
        const icon = await drawShareIcon(bot, palette);
        return { id, name, color: palette.hex, ...(icon && { icon }) };
      }));
      if (!replaced) await shellCall("setShareTargets", { bots: targets });
    })().catch(() => {});
    return () => { replaced = true; };
    // The list changes with its order, names and icons, not with each render's new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!lastBot || !inNativeShell()) return;
    void shellInfo().then((info) => {
      if (hasCapability(info, "share")) void shellCall("shareTargetUsed", { id: lastBot }).catch(() => {});
    });
  }, [lastBot]);
}

export interface ShellConnectOptions {
  /** In-app navigation (a share opens a bot's chat). */
  navigate?: (path: string) => void;
  /** Bot a share without a chosen bot goes to. */
  lastBot?: () => string | null;
}

/** What the shell asks the page to do, live or once it has loaded. */
interface AssistAction {
  action?: string | null;
  bot?: string | null;
  muted?: boolean;
  /** With "open": the app path a tapped notification leads to. */
  url?: string | null;
}

/** Wires the shell to the app; returns the disconnect. A no-op in a browser. */
export function connectNativeShell(options: ShellConnectOptions = {}): () => void {
  if (!inNativeShell()) return () => {};
  const navigate = options.navigate ?? ((path: string) => window.location.assign(path));
  const infoRef: { current: ShellInfo | null } = { current: null };
  let cancelled = false;
  const unsubs: Array<() => void> = [];
  let nativeCall = false;
  /** This web call's phone call already ended or failed; don't re-place it. */
  let nativeDone = false;
  let lastNativeMuted: boolean | null = null;
  /** What the ongoing-call notification last showed (TASK-3049). */
  let notificationKey = "";
  let focusHeld = false;

  /** TASK-4506: a call is starting and its phone call goes first; what to do if that is hung up. */
  let placing: { onHangUp: () => void } | null = null;
  /** The app's answer to the last start or end. */
  let placed: Promise<unknown> = Promise.resolve();
  /** Counts places and drops, so a start given up while it waited places nothing. */
  let placeRequest = 0;

  const syncCall = () => {
    const c = useVoiceCallControls.getState().controls;
    if (c?.inCall) placing = null;
    const inCall = Boolean(c?.inCall || placing);
    const label = c?.botLabel ?? "";
    if (!inCall) nativeDone = false;
    if (!hasCapability(infoRef.current, "call") || inCall === nativeCall || (inCall && nativeDone)) return;
    nativeCall = inCall;
    lastNativeMuted = null;
    notificationKey = "";
    // The saved route goes along, so the phone starts there and never moves twice (TASK-4142).
    const route = loadRoutePref();
    const handsFree = Boolean(placing) || useVoiceCallControls.getState().handsFree;
    placed = inCall
      ? shellCall("startCall", { label, handsFree, ...(route && { route }) }).catch(() => {
        // The web call carries on without the phone call around it.
      })
      : stopInApp("endCall", "The phone may still show the call. End it there, or close BawtHub.");
  };

  const syncFocus = (force = false) => {
    if (!hasCapability(infoRef.current, "audioFocus")) return;
    // In a call, the phone call owns audio; outside one, hold focus while a reply plays.
    const want = isSpeechPlaying() && !nativeCall;
    if (want === focusHeld && !force) return;
    focusHeld = want;
    console.info(`[shell] audio focus ${want ? "pause" : "release"}${force ? " (page load)" : ""}`);
    void shellCall("audioFocus", { mode: want ? "pause" : "release" }).catch(() => {});
  };

  /** Once per phone call: the speaker or earpiece last chosen on this device, for an app that doesn't take it at the start. */
  let routePrefApplied = false;
  const applyRoutePref = () => {
    if (routePrefApplied || hasCapability(infoRef.current, "startRoute")) return;
    const { current, available } = useCallRoute.getState();
    if (!current || available.length === 0) return;
    routePrefApplied = true;
    const route = preferredRoute(loadRoutePref(), current, available);
    // An iPhone restarts the call's audio even to stay where it is.
    if (route && !(route.id === current.id && hasCapability(infoRef.current, "systemCall"))) selectCallRoute(route, "pref");
  };

  // TASK-3049: the ongoing-call notification's one-word state and Mute button.
  const syncNotification = () => {
    if (!nativeCall || !hasCapability(infoRef.current, "callStatus")) {
      notificationKey = "";
      return;
    }
    const c = useVoiceCallControls.getState().controls;
    if (!c?.inCall) return; // still starting
    const muted = Boolean(c.isMuted);
    const status = callNotificationStatus(c.conversationPhase, muted, Boolean(c.isPaused));
    // Another bot can take over a running call.
    const label = c.botLabel ?? "";
    const key = callNotificationKey(status, muted, label);
    if (key === notificationKey) return;
    notificationKey = key;
    void shellCall("callStatus", { status, muted, label }).catch(() => {});
  };

  // TASK-4708: the phone drops the notifications of a chat that is on screen.
  let shownKey = "";
  const syncSeen = () => {
    if (!hasCapability(infoRef.current, "pushSeen")) return;
    const bots = [...new Set(useVoiceCallControls.getState().panes)];
    const key = bots.join("\u0000");
    if (key === shownKey) return;
    shownKey = key;
    void shellCall("pushSeen", { bots }).catch(() => {});
  };

  // The native assistant sheet's call button names the bot it was talking to;
  // the iPhone's call screen also says whether that call was muted.
  const startAssist = (d: AssistAction, source: string) => {
    const s = useVoiceCallControls.getState();
    if (d.muted && !s.startRequested && !s.controls?.inCall) {
      useVoiceCallControls.setState({ resume: { seconds: 0, muted: true, paused: false } });
    }
    s.requestStart(d.bot || assistantBot(), source);
    // The app opens on the bot that has the call, unless its chat is already on screen.
    if (d.bot && !s.panes.includes(d.bot)) navigate(`/chat/${encodeURIComponent(d.bot)}`);
  };
  const open = (url: unknown) => {
    // Our own server wrote it, but Apple carried it: an app path, never an address.
    if (typeof url === "string" && /^\/(?![/\\])[^\\\s]*$/.test(url)) navigate(url);
  };
  const takeShare = () => {
    void shellCall<ShellShare>("takePendingShare")
      .then((share) => {
        if (!cancelled && share) return applyShellShare(share, options.lastBot?.() ?? null, navigate);
      })
      .catch(() => {});
  };

  void shellInfo().then((info) => {
    if (cancelled) return;
    infoRef.current = info;
    unsubs.push(watchSoundMode(info));
    syncCall();
    // TASK-3330: the shell outlives the page. A reload mid-reply drops this
    // page's state while the phone still holds focus for it, keeping music
    // paused until the next reply; a fresh page states its focus once.
    syncFocus(true);
    syncNotification();
    syncSeen();
    if (hasCapability(info, "push")) void refreshAppDevice().catch(() => {});
    if (hasCapability(info, "assist")) {
      void shellCall<AssistAction>("takePendingAction")
        .then((r) => {
          if (cancelled) return;
          if (r?.action === "assist") startAssist(r, "assist-pending");
          if (r?.action === "share") takeShare();
          if (r?.action === "open") open(r.url);
        })
        .catch(() => {});
    }
  });

  unsubs.push(
    setPhoneCallPlacer({
      place: async (onHangUp) => {
        if (!hasCapability(infoRef.current, "systemCall")) return { on: Promise.resolve() };
        const request = ++placeRequest;
        // The last call's end is reported first; heard during this call, it would pass for this one's (TASK-4536).
        await placed;
        if (request !== placeRequest || cancelled) return { on: Promise.resolve() };
        placing = { onHangUp };
        syncCall();
        const on = placed;
        // An app that can't start at the earpiece is moved there by its route events, which come before its answer.
        if (loadRoutePref() === "earpiece" && !hasCapability(infoRef.current, "startRoute")) await on;
        return { on };
      },
      drop: () => {
        placeRequest += 1;
        placing = null;
        syncCall();
      },
    }),
    useVoiceCallControls.subscribe(() => {
      syncCall();
      syncFocus();
      syncNotification();
      syncSeen();
    }),
    onApprovalResolution(({ request_id }) => {
      if (hasCapability(infoRef.current, "pushSeen")) void shellCall("pushDecided", { approval: request_id }).catch(() => {});
    }),
    onSpeechPlayingChange(() => syncFocus()),
    onShellEvent("hangupRequested", (d: { source?: string; code?: number; reason?: string | null }) => {
      const c = useVoiceCallControls.getState().controls;
      nativeCall = false;
      callStopNote(`phone-${d?.source ?? "unknown"}`, { code: d?.code ?? null, reason: d?.reason ?? null, inCall: Boolean(c?.inCall) });
      const starting = placing;
      placing = null;
      if (starting && !c?.inCall) starting.onHangUp();
      if (c?.inCall) {
        nativeDone = true;
        callComposerKeepOnHangUp();
        c.hangUp();
        // Android.DisconnectCause.LOCAL (2) is the user (headset, car, call screen); anything else ended by itself.
        if (d?.source === "system" && d.code !== 2) {
          notify.error(`The phone ended the call${d.reason ? ` (${d.reason})` : ""}`, { source: "voice", dedupeKey: "call-ended-by-phone" });
        }
      }
    }),
    onShellEvent("route", (d: { current?: CallRoute }) => {
      useCallRoute.getState().setCurrent(d?.current ?? null);
      callRouteNote({ current: d?.current?.type ?? null });
      applyRoutePref();
    }),
    onShellEvent("routes", (d: { available?: CallRoute[] }) => {
      const available = Array.isArray(d?.available) ? d.available : [];
      useCallRoute.getState().setAvailable(available);
      callRouteNote({ available: available.map((r) => r.type) });
      applyRoutePref();
    }),
    onShellEvent("callState", (d: { state?: string; reason?: string }) => {
      if (d?.state !== "ended" && d?.state !== "error") return;
      useCallRoute.getState().reset();
      routePrefApplied = false;
      nativeCall = false;
      // TASK-3383: Android refused the hands-free mic service (app not on
      // screen). Without it the mic dies with the screen, so end the web call
      // and release the mic rather than leave a half-working call running.
      if (d.state === "error" && d.reason === "handsfree_background") {
        const c = useVoiceCallControls.getState().controls;
        if (c?.inCall) c.hangUp();
        notify.error("Open BawtHub on screen to start a hands-free call", { source: "voice", dedupeKey: "handsfree-background" });
        return;
      }
      // The phone call is over (or Android refused it) while the web call goes
      // on: don't place it again until this web call ends, or every state
      // change re-places it and Android re-shows its "call connecting" dialog.
      if (placing || useVoiceCallControls.getState().controls?.inCall) nativeDone = true;
    }),
    onShellEvent("muted", (d: { muted?: boolean }) => {
      const muted = Boolean(d?.muted);
      // The first value is the phone's starting state, not a user action.
      const changed = lastNativeMuted !== null && lastNativeMuted !== muted;
      lastNativeMuted = muted;
      const c = useVoiceCallControls.getState().controls;
      if (changed && c?.inCall && c.isMuted !== muted) c.setMuted(muted);
    }),
    // TASK-3049: the notification's Mute/Unmute, on the lock screen or in the shade.
    onShellEvent("muteRequested", (d: { muted?: boolean }) => {
      const c = useVoiceCallControls.getState().controls;
      if (!c?.inCall || typeof d?.muted !== "boolean") return;
      if (c.isMuted !== d.muted) c.setMuted(d.muted);
      else {
        // Already there: redraw, so a stale button catches up.
        notificationKey = "";
        syncNotification();
      }
    }),
    onShellEvent("pushChanged", () => void refreshAppDevice().catch(() => {})),
    onShellEvent("action", (d: AssistAction) => {
      if (d?.action === "assist") startAssist(d, "assist-event");
      if (d?.action === "share") takeShare();
      if (d?.action === "open") open(d.url);
    }),
  );

  return () => {
    cancelled = true;
    for (const u of unsubs) u();
    useCallRoute.getState().reset();
    if (focusHeld) void shellCall("audioFocus", { mode: "release" }).catch(() => {});
  };
}
