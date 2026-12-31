"use client";

/**
 * useVersionGate — auto-reload the app when a new build is deployed.
 * ─────────────────────────────────────────────────────────────────
 * The app has no service worker, so an installed PWA (especially iOS
 * standalone) can hold onto old HTML/JS in the WebKit HTTP cache and never
 * pick up a deploy — the "delete and reinstall the app" problem.
 *
 * Fix: the build writes its own id into `index.html` (see buildId.ts) AND emits
 * a matching `/version.json`. This hook polls `version.json` with `cache:
 * 'no-store'` (so it always hits the network, bypassing every cache layer). If
 * the deployed build id differs from the one this page came from, a new
 * version is live → reload to fetch the fresh `index.html` + hashed assets.
 *
 * Checks run on: first load (after a short delay) and every app:resync
 * (TASK-1184). A deploy restarts the server that proxies the event stream, so
 * its reconnect is the deploy signal, and reopening an installed PWA is a wake,
 * which always reconnects. No timer, no service worker, no offline footguns.
 *
 * Loop safety: the target build id is recorded in sessionStorage before
 * reloading. If we reload for build X but come back still running the old build
 * (deploy skew / a rolling update mid-flight), we DON'T reload again for X — we
 * wait for a genuinely newer build. Prevents an infinite reload loop.
 */

import { useEffect } from "react";
import { onAppResync } from "@/lib/appResync";
import { pageIdle } from "@/lib/desktopMode";
import { isSpeechPending, onSpeechPendingChange } from "@/app/nativeShell/speechActivity";
import { useVoiceCallControls } from "@/app/voiceCallControls";
import { isDictationRunning, onDictationEnd } from "@/app/dictation/dictationActivity";
import { isAnySendGoingOut, subscribeComposerSubmit } from "@/lib/composerSubmitGate";
import { BUILD_ID } from "@/lib/buildId";

const CURRENT = BUILD_ID;
const STORAGE_KEY = "vg:lastReloadTarget";
const INITIAL_DELAY_MS = 3_000;
const SETTLE_MS = 3_000;

function readMarker(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeMarker(value: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* private mode / storage disabled — reload once without the guard */
  }
}

function clearMarker(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

let inFlight: Promise<boolean> | null = null;
/** A new build is waiting for a message to reach the server. */
let heldForSend = false;
/** Runs for a moment after a dictation or a held send ends; holds every check until it fires. */
let settling: ReturnType<typeof setTimeout> | undefined;

/**
 * Check for a newer deployed build and reload onto it. Resolves true when a
 * reload was started, so callers (TASK-3316: held sends) don't fire requests
 * a reload would cut off. Concurrent callers share one check.
 */
export function checkForNewBuild(): Promise<boolean> {
  if (CURRENT === "dev") return Promise.resolve(false);
  inFlight ??= (async () => {
    if (pageIdle()) {
      return false; // no point checking a backgrounded tab
    }
    try {
      const res = await fetch("/version.json", { cache: "no-store" });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => null)) as
        | { buildId?: string }
        | null;
      const latest = data?.buildId;
      // Ignore missing/dev ids and the no-change case.
      if (!latest || latest === "dev" || latest === CURRENT) return false;
      // Skew guard: already attempted a reload to this exact build and still
      // landed on the old one → stop, wait for a newer build.
      if (readMarker() === latest) return false;
      // TASK-3076: a reload ends a live call. Hold it; the call's end re-checks.
      if (useVoiceCallControls.getState().controls?.inCall) return false;
      // TASK-4056: so does a reply being read aloud or waiting to be; its end re-checks.
      if (isSpeechPending()) return false;
      // TASK-5039: and a dictation, or the message it was sent with; their end re-checks.
      if (isDictationRunning() || settling) return false;
      if (isAnySendGoingOut()) { heldForSend = true; return false; }
      writeMarker(latest);
      window.location.reload();
      return true;
    } catch {
      return false; // transient network error — try again on the next tick
    }
  })().finally(() => { inFlight = null; });
  return inFlight;
}

export function useVersionGate(): void {
  useEffect(() => {
    // Disabled for local dev / unbuilt bundles — there's no deployed version to
    // compare against, and we don't want HMR to trigger reloads.
    if (CURRENT === "dev") return;

    // If we're already running the build a previous tick tried to reach, the
    // reload worked — drop the skew marker so future deploys aren't blocked.
    if (readMarker() === CURRENT) clearMarker();

    const check = () => void checkForNewBuild();
    const initial = setTimeout(check, INITIAL_DELAY_MS);
    const offResync = onAppResync(check, undefined, { spread: true });
    const offCall = useVoiceCallControls.subscribe((state, prev) => {
      if (prev.controls?.inCall && !state.controls?.inCall) check();
    });
    const offSpeech = onSpeechPendingChange((pending) => { if (!pending) check(); });
    // Sending ends a dictation: leave a moment for that send to begin, and for
    // the user to carry on dictating.
    const checkSoon = () => {
      clearTimeout(settling);
      settling = setTimeout(() => { settling = undefined; check(); }, SETTLE_MS);
    };
    const offDictation = onDictationEnd(checkSoon);
    const offSend = subscribeComposerSubmit(() => {
      if (!heldForSend || isAnySendGoingOut()) return;
      heldForSend = false;
      checkSoon();
    });

    return () => {
      clearTimeout(initial);
      clearTimeout(settling);
      settling = undefined;
      offResync();
      offCall();
      offSpeech();
      offDictation();
      offSend();
    };
  }, []);
}
