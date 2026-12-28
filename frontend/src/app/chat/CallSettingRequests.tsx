"use client";

/**
 * TASK-4515: carries out a bot's `call_settings` tool in the window running its
 * call. Only that window answers: it claims the request, applies it to the live
 * call and reports the value it reads back. The settings are in callSettingList.
 */
import { useEffect, useEffectEvent, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppEvent } from "@/lib/appEvents";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { usePreference } from "@/lib/preferences";
import { useBots, visibleBots } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { useVoiceCallControls } from "../voiceCallControls";
import { isFresh } from "./autopilot";
import { answerCallSetting, type CallSettingContext, type EarlierValues } from "./callSettingList";
import { readEffort } from "./ReasoningEffortControl";
import { botVoice } from "./voice/botVoice";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { voiceOwnSpeed } from "./voice/useRenameVoice";
import { useVoiceFavorites } from "./voice/voiceTags";

interface CallSettingEvent {
  request_id: string;
  bot_id: string;
  setting?: string | null;
  value?: string | null;
  ts: number;
  expires_in: number;
}

const isCallSettingEvent = (value: unknown): value is CallSettingEvent => {
  const v = value as Partial<CallSettingEvent> | null;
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
async function report(event: CallSettingEvent, body: { claimed: true } | { answer: unknown }): Promise<boolean> {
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
  const [overrides] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);

  // Read through a ref: a request outlives the render it arrived in, and reads its change back.
  const latest = useRef({ bots, isAdmin, url, setVolume, workingTone, setWorkingTone, favorites, overrides });
  useEffect(() => { latest.current = { bots, isAdmin, url, setVolume, workingTone, setWorkingTone, favorites, overrides }; });

  const seen = useRef<string[]>([]);
  /** One at a time: two changes in one turn must not read each other's half-done state. */
  const queue = useRef(Promise.resolve());

  const run = async (event: CallSettingEvent) => {
    if (!callWith(event.bot_id) || !isFresh(event, Date.now()) || !(await report(event, { claimed: true }))) return;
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
    const answer = await answerCallSetting(event, ctx, earlier)
      .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    await report(event, { answer });
  };

  const receive = useEffectEvent((detail: unknown) => {
    if (!isCallSettingEvent(detail) || seen.current.includes(detail.request_id)) return;
    seen.current = [...seen.current.slice(1 - SEEN_LIMIT), detail.request_id];
    queue.current = queue.current.then(() => run(detail));
  });
  useEffect(() => onAppEvent("app:call-setting", (detail) => receive(detail)), []);

  return null;
}
