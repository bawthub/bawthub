"use client";

/**
 * TASK-4515: carries out a bot's `call_settings` tool in the window running its
 * call. Only that window answers: it claims the request, applies it to the live
 * call and reports the value it reads back. The settings are in callSettingList.
 * TASK-4660: and its `call_action` tool, the same way; those are in callActionList.
 * TASK-4913: asked for in a typed chat, an action runs in the window that sent
 * the message instead, call or not. Mounted once, by AutopilotNavigator.
 */
import { useEffect, useEffectEvent, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppEvent } from "@/lib/appEvents";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { usePreference } from "@/lib/preferences";
import { useBots, visibleBots } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useSpotlight } from "../spotlight/SpotlightContext";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { useVoiceCallControls } from "../voiceCallControls";
import { isFresh } from "./autopilot";
import { runCallAction } from "./callActionList";
import { answerCallSetting, type CallSettingContext, type EarlierValues } from "./callSettingList";
import { readEffort } from "./ReasoningEffortControl";
import { botVoice } from "./voice/botVoice";
import { wasSentHere } from "./voice/speakerClaims";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { voiceOwnSpeed } from "./voice/useRenameVoice";
import { useVoiceFavorites } from "./voice/voiceTags";

interface CallRequest {
  request_id: string;
  bot_id: string;
  ts: number;
  expires_in: number;
}
interface CallSettingEvent extends CallRequest {
  setting?: string | null;
  value?: string | null;
}
interface CallActionEvent extends CallRequest {
  action: string;
  text?: string | null;
  /** The bot's turn has a saved message of the user's own. */
  user_wrote: boolean;
  /** Only the window that sent this message acts; none: the window on the call. */
  message_id?: string | null;
}

const isCallRequest = (value: unknown): value is CallRequest => {
  const v = value as Partial<CallRequest> | null;
  return !!v && typeof v.request_id === "string" && typeof v.bot_id === "string";
};

const SEEN_LIMIT = 50;
/** Kept across calls in this window, so "put it back" still works after a redial. */
const earlier: EarlierValues = new Map();

const NO_OVERRIDES: Record<string, string> = {};

/** This window's live call with `bot`, read now. */
const callWith = (bot: string) => {
  const call = useVoiceCallControls.getState().localControls;
  return call?.inCall && call.callBot === bot ? call : null;
};

/** True only when the server took it: a request the tool gave up on changes nothing. */
async function report(event: CallRequest, body: { claimed: true } | { answer: unknown }): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/ui/call-setting/${encodeURIComponent(event.request_id)}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bot_id: event.bot_id, ...body }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export default function CallSettingRequests() {
  const queryClient = useQueryClient();
  const { bots } = useBots({ includeInactive: true });
  const isAdmin = useIsAdmin();
  const url = useBackendServerUrl();
  const { setVolume } = useChatVoicePrefs("");
  const [workingTone, setWorkingTone] = usePreference(ACCOUNT_PREF_KEYS.callWorkingTone, true);
  const favorites = useVoiceFavorites();
  const { open, openWith } = useSpotlight();
  const [overrides] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);

  // Read through a ref: a request outlives the render it arrived in, and reads its change back.
  const latest = useRef({ bots, isAdmin, url, setVolume, workingTone, setWorkingTone, favorites, overrides });
  useEffect(() => { latest.current = { bots, isAdmin, url, setVolume, workingTone, setWorkingTone, favorites, overrides }; });

  const seen = useRef<string[]>([]);
  /** One at a time: two changes in one turn must not read each other's half-done state. */
  const queue = useRef(Promise.resolve());

  const act = (event: CallActionEvent) => {
    const onCall = !!callWith(event.bot_id);
    if (!event.message_id && !onCall) return { error: "The call ended." };
    // A private conversation's messages are never saved, and only the user writes in one.
    if (!event.message_id && !event.user_wrote && !useVoiceCallControls.getState().callThread) return { error: "The user did not ask for this in this turn, so nothing was done." };
    return runCallAction(event.action, { bot: event.bot_id, onCall, text: event.text ?? "", bots: visibleBots(latest.current.bots), openSearch: (words) => (words ? openWith(words) : open()) });
  };

  const set = async (event: CallSettingEvent) => {
    const ctx: CallSettingContext = {
      call: () => {
        const call = callWith(event.bot_id);
        if (!call) throw new Error("The call ended.");
        return call;
      },
      saveVolume: (volume) => latest.current.setVolume(volume),
      workingTone: () => latest.current.workingTone,
      saveWorkingTone: (on) => latest.current.setWorkingTone(on),
      isStarred: (key) => latest.current.favorites.has(key),
      ownSpeed: (path) => voiceOwnSpeed(latest.current.url, path),
      takenVoices: () => new Set(visibleBots(latest.current.bots)
        .filter((b) => b.slug !== event.bot_id)
        .flatMap((b) => latest.current.overrides[b.slug] ?? botVoice(b).voice ?? [])),
      effort: (bot) => readEffort(queryClient, latest.current.bots.find((b) => b.slug === bot), latest.current.isAdmin),
    };
    return answerCallSetting(event, ctx, earlier);
  };

  const run = async <E extends CallRequest>(event: E, isHere: boolean, carryOut: (event: E) => unknown) => {
    if (!isHere || !isFresh(event, Date.now()) || !(await report(event, { claimed: true }))) return;
    const answer = await Promise.resolve().then(() => carryOut(event))
      .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    await report(event, { answer });
  };

  const receive = useEffectEvent((detail: unknown, kind: "action" | "setting") => {
    if (!isCallRequest(detail) || seen.current.includes(detail.request_id)) return;
    seen.current = [...seen.current.slice(1 - SEEN_LIMIT), detail.request_id];
    queue.current = queue.current.then(() => {
      const onCall = !!callWith(detail.bot_id);
      if (kind === "setting") return run(detail as CallSettingEvent, onCall, set);
      const event = detail as CallActionEvent;
      return run(event, event.message_id ? wasSentHere(event.message_id) : onCall, act);
    });
  });
  useEffect(() => onAppEvent("app:call-setting", (detail) => receive(detail, "setting")), []);
  useEffect(() => onAppEvent("app:call-action", (detail) => receive(detail, "action")), []);

  return null;
}
