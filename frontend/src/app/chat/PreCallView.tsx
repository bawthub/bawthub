/**
 * TASK-3485: Chat → Voice call opens this pre-call view for the selected bot.
 * Nothing touches the mic or connects until Start call is pressed; then the
 * existing app-shell call engine starts the call and the view steps aside to
 * the bot's chat, where the call capsule lives.
 */
import { useEffect, useRef } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useLocation } from "react-router-dom";
import { Phone, MessageSquare } from "lucide-react";
import { useRouter } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import { useVoiceCallControls } from "../voiceCallControls";
import { callTapBlockedBy } from "../dictation/dictationTapGuard";
import { callStartNote } from "../callAudioDiagnostics";
import { preCallBotOf } from "../_components/chatModes";
import { BotAvatar } from "./BotAvatar";

export function PreCallCard({ name, avatar, busyWith, onStart, onText, startRef, embedded = false }: {
  name: string;
  avatar: React.ReactNode;
  /** Name of the bot a call is already running with, if any. */
  busyWith: string | null;
  onStart: () => void;
  onText: () => void;
  startRef?: React.RefObject<HTMLButtonElement | null>;
  /** Inside a PopupShell, which already supplies the dialog role. */
  embedded?: boolean;
}) {
  return (
    <div role={embedded ? undefined : "dialog"} aria-label={embedded ? undefined : `Voice call with ${name}`} data-pre-call
      className="pointer-events-auto flex w-[min(22rem,calc(100vw-2rem))] flex-col items-center gap-3 rounded-2xl border border-white/10 bg-slate-950/95 px-5 py-6 text-center shadow-2xl backdrop-blur">
      {avatar}
      <div className="text-title font-semibold text-white">{name}</div>
      <p className="text-label text-white/65">
        {busyWith ? `You're already in a call with ${busyWith}. End it to call ${name}.` : "Your mic stays off until you start the call."}
      </p>
      <button ref={startRef} type="button" onClick={onStart} disabled={!!busyWith}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500/90 px-4 text-label font-semibold text-white outline-none hover:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-emerald-200 disabled:opacity-40">
        <Phone aria-hidden="true" className="h-4 w-4" /> Start call
      </button>
      <button type="button" onClick={onText}
        className="flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-label text-white/75 outline-none hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-200/70">
        <MessageSquare aria-hidden="true" className="h-4 w-4" /> Text instead
      </button>
    </div>
  );
}

export default function PreCallView() {
  const location = useLocation();
  const router = useRouter();
  const slug = preCallBotOf(location.pathname, location.search);
  const { bots } = useBots();
  const controls = useVoiceCallControls((s) => s.controls);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  const requestedBot = useVoiceCallControls((s) => s.requestedBot);
  const requestStart = useVoiceCallControls((s) => s.requestStart);
  const chatHref = slug ? `/chat/${encodeURIComponent(slug)}` : null;
  const startRef = useRef<HTMLButtonElement>(null);
  const startedHere = !!slug && ((!!controls?.inCall && controls.callBot === slug) || (startRequested && requestedBot === slug));

  // Once this bot's call is starting or live, the chat (with its capsule) takes over.
  useEffect(() => { if (startedHere && chatHref) router.replace(chatHref); }, [startedHere, chatHref, router]);

  // Land keyboard focus on the first usable action once the view opens.
  useEffect(() => {
    if (!slug || startedHere) return;
    const id = requestAnimationFrame(() => {
      const start = startRef.current;
      if (start && !start.disabled) start.focus({ preventScroll: true });
      else document.querySelector<HTMLButtonElement>("[data-pre-call] button:not([disabled])")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [slug, startedHere]);

  if (!slug || startedHere) return null;
  const bot = bots.find((b) => b.slug === slug);
  const name = bot?.name || slug;
  const otherCall = controls?.inCall && controls.callBot && controls.callBot !== slug ? controls.callBot : null;
  const busyWith = otherCall ? bots.find((b) => b.slug === otherCall)?.name || otherCall : null;

  return (
    <PopupShell
      label={`Voice call with ${name}`}
      onClose={() => chatHref && router.replace(chatHref)}
      zClassName="z-40"
      overlayClassName="bg-black/40"
      panelClassName="!w-auto !overflow-visible !border-0 !bg-transparent !shadow-none"
      dataAttribute="pre-call"
    >
      <PreCallCard
        embedded
        startRef={startRef}
        name={name}
        avatar={<BotAvatar avatar={bot?.avatar} avatarRender={bot?.avatar_render} palette={null} size="hero" />}
        busyWith={busyWith}
        onStart={() => {
          if (startRequested || controls?.inCall) return;
          const blocked = callTapBlockedBy();
          if (blocked) { callStartNote("pre-call", { blocked, bot: slug }); return; }
          requestStart(slug, "pre-call");
        }}
        onText={() => chatHref && router.replace(chatHref)}
      />
    </PopupShell>
  );
}
