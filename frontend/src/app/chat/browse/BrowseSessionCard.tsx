"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useStore } from "zustand";
import { formatDayTime } from "@/lib/dates";
import { useChatBubbleSizeClasses } from "../chatBubbleSize";
import { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import { TOOL_CARD_GLASS, TOOL_OUTCOME_TONE } from "../outcomeTone";
import PageHandoffCard from "../PageHandoffCard";
import { WrapContext } from "../toolBodies/ToolBodyLayout";
import { getToolMeta } from "../toolRegistry";
import ToolTypeChip from "../ToolTypeChip";
import { plural, toolArgs } from "../toolResults/parse";
import { useCompleteResultCall } from "../toolResults/useCompleteResultCall";
import { isRestingAtFollowedEnd } from "../viewport/followedEnd";
import { transcriptOf, whenAboveView } from "../viewport/whenAboveView";
import type { BrowseSession, BrowseStep } from "./browseSessions";
import { openSteps, setBig, showFullScreen, useBrowsePane, useBrowseStanding, useSteps } from "./browsePane";
import BrowsePicture, { lastPicture } from "./BrowsePicture";
import { saidOf } from "./browseWords";

const STATE_WORDS = { live: "Live", idle: "Idle", ended: "Ended", turn: "Your turn" };
const STATE_TONE = { live: "text-cyan-200", idle: "text-white/60", ended: "text-white/60", turn: "font-semibold text-amber-200" };
const LINK = "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded px-2 text-label focus-visible:outline-2 focus-visible:outline-cyan-300";
const CYAN = `${LINK} text-cyan-200 hover:text-cyan-100`;
const RED = "text-[#ffb2b2]";

/**
 * The card is big while the browser is in use. Once that ends it is a small one, but
 * nothing the reader has on screen may move for it: at the newest message the chat
 * keeps its end where it is, and anywhere else the card waits until it is out of view.
 */
function useShrinks(session: string, ended: boolean, card: React.RefObject<HTMLElement | null>): boolean {
  const { store } = useBrowsePane();
  const big = useStore(store, (state) => !!state.big[session]);
  useLayoutEffect(() => {
    if (!ended) { setBig(store, session, true); return; }
    if (!big) return;
    const shrink = () => setBig(store, session, false);
    const transcript = card.current && transcriptOf(card.current);
    if (!card.current || !transcript || isRestingAtFollowedEnd(transcript)) { shrink(); return; }
    return whenAboveView(card.current, transcript, shrink, true);
  }, [store, session, ended, big, card]);
  return ended && !big;
}

/** TASK-4802: everything one browser did, in one card whose picture changes in place. */
export default React.memo(function BrowseSessionCard({ session }: { session: BrowseSession }) {
  const { store } = useBrowsePane();
  const card = useRef<HTMLDivElement>(null);
  const { state, page } = useBrowseStanding(session);
  const picked = useSteps(session.key);
  const bubbleSize = useChatBubbleSizeClasses();
  const expanded = picked !== undefined;
  const small = useShrinks(session.key, state === "ended", card) && !expanded;

  const { steps } = session;
  const newest = steps[steps.length - 1];
  const held = picked ? steps.find((step) => step.key === picked) : undefined;
  const step = held ?? newest;
  const at = step.number - 1;
  const past = !!held && held !== newest;
  const failures = steps.filter((one) => one.failed);
  const pick = (next: BrowseStep | null) => openSteps(store, session.key, next && next.key);
  const toggle = () => openSteps(store, session.key, expanded ? undefined : null);
  const fullScreen = () => showFullScreen(store, session.key);
  const said = saidOf(step, steps[at - 1]);
  // Held at a step, the card shows that step's own picture or says there is none.
  const picture = held ? (step.picture ? step : null) : lastPicture(steps);
  const hosted = !!page && session.handoff!.call.turnId === steps[0].call.turnId && !past;
  const outcome = state === "live" ? "running" : state === "turn" ? "interrupted" : "done";
  const tone = TOOL_OUTCOME_TONE[outcome];
  const meta = getToolMeta(steps[0].call.name);
  const Chevron = expanded ? ChevronDown : ChevronRight;

  const caption = (
    <p className={`line-clamp-2 min-w-0 text-body leading-[1.45] [overflow-wrap:anywhere] ${step.failed ? RED : "text-white/85"}`}>
      {small ? said : `${step.number}. ${said}`}
    </p>
  );
  const links = (
    <div className="flex items-center gap-x-1">
      <button type="button" data-tool-toggle="steps" aria-expanded={expanded} onClick={toggle} className={CYAN}>
        {expanded ? "Hide steps" : `${plural(steps.length, "step")} ›`}
      </button>
      {failures.length > 0 && (
        <button type="button" className={`${LINK} ${RED} hover:text-white`} aria-label={`${failures.length} failed. Show the next one`}
          onClick={() => pick(failures.find((one) => held && one.number > held.number) ?? failures[0])}>
          {failures.length} failed
        </button>
      )}
      {past && <button type="button" className={`${CYAN} ml-auto`} onClick={() => pick(null)}>Latest</button>}
    </div>
  );

  return (
    <div ref={card} data-scroll-anchor={`browse:${session.key}`} data-tool-expanded={expanded} data-tool-owns-row data-browse-state={state} data-browse-small={small || undefined}
      style={{ "--tool-fs": bubbleSize.toolText, "--tool-header-fs": bubbleSize.toolHeaderText } as React.CSSProperties}
      className={`tool-card @container/tool-card relative overflow-clip rounded-lg border text-left transition-colors duration-200 ${TOOL_CARD_GLASS} ${tone.rim} ${tone.glow}`}>
      <div role="button" tabIndex={0} aria-expanded={expanded} aria-label={`Browser session, ${past ? `step ${step.number}` : STATE_WORDS[state]}`} data-tool-toggle="card" onClick={toggle}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          toggle();
        }}
        className={`tool-card-head flex min-h-11 w-full cursor-pointer items-center gap-1 whitespace-nowrap bg-gradient-to-r to-transparent px-1.5 ${tone.head}`}>
        <ToolTypeChip meta={meta} icon={meta.icon} name="web_browse" />
        <span role="status" className={`truncate text-label ${past ? "text-white/60" : STATE_TONE[state]}`}>{past ? `Step ${step.number}` : STATE_WORDS[state]}</span>
        <Chevron aria-hidden="true" className="h-3 w-3 shrink-0 text-white/50" />
        {!small && !hosted && (
          <button type="button" className={`${CYAN} ml-auto`} onClick={(event) => { event.stopPropagation(); fullScreen(); }}>
            {past ? "Watch latest" : "Full screen"}
          </button>
        )}
      </div>

      {small ? (
        <div className="flex items-start gap-2.5 px-2.5 pb-1">
          {picture?.picture && (
            <button type="button" onClick={fullScreen} aria-label="Open the last picture full screen"
              className="mb-1.5 h-[76px] w-[122px] shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-white/10 transition-colors hover:border-white/25 focus-visible:outline-2 focus-visible:outline-cyan-300">
              <BrowsePicture picture={picture.picture} alt={`Last picture. ${said}`} thumb />
            </button>
          )}
          <div className="min-w-0 flex-1 pt-0.5">{caption}<div className="-ml-2">{links}</div></div>
        </div>
      ) : (
        <>
          {hosted ? <PageHandoffCard page={page} still={session.handoff!.picture ?? undefined} /> : (
            <button type="button" onClick={fullScreen} aria-label="Open the latest picture full screen" style={{ height: "clamp(155px, 51cqw, 335px)" }}
              className="relative mx-2.5 flex w-[calc(100%-1.25rem)] cursor-zoom-in items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-[#111c31] transition-colors hover:border-white/25 focus-visible:outline-2 focus-visible:outline-cyan-300">
              <BrowsePicture picture={picture?.picture ?? null} alt={said} empty={state === "live" && !held ? "Waiting for the first picture" : "No picture for this call"} />
              {picture && picture !== step && (
                <span className="absolute bottom-1.5 left-1.5 rounded bg-[#111c31ee] px-1.5 py-0.5 text-caption text-white">Last picture · Step {picture.number}</span>
              )}
            </button>
          )}
          <div className="flex min-h-[52px] items-center px-2.5 pt-1">{caption}</div>
          <div className="border-t border-white/10 px-0.5">{links}</div>
          {expanded && <Steps steps={steps} step={step} follows={!held} pick={pick} />}
        </>
      )}
    </div>
  );
});

function Steps({ steps, step, follows, pick }: { steps: BrowseStep[]; step: BrowseStep; follows: boolean; pick: (step: BrowseStep) => void }) {
  const list = useRef<HTMLDivElement>(null);
  // Only the list scrolls, never the chat around it.
  useEffect(() => {
    const box = list.current;
    const row = box?.children[step.number - 1] as HTMLElement | undefined;
    if (!box || !row) return;
    const top = row.offsetTop - box.offsetTop;
    if (follows) box.scrollTop = box.scrollHeight;
    else if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top - 60;
  }, [step.number, follows, steps.length]);
  const at = step.number - 1;
  return (
    <div className="border-t border-white/10 px-2.5 pb-2.5">
      <div className="flex items-center justify-between text-label text-white/70">
        <button type="button" className={`${CYAN} -ml-2 disabled:text-white/30`} disabled={at === 0} onClick={() => pick(steps[at - 1])}>← Prev</button>
        <span className="tabular-nums">Step {step.number} of {steps.length}</span>
        <button type="button" className={`${CYAN} -mr-2 disabled:text-white/30`} disabled={at === steps.length - 1} onClick={() => pick(steps[at + 1])}>Next →</button>
      </div>
      <div ref={list} className="relative max-h-[242px] overflow-y-auto overscroll-contain rounded-lg border border-white/10 bg-slate-950/40">
        {steps.map((one, i) => (
          <button key={one.key} type="button" aria-current={one === step ? "step" : undefined} onClick={() => pick(one)}
            className={`grid min-h-11 w-full grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-1.5 px-2 py-1 text-left text-label focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 ${
              one === step ? "bg-cyan-300/10" : "hover:bg-white/5"} ${one.failed ? RED : "text-white/85"}`}>
            <span className="tabular-nums text-white/60">{one.number}</span>
            <span className="[overflow-wrap:anywhere]">{saidOf(one, steps[i - 1])}</span>
            <span className="text-caption text-white/60">{one.action}</span>
          </button>
        ))}
      </div>
      <StepDetails key={step.key} step={step} />
    </div>
  );
}

/** The call itself: what was asked and what came back, as its own card would show it. */
function StepDetails({ step }: { step: BrowseStep }) {
  const [shown, setShown] = useState(false);
  const facts = [formatDayTime(step.call.createdAt), toolArgs(step.call.arguments).signed_in === true && "Your signed-in browser", step.action].filter(Boolean);
  return (
    <div className="pt-1 text-label text-white/70">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span>{facts.join(" · ")}</span>
        <button type="button" className={`${CYAN} -mr-2`} aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? "Hide the call" : "Show the call"}</button>
      </div>
      {step.error && <p className={`pb-1 [overflow-wrap:anywhere] ${RED}`}>{step.error}</p>}
      {shown && <StepCall step={step} />}
    </div>
  );
}

function StepCall({ step }: { step: BrowseStep }) {
  const call = useCompleteResultCall(step.call, { enabled: true });
  return (
    <div className="max-h-[50vh] overflow-y-auto overscroll-contain rounded-lg border border-white/10">
      <WrapContext.Provider value><ClaudeToolBodyFullscreen call={call} /></WrapContext.Provider>
    </div>
  );
}
