"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { useRouter } from "@/lib/routing";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { SPLIT_WIDE_QUERY, useSplitView } from "./useSplitView";
import {
  UI_NAVIGATE_WINDOW_EVENT,
  ackUiNavigate,
  isFresh,
  isUiNavigateEvent,
  runAutopilot,
  showsTaskPopup,
  type AutopilotView,
} from "./autopilot";

const SEEN_LIMIT = 50;
/** How long an in-place task popup may take to reach the URL. */
const POPUP_URL_WAIT_MS = 1500;

/** This tab's live state; read at call time, never from a render closure. */
function liveView(): AutopilotView {
  const split = useSplitView.getState();
  return {
    pathname: window.location.pathname,
    wide: window.matchMedia(SPLIT_WIDE_QUERY).matches,
    pinnedBot: split.pinnedBot,
    autopilotOff: split.autopilotOff,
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

  const handle = useEffectEvent(async (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (!isUiNavigateEvent(detail) || seen.current.includes(detail.request_id)) return;
    seen.current = [...seen.current.slice(-(SEEN_LIMIT - 1)), detail.request_id];
    if (!isFresh(detail, Date.now())) return;
    await runAutopilot(detail, {
      view: liveView,
      ack: (outcome) => ackUiNavigate(detail.request_id, detail.bot_id, outcome),
      pin: (bot) => useSplitView.getState().setPinnedBot(bot),
      push: async (path) => {
        router.push(path);
        // Give the router a turn to commit before reading the location.
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      openTask: async (task) => {
        // The shared popup pushes its own `?taskModal=` entry, so Back closes it.
        useTaskModalStore.getState().openTask(task);
        const deadline = Date.now() + POPUP_URL_WAIT_MS;
        while (!showsTaskPopup(window.location.search, task) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      },
      location: () => window.location.pathname + window.location.search + window.location.hash,
    });
  });

  useEffect(() => {
    const onNavigate = (event: Event) => void handle(event);
    window.addEventListener(UI_NAVIGATE_WINDOW_EVENT, onNavigate);
    return () => window.removeEventListener(UI_NAVIGATE_WINDOW_EVENT, onNavigate);
  }, []);

  return null;
}
