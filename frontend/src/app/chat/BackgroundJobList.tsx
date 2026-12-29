"use client";

import React, { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { SubagentInfo, ToolActivityCall } from "./activity/agentActivity";
import { backgroundJobs, type BackgroundJob } from "./activity/backgroundJobs";
import { useRunElapsed } from "./activity/useRunElapsed";
import { useLatestBotUpstreamStatus } from "./status/liveUpstreamStatus";
import { useChatStore } from "./useChatStore";
import { BackgroundJobsPaneContext, listInView, setJobsList } from "./viewport/backgroundJobsPane";
import "./BackgroundJobList.css";

const NO_WORKERS: Record<string, SubagentInfo[]> = {};
const VIEW_STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

/** What a finished reply left running, right under it (TASK-4625). It appears
 *  once only that work holds the turn open. From then on each row stays until
 *  its own job ends, also while the bot writes about one that just did. */
export function BackgroundJobList({ botId, calls, onReveal }: {
  botId: string;
  /** This reply's tool calls. */
  calls: readonly ToolActivityCall[];
  /** Opens a folded reply, so the card a row jumps to is there. */
  onReveal: () => void;
}): React.ReactElement | null {
  const turnIds = useMemo(() => new Set(calls.map((call) => call.turnId)), [calls]);
  const ownTurn = useCallback((turnId: string) => turnIds.has(turnId), [turnIds]);
  const phase = useLatestBotUpstreamStatus(botId, ownTurn);
  const [waitedTurn, setWaitedTurn] = useState<string | null>(null);
  if (phase?.phase === "waiting_background" && phase.turnId !== waitedTurn) setWaitedTurn(phase.turnId);
  const workers = useChatStore((s) => (waitedTurn ? s.bots[botId]?.subagentsByToolUseId : undefined) ?? NO_WORKERS);
  const completions = useChatStore((s) => s.turnCompletions);
  const jobs = useMemo(() => (waitedTurn
    ? backgroundJobs(calls, workers, botId, completions).filter((job) => job.turnId === waitedTurn) : []),
  [waitedTurn, calls, workers, botId, completions]);
  return waitedTurn && jobs.length > 0 ? <JobRows turnId={waitedTurn} jobs={jobs} onReveal={onReveal} /> : null;
}

function JobRows({ turnId, jobs, onReveal }: { turnId: string; jobs: BackgroundJob[]; onReveal: () => void }) {
  const { store, jump } = useContext(BackgroundJobsPaneContext);
  const listRef = useRef<HTMLDivElement>(null);
  // Off screen, the composer's chip says what the turn is waiting on instead,
  // counting these rows: the server also counts what an agent itself launched.
  useLayoutEffect(() => setJobsList(store, turnId, { names: jobs.map((job) => job.name) }), [store, turnId, jobs]);
  useLayoutEffect(() => () => setJobsList(store, turnId, null), [store, turnId]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>(".chat-transcript");
    if (!list || !scroller) return;
    const read = () => setJobsList(store, turnId, { onScreen: listInView(list, scroller) });
    read();
    const observer = new IntersectionObserver(read, { root: scroller, threshold: VIEW_STEPS });
    observer.observe(list);
    return () => observer.disconnect();
  }, [store, turnId]);
  return (
    <div ref={listRef} data-background-jobs role="group" aria-label="Still running in the background" className="background-jobs">
      {jobs.map((job) => <JobRow key={job.key} job={job} onJump={() => jump(job, onReveal)} />)}
    </div>
  );
}

function JobRow({ job, onJump }: { job: BackgroundJob; onJump: () => void }) {
  const elapsed = useRunElapsed(job.startedAt, true);
  return (
    <button type="button" className="background-job" title={job.name} onClick={onJump}
      aria-label={`Running in background: ${job.name}. Jump to ${job.kind} card`}>
      <span className="background-job-kind"><span className="truncate">{job.kind}</span></span>
      <span className="background-job-name truncate">{job.name}</span>
      <span className="background-job-time">{elapsed}</span>
      <ArrowUpRight aria-hidden="true" className="background-job-arrow" />
    </button>
  );
}
