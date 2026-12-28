"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { matchRoutes } from "react-router-dom";
import { useRouter } from "@/lib/routing";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { useVoiceCallControls } from "@/app/voiceCallControls";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { SPLIT_WIDE_QUERY, useSplitView } from "./useSplitView";
import {
  ackUiNavigate,
  isFresh,
  isUiNavigateEvent,
  runAutopilot,
  showsArtifactPopup,
  showsTaskPopup,
  type AutopilotView,
} from "./autopilot";
import { onAppEvent } from "@/lib/appEvents";

const SEEN_LIMIT = 50;
/** How long an in-place popup may take to reach the URL. */
const POPUP_URL_WAIT_MS = 1500;

async function popupInUrl(shows: (search: string) => boolean): Promise<void> {
  const deadline = Date.now() + POPUP_URL_WAIT_MS;
  while (!shows(window.location.search) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Whether a real page answers `path`, not the "not found" one. */
async function hasPage(path: string): Promise<boolean> {
  // Imported when asked: the routes themselves mount this component.
  const { routes } = await import("@/routes");
  const match = matchRoutes(routes, new URL(path, window.location.origin))?.at(-1);
  return !!match && match.route.path !== "*";
}

/** This tab's live state; read at call time, never from a render closure. */
function liveView(): AutopilotView {
  const split = useSplitView.getState();
  const { localControls, remoteControls } = useVoiceCallControls.getState();
  return {
    pathname: window.location.pathname,
    wide: window.matchMedia(SPLIT_WIDE_QUERY).matches,
    pinnedBot: split.pinnedBot,
    autopilotOff: split.autopilotOff,
    // The floating avatar window runs the computer's call but has no pages to open.
    callHere: localControls?.inCall && !DESKTOP_AVATAR ? localControls.callBot : null,
    callBeside: remoteControls?.inCall ? remoteControls.callBot : null,
  };
}

/**
 * Carries out a bot's `ui_navigate` in this tab (TASK-2626). Mounted once inside
 * the router. It acts only on the event; it never re-asserts a page, so the
 * user's own navigation always wins, and it pushes history so Back returns.
 * The claim/re-check/confirm sequence lives in `runAutopilot`.
 */
export default function AutopilotNavigator() {
  const router = useRouter();
  const seen = useRef<string[]>([]);

  const handle = useEffectEvent(async (detail: unknown) => {
    if (!isUiNavigateEvent(detail) || seen.current.includes(detail.request_id)) return;
    seen.current = [...seen.current.slice(-(SEEN_LIMIT - 1)), detail.request_id];
    if (!isFresh(detail, Date.now())) return;
    await runAutopilot(detail, {
      view: liveView,
      ack: (outcome) => ackUiNavigate(detail.request_id, detail.bot_id, outcome),
      hasPage,
      pin: (bot) => useSplitView.getState().setPinnedBot(bot),
      push: async (path) => {
        router.push(path);
        // Give the router a turn to commit before reading the location.
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      // Each shared popup pushes its own history entry, so Back closes it.
      openTask: (task) => {
        useTaskModalStore.getState().openTask(task);
        return popupInUrl((search) => showsTaskPopup(search, task));
      },
      openArtifact: (id) => {
        // From the pinned chat it opens beside it, as a tap there would.
        const pinned = useSplitView.getState().pinnedBot === detail.bot_id;
        openArtifactPopup(id, pinned ? document.querySelector("[data-lead-pane]") : null);
        return popupInUrl((search) => showsArtifactPopup(search, id));
      },
      location: () => window.location.pathname + window.location.search + window.location.hash,
    });
  });

  useEffect(() => {
    return onAppEvent("app:ui-navigate", (detail) => void handle(detail));
  }, []);

  return null;
}
