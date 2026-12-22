"use client";

/**
 * TASK-3562: the composer's Next button and the spoken-reply playback queue.
 * Next shows only while replies wait behind the one playing (count badge) or
 * one is stuck (amber); a click skips to the next reply. Right-click, or press
 * and hold on touch, opens the queue: playing, waiting in play order, then
 * recent skips with why. Rows skip one reply; Clear all empties it.
 * A popover on wide screens, a bottom sheet on phones.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { SkipForward } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import { useBotIcon } from "../useBotIcon";
import { useOptionalVoiceCall } from "../../VoiceCallContext";
import type { OutputArbiterHandle } from "./useOutputArbiter";
import { useNow } from "../agentDock/FloatingAgentPill";
import { useChatStore, type Message } from "../useChatStore";
import { clock, queueView, skipReasonText, type QueueRow } from "./playbackQueueModel";

/** The reply a voice turn speaks, when this page has it loaded. */
function replyFor(messages: Message[], turnToMessageId: Record<string, string>, turnId: string): Message | null {
  const direct = messages.find((m) => m.id === `${turnId}-assistant`);
  if (direct) return direct;
  const userId = turnToMessageId[turnId];
  if (!userId) return null;
  const at = messages.findIndex((m) => m.id === userId);
  const byReply = messages.find((m) => m.role === "assistant" && m.replyToMessageId === userId);
  if (byReply) return byReply;
  return at < 0 ? null : messages.slice(at + 1).find((m) => m.role === "assistant") ?? null;
}

function useReply(botId: string, turnId: string): Message | null {
  const bot = useChatStore((s) => s.bots[botId]);
  return bot ? replyFor(bot.messages, bot.turnToMessageId, turnId) : null;
}

function BotName({ botId }: { botId: string }) {
  const { bot } = useBotBySlug(botId);
  const botIcon = useBotIcon();
  return <b className="font-semibold">{botIcon(botId)} {bot?.name || botId}</b>;
}

function Row({ row, index, onSkip, onOpen }: { row: QueueRow; index?: number; onSkip: () => void; onOpen: (id: string) => void }) {
  const reply = useReply(row.botId, row.turnId);
  const text = reply?.content.replace(/\s+/g, " ").trim();
  const when = row.stuck ?? (row.playing ? clock(row.seconds) : `${row.seconds} s`);
  return (
    <div data-queue-row={row.key} className={`flex min-h-11 items-center gap-2.5 px-3 py-2 ${row.stuck ? "bg-amber-500/10" : ""}`}>
      {index !== undefined && <span className="w-4 shrink-0 text-caption tabular-nums text-[var(--text-tertiary)]">{index}</span>}
      <div className="min-w-0 flex-1">
        <div className="text-label">
          <BotName botId={row.botId} /> <span className={row.stuck ? "text-amber-400" : "text-[var(--text-secondary)]"}>· {row.stuck ? `⚠ ${when}` : when}</span>
        </div>
        {text ? (
          <button type="button" onClick={() => reply?.id && onOpen(reply.id)}
            className="block w-full truncate text-left text-caption text-[var(--text-secondary)] hover:underline">
            “{text}”
          </button>
        ) : null}
      </div>
      <button type="button" onClick={onSkip} aria-label="Skip this reply"
        className="min-h-8 shrink-0 rounded-lg border border-[var(--border-default)] px-2.5 text-caption hover:bg-[var(--surface-hover)]">
        Skip
      </button>
    </div>
  );
}

export default function PlaybackQueueButton() {
  const voice = useOptionalVoiceCall();
  return voice ? <QueueButton handle={voice.outputArbiter} /> : null;
}

function QueueButton({ handle }: { handle: OutputArbiterHandle }) {
  const { arbiter, state } = handle;
  // Where the icon sat when opened; the panel is portaled to <body> so it
  // clears the composer's stacking layer and the bot rail.
  const [anchor, setAnchor] = useState<{ right: number; bottom: number } | null>(null);
  const open = anchor !== null;
  const openQueue = () => {
    const r = rootRef.current?.getBoundingClientRect();
    if (r) setAnchor({ right: Math.max(8, window.innerWidth - r.right), bottom: window.innerHeight - r.top + 8 });
  };
  const panelRef = useRef<HTMLDivElement>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  // Press and hold on touch opens the queue; the click that follows the hold is not a skip.
  const holdRef = useRef<{ timer: number; fired: boolean } | null>(null);
  const endHold = () => { if (holdRef.current) window.clearTimeout(holdRef.current.timer); };
  const busy = Boolean(state.speaking) || state.queued.length > 0;
  // UI clock for the seconds on the rows. The arbiter runs on
  // performance.now(), which is wall time minus the page's timeOrigin.
  const now = useNow(busy) - performance.timeOrigin;
  const view = queueView(state, (key) => arbiter.detail(key), now);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { const t = e.target as Node; if (!rootRef.current?.contains(t) && !panelRef.current?.contains(t)) setAnchor(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setAnchor(null); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  // Only worth an icon when something waits behind the reply or is stuck.
  const shown = view.waiting.length > 0 || view.stuck;
  // The queue emptied: next time it fills, the panel starts closed.
  if (!view.active && open) setAnchor(null);
  if (!shown && !open) return null;
  const openMessage = (botId: string) => (id: string) => { setAnchor(null); navigate(`/chat/${botId}?message=${encodeURIComponent(id)}`); };
  const count = view.waiting.length;
  const label = `Next reply (${count} waiting${view.stuck ? ", one stuck" : ""}). Right-click or hold for the queue`;

  return (
    <div ref={rootRef} data-playback-queue className="relative flex-shrink-0">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (holdRef.current?.fired) { holdRef.current = null; return; }
          arbiter.skip();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          // A touch hold also raises contextmenu: it opens, never toggles shut.
          if (holdRef.current) { endHold(); holdRef.current.fired = true; if (!open) openQueue(); return; }
          if (open) setAnchor(null); else openQueue();
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse") return;
          endHold();
          const hold = { fired: false, timer: 0 };
          hold.timer = window.setTimeout(() => { hold.fired = true; openQueue(); }, 500);
          holdRef.current = hold;
        }}
        onPointerUp={endHold} onPointerCancel={endHold} onPointerLeave={endHold}
        style={{ WebkitTouchCallout: "none" }}
        className={`touch-manipulation relative h-7 w-7 rounded-lg flex items-center justify-center transition-colors active:scale-95 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 ${
          view.stuck ? "text-amber-300" : "text-white/60 hover:text-white/85"}`}>
        <SkipForward aria-hidden="true" className="h-4 w-4 [&>polygon]:fill-current" strokeWidth={1.75} />
        {count > 0 && (
          <span aria-hidden="true" className={`absolute -right-0.5 -top-0.5 min-w-4 rounded-full px-1 text-center text-caption font-semibold leading-4 tabular-nums ${
            view.stuck ? "bg-amber-400 text-slate-900" : "bg-cyan-500 text-slate-900"}`}>{count}</span>
        )}
      </button>
      {anchor && createPortal(
        <div ref={panelRef} role="dialog" aria-label="Playback queue" data-playback-queue-panel
          style={{ "--pq-right": `${anchor.right}px`, "--pq-bottom": `${anchor.bottom}px` } as CSSProperties}
          className="fixed z-[1010] overflow-hidden border border-white/15 bg-slate-900/95 text-white shadow-2xl max-sm:inset-x-0 max-sm:bottom-0 max-sm:rounded-t-2xl max-sm:pb-[env(safe-area-inset-bottom)] sm:bottom-[var(--pq-bottom)] sm:right-[var(--pq-right)] sm:w-[26rem] sm:rounded-xl">
          <div className="flex items-center justify-between border-b border-[var(--border-default)] px-3 py-2.5 text-label font-semibold">
            <span>Playback queue</span>
            <span className="flex gap-2">
              <button type="button" onClick={() => arbiter.clear()} className="min-h-8 rounded-lg border border-[var(--border-default)] px-2.5 text-caption">Clear all</button>
              <button type="button" onClick={() => setAnchor(null)} aria-label="Close" className="min-h-8 min-w-8 rounded-lg text-caption">✕</button>
            </span>
          </div>
          {view.playing && (
            <>
              <div className="px-3 pt-1.5 text-caption uppercase tracking-wide text-[var(--text-tertiary)]">Playing</div>
              <Row row={view.playing} onSkip={() => arbiter.skipTurn(view.playing!.key)} onOpen={openMessage(view.playing.botId)} />
            </>
          )}
          {count > 0 && (
            <>
              <div className="px-3 pt-1.5 text-caption uppercase tracking-wide text-[var(--text-tertiary)]">Waiting, in order</div>
              {view.waiting.map((row, i) => (
                <Row key={row.key} row={row} index={i + 1} onSkip={() => arbiter.skipTurn(row.key)} onOpen={openMessage(row.botId)} />
              ))}
            </>
          )}
          {state.skipped.length > 0 && (
            <div className="border-t border-[var(--border-default)] px-3 py-2 text-caption text-[var(--text-tertiary)]">
              <button type="button" onClick={() => setShowSkipped((v) => !v)} aria-expanded={showSkipped} className="min-h-8">
                {showSkipped ? "▾" : "▸"} Skipped recently ({state.skipped.length})
              </button>
              {showSkipped && state.skipped.map((s) => (
                <div key={`${s.key}:${s.at}`} className="py-0.5">– <BotName botId={s.botId} /> · {skipReasonText(s.reason)} · {new Date(performance.timeOrigin + s.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
