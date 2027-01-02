"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChatStream } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";
import { useInFlightTurn } from "./useMessageStreamState";
import { useTurnActivity } from "./reasoning/useTurnActivity";
import type { ActiveReasoningView } from "./reasoning/useActiveReasoning";
import { useLatestBotUpstreamStatus } from "./status/liveUpstreamStatus";
import { composerTurnStatus, type ComposerTurnStatus as TurnStatus, type ComposerTurnTone } from "./status/composerTurnStatus";
import { formatTurnElapsed } from "./composerStatusFormat";
import ComposerTurnLine, { useComposerTurnFailed } from "./ComposerTurnLine";
import ComposerVoiceLine, { callVoiceAnalyser } from "./ComposerVoiceLine";
import { useOptionalVoiceCall } from "../VoiceCallContext";
import { useVoiceCallControls } from "../voiceCallControls";
import { useVoicePlaybackStore } from "./voice/voicePlaybackStore";
import { useBotBySlug } from "@/lib/useBots";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useSideChats } from "./sideChat/sideChatStore";
import type { ChatLane } from "./sideChat/lanes";
import { useJobsList } from "./viewport/backgroundJobsPane";
import "./ComposerTurnStatus.css";

const NO_RESUMED_STARTS: Record<string, number> = {};

const TONE: Record<ComposerTurnTone, { dot: string; text: string }> = {
  busy: { dot: "bg-cyan-300", text: "text-white/70" },
  attention: { dot: "bg-amber-400", text: "text-amber-200" },
};

/** The running turn's message id on this pane: the live stream, else the
 * server phase, else a resumed turn found by the history scan. */
function useRunningTurn(botId: string, lane?: ChatLane) {
  const { streams } = useChatStream();
  const sideMessages = useSideChats((s) => s.sideMessages);
  const sideTurns = useSideChats((s) => s.sideTurns);
  // TASK-3888: with a side chat open, only the reply of the chat being written to.
  const accept = useMemo(() => lane && ((turnId: string) => !!sideTurns[turnId] === (lane === "side")), [lane, sideTurns]);
  const mine = useCallback((messageId: string) => !lane || !!sideMessages[messageId] === (lane === "side"), [lane, sideMessages]);
  const phase = useLatestBotUpstreamStatus(botId, accept);
  const resumed = useChatStore((s) => s.bots[botId]?.partialStartedAtByUserMsgId ?? NO_RESUMED_STARTS);
  const stream = useMemo(() => Object.values(streams)
    .filter((s) => s.botId === botId && (s.status === "streaming" || s.status === "admitting") && mine(s.userMessageId))
    .sort((a, b) => b.startedAt - a.startedAt)[0] ?? null, [streams, botId, mine]);
  const resumedId = useMemo(() => Object.entries(resumed).filter(([id]) => mine(id)).sort((a, b) => b[1] - a[1])[0]?.[0], [resumed, mine]);
  const userMessageId = stream?.userMessageId ?? phase?.userMessageId ?? resumedId;
  return {
    userMessageId,
    phase: phase && (!userMessageId || phase.userMessageId === userMessageId) ? phase : null,
    pendingActivity: stream && userMessageId ? stream.pendingActivity[userMessageId] : undefined,
  };
}

/** TASK-3227: a running turn's live status as a chip INSIDE the text row,
 * right-aligned just left of Send/Stop: dot, words, and how long THIS status
 * has shown (from 2 s; the whole turn's time is on Stop). It is as wide as its
 * content up to 75% of the typing space (the row without Send/Stop); words that
 * don't fit are shortened, then ellipsized (press it for the full text). While
 * the box holds a draft it is hidden so it never competes with typing; only a
 * screen-reader copy stays. The composer's lit top
 * edge (ComposerTurnLine, TASK-3237) is the bot's colour in every state, and
 * stays lit after a failed turn until the next one starts. Render it as a child of the
 * typing space, keyed by bot. */
export default function ComposerTurnStatus({ botId, draft, active, lane }: {
  botId: string; draft: string; active: boolean;
  /** The chat being written to, while a side chat is open (TASK-3888). */
  lane?: ChatLane;
}): React.ReactElement | null {
  const failed = useComposerTurnFailed(botId, active);
  // TASK-3489: the working and voice lines are the bot's own colour (its
  // light text shade, so a dark bot colour still glows on the dark composer).
  const { bot } = useBotBySlug(botId);
  const colorMap = useBotColors();
  const lineColor = useMemo(() => getPalette(colorMap, bot?.color).typingColor, [colorMap, bot?.color]);
  // TASK-3489: while this pane's reply is spoken, the edge is the voice line
  // instead (a muted bot never speaks, so it never shows one).
  // TASK-3667: a bubble read aloud lights the line too; both play through the same output.
  const streamSpeaking = useVoicePlaybackStore((s) => !!s.stream[botId]?.speaking);
  const bubbleSpeaking = useVoicePlaybackStore((s) => !!s.bubble[botId]?.speaking);
  const readAloud = useVoicePlaybackStore((s) => (streamSpeaking ? s.stream[botId]?.getAnalyser : bubbleSpeaking ? s.bubble[botId]?.getAnalyser : null));
  // botSpeaking follows queued audio; botHeard stays true during tool pauses.
  const call = useOptionalVoiceCall();
  const speaking = useVoiceCallControls((s) => s.botSpeaking);
  const analyser = callVoiceAnalyser(botId, speaking, call);
  const getCallAnalyser = useCallback(() => analyser, [analyser]);
  const getAnalyser = analyser ? getCallAnalyser : readAloud;
  const voiceLine = getAnalyser ? <ComposerVoiceLine getAnalyser={getAnalyser} color={lineColor} /> : null;
  if (active) return <ActiveTurnStatus botId={botId} draft={draft} voiceLine={voiceLine} lineColor={lineColor} lane={lane} />;
  return voiceLine ?? (failed ? <ComposerTurnLine tone="error" color={lineColor} /> : null);
}

function ActiveTurnStatus({ botId, draft, voiceLine, lineColor, lane }: { botId: string; draft: string; voiceLine: React.ReactElement | null; lineColor: string; lane?: ChatLane }): React.ReactElement {
  const { userMessageId, phase, pendingActivity } = useRunningTurn(botId, lane);
  const live = useInFlightTurn(botId, userMessageId);
  const view = useMemo<ActiveReasoningView | null>(() => userMessageId ? {
    userMessageId, turnId: phase?.turnId, live: true, reasoning: "", reasoningUpdatedAt: 0,
    pendingActivity,
  } : null, [userMessageId, phase?.turnId, pendingActivity]);
  const activity = useTurnActivity(botId, view);
  // TASK-4625: the list under the reply already names what the turn waits on.
  const jobsList = useJobsList(phase?.turnId);
  const [tick, setTick] = useState(() => ({ key: "", now: Date.now(), shownFor: 0 }));
  const turnStatus = composerTurnStatus({ activity, phase, jobs: jobsList?.names, writing: !!live.content.trim(), now: tick.now });
  // With two chats open the chip says whose reply this is; a wait on the user keeps its own words.
  const status = lane && turnStatus.tone === "busy"
    ? { ...turnStatus, label: lane === "side" ? "Side replying" : "Main working", shortLabel: undefined, key: `lane:${lane}`, since: undefined }
    : turnStatus;
  // The chip times the CURRENT status (the whole turn's time is on Stop): the
  // clock restarts whenever the status changes, and shows from 2 s. A status with
  // a server start time counts from there, so a reload keeps it.
  useEffect(() => {
    const start = status.since ?? Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      setTick({ key: status.key, now, shownFor: now - start });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status.key, status.since]);
  const shownFor = tick.key === status.key ? tick.shownFor : 0;
  const elapsed = shownFor >= 2000 ? formatTurnElapsed(shownFor) : "";
  return <>
    {/* Positioned against the composer panel (the text row is static). */}
    {voiceLine ?? <ComposerTurnLine tone={status.tone} color={lineColor} />}
    {draft.trim() || (jobsList?.onScreen && phase?.phase === "waiting_background" && status.since === phase.since * 1000)
      ? <span role="status" aria-live="polite" className="sr-only">{status.label}</span>
      : <StatusChip status={status} elapsed={elapsed} beat={Math.floor(shownFor / 1000) % 2 === 1} />}
  </>;
}

/** The chip shows the full label whenever it fits its cap, else the short one.
 * An invisible copy of the full chip is measured against the real typing space,
 * so split screen, folding and rotation all count. The copy always holds room
 * for a 00:00 clock, so the ticking clock can't flip the words back and forth.
 *
 * TASK-3866: it is a button. Pressing it grows the pill upward over the chat to
 * the whole label; pressing again, pressing elsewhere or Escape closes it. Its
 * slot in the row keeps the closed width meanwhile, so nothing beside it moves.
 *
 * `beat` flips with the clock; it moves the dot once the page is idle. */
export function StatusChip({ status, elapsed, beat = false }: { status: Pick<TurnStatus, "label" | "shortLabel" | "tone">; elapsed: string; beat?: boolean }): React.ReactElement {
  const { label, shortLabel } = status;
  const slotRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  const [spaceWidth, setSpaceWidth] = useState(0);
  const [heldWidth, setHeldWidth] = useState<number | null>(null);
  const open = heldWidth !== null;
  const clockRoom = elapsed.length > 5 ? elapsed.replace(/\d/g, "0") : "00:00";
  useLayoutEffect(() => {
    const probe = probeRef.current;
    const space = slotRef.current?.parentElement;
    if (!space) return;
    const measure = () => {
      setSpaceWidth(space.clientWidth);
      if (probe) setFits(probe.offsetWidth <= space.clientWidth * 0.75);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(space);
    if (probe) observer.observe(probe);
    return () => observer.disconnect();
  }, [label, shortLabel, clockRoom]);
  useEffect(() => {
    const slot = slotRef.current;
    const view = slot?.ownerDocument.defaultView;
    if (!open || !slot || !view) return;
    const close = () => setHeldWidth(null);
    const onPointerDown = (event: Event) => { if (!slot.contains(event.target as Node)) close(); };
    view.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => view.removeEventListener("pointerdown", onPointerDown, { capture: true });
  }, [open]);
  useOverlayEscape(open, () => setHeldWidth(null), { within: slotRef });
  const scrollWithArrows = (event: React.KeyboardEvent) => {
    if (!open || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    textRef.current?.scrollBy({ top: event.key === "ArrowUp" ? -32 : 32 });
  };
  const tone = TONE[status.tone];
  return (
    <div ref={slotRef} data-composer-turn-slot="" className="relative mb-1.5 h-[30px] min-w-0 max-w-[75%] shrink" style={open ? { width: heldWidth } : undefined}>
      <span role="status" aria-live="polite" className="sr-only">{label}</span>
      <button type="button" aria-expanded={open} aria-label={label}
        title={open ? undefined : elapsed ? `${label} · ${elapsed}` : label}
        // Keeps focus (and a phone's keyboard) exactly as it was.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setHeldWidth(open ? null : slotRef.current?.offsetWidth ?? 0)}
        onKeyDown={scrollWithArrows}
        style={open ? { maxWidth: `min(32rem, ${spaceWidth}px)` } : undefined}
        className={`cursor-pointer text-left outline-none before:absolute before:inset-x-0 before:-inset-y-[3px] focus-visible:ring-2 focus-visible:ring-[var(--focus-border)] ${open
          ? "composer-turn-open absolute bottom-0 right-0 z-30 block w-max min-w-full rounded-[15px]"
          : "relative block h-[30px] w-full rounded-full"}`}>
        <span data-composer-turn-status={status.tone} data-beat={beat || undefined}
          className={`composer-turn-status flex min-w-0 gap-1.5 px-2.5 text-caption leading-4 ${open
            ? "items-end rounded-[15px] bg-[var(--surface)] py-[7px] shadow-xl ring-1 ring-inset ring-white/15"
            : "h-[30px] items-center rounded-full bg-white/[0.06]"}`}>
          <span aria-hidden="true" className={`composer-turn-dot h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot} ${open ? "mt-[5px] self-start" : ""}`} />
          <span ref={textRef} aria-hidden="true" data-composer-turn-label=""
            className={`min-w-0 ${tone.text} ${open
              ? "max-h-[min(40dvh,16rem)] flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere]"
              : "truncate"}`}>{!open && shortLabel && !fits ? shortLabel : label}</span>
          {elapsed && <span aria-hidden="true" className="shrink-0 whitespace-nowrap font-mono tabular-nums text-white/45">· {elapsed}</span>}
          {shortLabel && <span ref={probeRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-1.5 whitespace-nowrap px-2.5">
            <span className="w-1.5 shrink-0" />
            <span>{label}</span>
            <span className="font-mono tabular-nums">· {clockRoom}</span>
          </span>}
        </span>
      </button>
    </div>
  );
}
