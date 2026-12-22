"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChatStream } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";
import { useInFlightTurn } from "./useMessageStreamState";
import { useTurnActivity } from "./reasoning/useTurnActivity";
import type { ActiveReasoningView } from "./reasoning/useActiveReasoning";
import { useLatestBotUpstreamStatus } from "./status/liveUpstreamStatus";
import { composerTurnStatus, type ComposerTurnStatus as TurnStatus, type ComposerTurnTone } from "./status/composerTurnStatus";
import { formatTurnElapsed } from "./composerStatusFormat";
import ComposerTurnLine, { useComposerTurnFailed } from "./ComposerTurnLine";
import ComposerVoiceLine from "./ComposerVoiceLine";
import { useVoicePlaybackStore } from "./voice/voicePlaybackStore";
import { useBotBySlug } from "@/lib/useBots";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "./useBotColors";
import "./ComposerTurnStatus.css";

const NO_RESUMED_STARTS: Record<string, number> = {};

const TONE: Record<ComposerTurnTone, { dot: string; text: string }> = {
  busy: { dot: "bg-cyan-300", text: "text-white/70" },
  attention: { dot: "bg-amber-400", text: "text-amber-200" },
};

/** The running turn's message id on this pane: the live stream, else the
 * server phase, else a resumed turn found by the history scan. */
function useRunningTurn(botId: string) {
  const { streams } = useChatStream();
  const phase = useLatestBotUpstreamStatus(botId);
  const resumed = useChatStore((s) => s.bots[botId]?.partialStartedAtByUserMsgId ?? NO_RESUMED_STARTS);
  const stream = useMemo(() => Object.values(streams)
    .filter((s) => s.botId === botId && (s.status === "streaming" || s.status === "admitting"))
    .sort((a, b) => b.startedAt - a.startedAt)[0] ?? null, [streams, botId]);
  const resumedId = useMemo(() => Object.entries(resumed).sort((a, b) => b[1] - a[1])[0]?.[0], [resumed]);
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
 * don't fit are shortened, then ellipsized (full text in title). While
 * the box holds a draft it is hidden so it never competes with typing; only a
 * screen-reader copy stays. The composer's lit top
 * edge (ComposerTurnLine, TASK-3237) is the bot's colour in every state, and
 * stays lit after a failed turn until the next one starts. Render it as a child of the
 * typing space, keyed by bot. */
export default function ComposerTurnStatus({ botId, draft, active }: { botId: string; draft: string; active: boolean }): React.ReactElement | null {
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
  const speaking = streamSpeaking || bubbleSpeaking;
  const getAnalyser = useVoicePlaybackStore((s) => (streamSpeaking ? s.stream[botId]?.getAnalyser : s.bubble[botId]?.getAnalyser));
  const voiceLine = speaking && getAnalyser ? <ComposerVoiceLine getAnalyser={getAnalyser} color={lineColor} /> : null;
  if (active) return <ActiveTurnStatus botId={botId} draft={draft} voiceLine={voiceLine} lineColor={lineColor} />;
  return voiceLine ?? (failed ? <ComposerTurnLine tone="error" color={lineColor} /> : null);
}

function ActiveTurnStatus({ botId, draft, voiceLine, lineColor }: { botId: string; draft: string; voiceLine: React.ReactElement | null; lineColor: string }): React.ReactElement {
  const { userMessageId, phase, pendingActivity } = useRunningTurn(botId);
  const live = useInFlightTurn(botId, userMessageId);
  const view = useMemo<ActiveReasoningView | null>(() => userMessageId ? {
    userMessageId, turnId: phase?.turnId, live: true, reasoning: "", reasoningUpdatedAt: 0,
    reasoningBreakOffsets: [], pendingActivity,
  } : null, [userMessageId, phase?.turnId, pendingActivity]);
  const activity = useTurnActivity(botId, view);
  const [tick, setTick] = useState(() => ({ key: "", now: Date.now(), shownFor: 0 }));
  const status = composerTurnStatus({ activity, phase, writing: !!live.content.trim(), now: tick.now });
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
    {draft.trim()
      ? <span role="status" aria-live="polite" className="sr-only">{status.label}</span>
      : <StatusChip status={status} elapsed={elapsed} />}
  </>;
}

/** The chip shows the full label whenever it fits its cap, else the short one.
 * An invisible copy of the full chip is measured against the real typing space,
 * so split screen, folding and rotation all count. The copy always holds room
 * for a 00:00 clock, so the ticking clock can't flip the words back and forth. */
function StatusChip({ status, elapsed }: { status: TurnStatus; elapsed: string }): React.ReactElement {
  const { label, shortLabel } = status;
  const chipRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  const clockRoom = elapsed.length > 5 ? elapsed.replace(/\d/g, "0") : "00:00";
  useLayoutEffect(() => {
    const chip = chipRef.current;
    const probe = probeRef.current;
    const space = chip?.parentElement;
    if (!chip || !probe || !space) return;
    const measure = () => setFits(probe.offsetWidth <= space.clientWidth * 0.75);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(space);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [label, shortLabel, clockRoom]);
  const tone = TONE[status.tone];
  return (
    <div ref={chipRef} data-composer-turn-status={status.tone} data-idle-keep="" title={elapsed ? `${label} · ${elapsed}` : label}
      className="composer-turn-status mb-1.5 flex h-[30px] min-w-0 max-w-[75%] shrink items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 text-caption leading-4">
      <span role="status" aria-live="polite" className="sr-only">{label}</span>
      <span aria-hidden="true" className={`composer-turn-dot h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} />
      <span aria-hidden="true" data-composer-turn-label="" className={`min-w-0 truncate ${tone.text}`}>{shortLabel && !fits ? shortLabel : label}</span>
      {elapsed && <span aria-hidden="true" className="shrink-0 whitespace-nowrap font-mono tabular-nums text-white/45">· {elapsed}</span>}
      {shortLabel && <span ref={probeRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-1.5 whitespace-nowrap px-2.5">
        <span className="w-1.5 shrink-0" />
        <span>{label}</span>
        <span className="font-mono tabular-nums">· {clockRoom}</span>
      </span>}
    </div>
  );
}
