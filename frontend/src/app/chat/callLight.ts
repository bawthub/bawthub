/**
 * TASK-3046: the call's state as the composer shows it, a light colour plus
 * placeholder words, for the composer of the call's own chat.
 */
import { useEffect, useState, type RefObject } from "react";
import type { ConversationPhase } from "@/lib/wire/voice";
import { callStallNotice, useVoiceCallControls } from "../voiceCallControls";
import { useNoMicSignal } from "../audioDeviceView";
import { useBotBySlug } from "@/lib/useBots";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "@/lib/bots/useBotColors";

export type CallLight = "connecting" | "reconnecting" | "listening" | "talking" | "review" | "thinking" | "speaking" | "muted" | "paused" | "stalled" | "ending" | "ended" | "endFailed";

export function callLight({ starting, reconnecting = false, muted, phase, hearing, paused = false, stalled = false }: { starting: boolean; reconnecting?: boolean; muted: boolean; phase: ConversationPhase; hearing: boolean; paused?: boolean; stalled?: boolean }): CallLight {
  if (starting) return "connecting";
  if (reconnecting) return "reconnecting";
  if (muted) return "muted";
  if (stalled) return "stalled";
  if (paused && phase === "listening") return "paused";
  switch (phase) {
    case "captured":
      return "talking";
    case "review":
      return "review";
    case "waiting_llm":
    case "streaming_text":
      return "thinking";
    case "speaking_tts":
      return "speaking";
    default:
      return hearing ? "talking" : "listening";
  }
}

/** The state in words, for screen readers and first-time users. */
export function callPlaceholder(light: CallLight, bot: string, keyword?: string, keywordOff = false): string {
  switch (light) {
    case "ending":
      return "Ending the call…";
    case "ended":
      return "Call ended";
    case "endFailed":
      return "Mic off. Tap End to retry.";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "muted":
      return "You're muted";
    case "paused":
      return `Paused. ${bot} waits`;
    case "talking":
      return "Hearing you…";
    case "review":
      if (!keyword) return "Sending in a moment…";
      return keywordOff ? "Not sent. Press Send now" : `Not sent. Say “${keyword}”`;
    case "thinking":
      return `${bot} is thinking…`;
    case "speaking":
      return `${bot} is talking…`;
    default:
      return "Listening. Talk or type…";
  }
}

/** The light and placeholder for `bot`'s composer, or null when its call isn't on screen. */
export function useCallLight(bot: string): { light: CallLight; placeholder: string } | null {
  const controls = useVoiceCallControls((s) => s.controls);
  const ending = useVoiceCallControls((s) => s.ending);
  const hangUpFailed = useVoiceCallControls((s) => s.hangUpFailed);
  const requested = useVoiceCallControls((s) => s.startRequested && s.requestedBot === bot);
  const hearing = useVoiceCallControls((s) => !!s.liveUserText);
  const keyword = useVoiceCallControls((s) => s.pendingSubmit?.keyword);
  const noSignal = useNoMicSignal();
  const mine = controls?.callBot === bot || (!controls?.callBot && requested);
  // The call time when the current phase began, for the stall notice (render-time "previous value").
  const phaseNow = controls?.conversationPhase;
  const [mark, setMark] = useState({ phase: phaseNow, at: controls?.callDuration ?? 0 });
  if (mark.phase !== phaseNow) setMark({ phase: phaseNow, at: controls?.callDuration ?? 0 });
  if (ending?.controls.callBot === bot) {
    const light = ending.over ? "ended" : "ending";
    return { light, placeholder: callPlaceholder(light, bot) };
  }
  if (!controls || !mine || (!controls.inCall && !controls.isStarting && !requested)) return null;
  if (hangUpFailed) return { light: "endFailed", placeholder: callPlaceholder("endFailed", bot) };
  const label = controls.botLabel || bot;
  const inPhase = Math.max(0, controls.callDuration - mark.at);
  const stall = controls.inCall ? callStallNotice(controls.conversationPhase, inPhase, label) : null;
  const light = callLight({ starting: !controls.inCall, reconnecting: controls.reconnecting, muted: controls.isMuted, phase: controls.conversationPhase, hearing, paused: controls.isPaused, stalled: !!stall });
  // Short so it fits the 390 px row; the amber light carries the rest.
  return { light, placeholder: stall ? `No answer for ${inPhase}s` : callPlaceholder(light, label, keyword, controls.isPaused || noSignal) };
}

/** Puts the bot's colour on `target` as --call-bot (the "bot speaking" light); mounted only in a call. */
export function CallBotColor({ bot, target }: { bot: string; target: RefObject<HTMLElement | null> }) {
  const { bot: profile } = useBotBySlug(bot);
  const colors = useBotColors();
  const hex = getPalette(colors, profile?.color).hex;
  useEffect(() => {
    const el = target.current;
    if (!el || !hex) return;
    el.style.setProperty("--call-bot", hex);
    return () => {
      el.style.removeProperty("--call-bot");
    };
  }, [target, hex]);
  return null;
}
