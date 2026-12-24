"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { followSpeaker } from "@/app/audioDevices";
import { notify } from "@/app/notifications";
import { useAvatarShown } from "@/app/notifications/botMessages";
import { onAppResync } from "@/app/chat/stream/appResync";
import { playWithFallback } from "./avatarPlayback";
import { startLiveAvatar, type LiveAvatarSession, type StartResult } from "./liveAvatarSession";
import { useLiveAvatarEnabled } from "./useLiveAvatarPrefs";

const NOTICE_KEY = "live-avatar-unavailable";
export function liveAvatarNotice(result: Exclude<StartResult, { ok: true }>): string {
  if (result.reason === "not_configured") return "Live avatar isn't set up. Voice plays normally.";
  if (result.reason === "unreachable") return "Live avatar service is unreachable. Voice plays normally.";
  return "Live avatar couldn't connect. Voice plays normally.";
}

/**
 * Live avatar for the call's bot (TASK-2825), docked on top of the call bar at
 * its full width (TASK-2870); it moves with the bar and has no position or
 * size of its own. Mounted by the bar while the bot's toggle is on. Hidden until the video plays; every failure leaves
 * it hidden with the sink detached, so voice is never blocked. Retries only
 * on app:resync (no timers).
 */
export default function LiveAvatarOverlay({ bot }: { bot: string }) {
  const enabled = useLiveAvatarEnabled(bot);
  const videoRef = useRef<HTMLVideoElement>(null);
  const sessionRef = useRef<LiveAvatarSession | null>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // "muted": playing silently until the next tap; "blocked": tap to start.
  const [gate, setGate] = useState<"none" | "muted" | "blocked">("none");

  useEffect(() => {
    if (!enabled) return;
    const videoEl = videoRef.current;
    const stopSpeaker = videoEl ? followSpeaker(videoEl) : undefined;
    const abort = new AbortController();
    let live = true;
    const fail = (result: Exclude<StartResult, { ok: true }>) => {
      if (!live) return;
      setVisible(false);
      notify.warning(liveAvatarNotice(result), { dedupeKey: NOTICE_KEY });
    };
    void startLiveAvatar(bot, {
      signal: abort.signal,
      onStream: (stream) => {
        const video = videoRef.current;
        if (video && video.srcObject !== stream) {
          video.srcObject = stream;
          void playWithFallback(video).then((o) => { if (live) setGate(o === "playing" ? "none" : o); });
        }
      },
      onFailed: () => fail({ ok: false, reason: "connect_failed" }),
    }).then((result) => {
      if (!result.ok) { fail(result); return; }
      if (!live) { result.session.stop(); return; }
      sessionRef.current = result.session;
    });
    return () => {
      live = false;
      stopSpeaker?.();
      abort.abort();
      sessionRef.current?.stop();
      sessionRef.current = null;
      setVisible(false);
      setGate("none");
      if (videoEl) videoEl.srcObject = null;
    };
  }, [bot, enabled, attempt]);

  const shown = visible || gate === "blocked";
  useAvatarShown(enabled && shown);

  // Re-check after wake/reconnect only when nothing is showing.
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  useEffect(() => onAppResync(() => { if (!visibleRef.current) setAttempt((n) => n + 1); }), []);

  const onPlaying = useCallback(() => {
    if (!sessionRef.current) return;
    sessionRef.current.markPlaying();
    setVisible(true);
  }, []);

  // A muted fallback unmutes on the user's next tap anywhere.
  useEffect(() => {
    if (gate !== "muted") return;
    const unmute = () => {
      const video = videoRef.current;
      if (video) { video.muted = false; void video.play().catch(() => undefined); }
      setGate("none");
    };
    document.addEventListener("pointerdown", unmute, { once: true, capture: true });
    return () => document.removeEventListener("pointerdown", unmute, { capture: true });
  }, [gate]);
  const tapToStart = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = false;
    void playWithFallback(video).then((o) => setGate(o === "playing" ? "none" : o));
  };

  if (!enabled) return null;
  return (
    <div
      data-testid="live-avatar"
      role="region"
      aria-label="Live avatar"
      hidden={!shown}
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.stopPropagation(); }}
      className="pointer-events-auto relative w-full overflow-hidden rounded-t-xl border border-b-0 border-cyan-200/20 bg-black"
    >
      <video
        ref={videoRef}
        playsInline
        autoPlay
        onPlaying={onPlaying}
        className="block aspect-square max-h-[45dvh] w-full object-cover"
      />
      {gate !== "none" && (
        <button
          type="button"
          onClick={tapToStart}
          className="absolute inset-x-2 bottom-2 rounded-full bg-black/60 px-2 py-1.5 text-label font-semibold text-white"
        >
          {gate === "muted" ? "Tap for sound" : "Tap to start"}
        </button>
      )}
    </div>
  );
}
