"use client";

import { Switch } from "@/lib/ui/Switch";
import type { Ref } from "react";
import { ChevronRight, Volume2 } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import { useChatVoiceControls } from "../useChatVoiceControls";
import { botVoice } from "./botVoice";
import { useSpeakToggle } from "./useSpeakToggle";
import { useIsAdmin } from "@/lib/useIsAdmin";

/** TTS settings are admin-only, so anyone else is pointed to an admin. */
const ASK_ADMIN = "Ask an admin to set a voice for this bot.";

export function voiceRowLabel(voiceId: string | null, voices: { id: string; name: string | null }[], loading = false): string {
  if (loading) return "Loading voice…";
  if (!voiceId) return "No voice";
  return voices.find((voice) => voice.id === voiceId)?.name || voiceId;
}

export default function ChatVoiceRow({ selectedBot, onOpen, ref, flush = false }: {
  selectedBot: string;
  /** Under a group heading: drop the top rule (TASK-3019). */
  flush?: boolean;
  onOpen: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const { voice: baseVoice } = botVoice(bot);
  const isAdmin = useIsAdmin();
  const { ttsUp, voiceUnavailableReason, voices, voicesLoading, voiceLoading, effectiveVoiceId } =
    useChatVoiceControls(selectedBot, baseVoice, botLoading);
  const unavailable = !effectiveVoiceId || ttsUp === false;
  const displayLoading = voiceLoading || (voicesLoading && !!effectiveVoiceId && !voices.some((voice) => voice.id === effectiveVoiceId));
  const status = voiceLoading ? "loading" : voiceUnavailableReason
    ? "voice unavailable"
    : ttsUp === null ? "checking service" : ttsUp ? "service ready" : "service offline";
  const label = voiceRowLabel(effectiveVoiceId, voices, displayLoading);
  // TASK-2428: on/off at a glance; the rest of the row still opens the picker.
  const { enabled, toggle } = useSpeakToggle(selectedBot);
  const canToggle = !voiceLoading && !!effectiveVoiceId;

  return (
    <div className={`${flush ? "" : "border-t border-white/5 "}px-3 py-1`}>
      <div className="flex items-center gap-2">
      <button
        ref={ref}
        type="button"
        onClick={onOpen}
        aria-label={`Voice settings, ${label}, ${status}`}
        title={displayLoading ? "Loading voice…" : !effectiveVoiceId ? isAdmin ? "No voice set. Choose a default in TTS settings." : ASK_ADMIN :voiceUnavailableReason ?? status}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
      >
        <Volume2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/75" />
        <span className="text-caption text-white/80 whitespace-nowrap">Speak responses</span>
        <span className="ml-auto flex min-w-0 items-center gap-1.5 text-body text-white/75">
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            ttsUp === null ? "bg-white/40" : unavailable ? "bg-amber-400" : "bg-cyan-400"
          }`} />
          <span className="max-w-[7rem] truncate">{label}</span>
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/40" />
        </span>
      </button>
      <Switch label="Speak responses" title={enabled ? "Speaking responses: on" : "Speaking responses: off"}
        on={canToggle && enabled} disabled={!canToggle} onChange={toggle} className="mx-1" />
      </div>
      {!voiceLoading && !effectiveVoiceId && (
        <span className="block pb-1 pl-5 text-caption text-white/50">{isAdmin ? "Set a default in TTS settings" : ASK_ADMIN}</span>
      )}
    </div>
  );
}
