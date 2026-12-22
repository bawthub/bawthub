"use client";

import React from "react";
import { FileDiff, FolderGit2 } from "lucide-react";
import ChangedFilesDialog from "./ChangedFilesDialog";
import { dockRepos, fileCount, fitDockRepos, type RepoScope } from "./dockRepos";
import { useChangedFilesDock } from "./useChangedFilesDock";
import type { CommitChangedFiles } from "./types";
import type { Message } from "../messageTypes";
import { useLiveChangedFilesHydration } from "./useLiveChangedFilesHydration";
import { useChangedFilesVisible } from "./changedFilesVisibility";
import { useAgentDock } from "../agentDock/useAgentDock";
import AgentDockSegment, { agentSegmentVisible } from "../agentDock/AgentDockSegment";

const cell =
  "flex h-full min-w-11 shrink-0 touch-manipulation items-center justify-center gap-2 whitespace-nowrap font-medium text-slate-200 " +
  "transition-colors hover:bg-sky-300/10 active:bg-cyan-300/20 focus-visible:outline focus-visible:outline-2 " +
  "focus-visible:-outline-offset-2 focus-visible:outline-sky-300 motion-reduce:transition-none";

function Counts({ additions, deletions, className = "" }: { additions?: number | null; deletions?: number | null; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-caption tabular-nums ${className}`}>
      {(additions ?? 0) > 0 && <span className="text-emerald-300">+{additions}</span>}
      {(deletions ?? 0) > 0 && <span className="text-rose-300">−{deletions}</span>}
    </span>
  );
}

/** The pop-up's opening state; `context` is the conversation it was opened in. */
type OpenDiff = { context: string; scope: RepoScope | null; startWithFiles: boolean };

/**
 * TASK-3775: the bar joined to the top of the composer at the latest message.
 * It sums the changes up per repository: a repository opens its diff in a
 * pop-up, Full diff opens the same pop-up on all of them, and repositories that
 * don't fit are behind "+N". While reading history the navigation bar takes
 * this place; with nothing changed and no agent running it takes no space.
 *
 * It is a row of the bottom stack, exactly as tall as the navigation bar, and
 * shares its transcript overlap rule (globals.css). Its root must stay the
 * composer panel's previous sibling (the square top edge keys off `+`).
 */
export default function ChangedFilesDock({ botId, userId, sessionId, messages, onCommit, replying = false, away }: {
  botId: string;
  userId: string;
  sessionId: string | null;
  messages: Message[];
  onCommit?: CommitChangedFiles;
  /** A reply is running: nothing can be committed until it ends. */
  replying?: boolean;
  /** The reader has left the latest message: the navigation bar is up instead. */
  away: boolean;
}) {
  useLiveChangedFilesHydration(botId);
  const [visible] = useChangedFilesVisible();
  const dock = useChangedFilesDock(botId, userId, sessionId, messages);
  const summary = visible && dock.summary?.files.length ? dock.summary : null;
  // TASK-3085: sub-agents share this bar, on the left, while any is active.
  const agentDock = useAgentDock(botId);
  const showAgents = agentSegmentVisible(agentDock);
  const [agentsOpen, setAgentsOpen] = React.useState(false);
  if (agentsOpen && (away || !showAgents)) setAgentsOpen(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  const files = dock.summary?.files;
  const repos = React.useMemo(() => dockRepos(files ?? []), [files]);
  // Another conversation never inherits an open pop-up.
  const context = `${botId}:${sessionId ?? ""}`;
  const [diff, setDiff] = React.useState<OpenDiff | null>(null);
  if (diff && diff.context !== context) setDiff(null);
  const openDiff = (scope: RepoScope | null, startWithFiles = false) => {
    setAgentsOpen(false);
    setDiff({ context, scope, startWithFiles });
  };

  const showBar = !away && (!!summary || showAgents);
  return (
    <>
      {/* Portaled, so it outlives the bar: ignoring the last file must leave Restore in reach. */}
      {diff && diff.context === context && (
        <ChangedFilesDialog
          dock={dock}
          files={files ?? []}
          repos={repos}
          sessionId={sessionId}
          onCommit={onCommit}
          replying={replying}
          initialScope={diff.scope}
          startWithFiles={diff.startWithFiles}
          restoreKey={`dock-changes:${context}:${diff.scope?.key ?? "all"}`}
          onClose={() => setDiff(null)}
        />
      )}
      {showBar && (
        <div
          ref={rootRef}
          data-changed-files-dock=""
          className="@container/dock relative h-[calc(2.75rem+3px)] w-full min-w-0 text-body"
        >
          <span aria-hidden="true" className={`floating-glass-surface pointer-events-none absolute inset-0 border border-b-0 ${agentsOpen ? "" : "rounded-t-xl"}`} />
          <div className={`relative flex h-full min-w-0 items-stretch overflow-hidden px-px pt-px ${agentsOpen ? "" : "rounded-t-xl"}`}>
            {showAgents && (
              <AgentDockSegment
                dock={agentDock}
                compact={!!summary}
                expanded={agentsOpen}
                onExpandedChange={setAgentsOpen}
                panelHost={rootRef}
              />
            )}
            {summary && (
              <>
                <RepoButtons repos={repos} onOpen={openDiff} />
                <button
                  type="button"
                  data-changed-files-full
                  aria-haspopup="dialog"
                  aria-label={`Full diff: ${fileCount(summary.total_files)}, ${summary.total_additions} additions, ${summary.total_deletions} deletions`}
                  onClick={() => openDiff(null)}
                  className={`${cell} flex-col gap-px border-l border-white/15 bg-cyan-700/10 px-2.5 text-label leading-[1.05rem] text-cyan-200 @min-[34rem]/dock:flex-row @min-[34rem]/dock:gap-2 @min-[34rem]/dock:px-3.5 @min-[34rem]/dock:text-body`}
                >
                  <FileDiff aria-hidden size={17} className="shrink-0" />
                  Full diff
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function RepoButtons({ repos, onOpen }: {
  repos: ReturnType<typeof dockRepos>;
  onOpen: (scope: RepoScope | null, startWithFiles?: boolean) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => setWidth(track.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, []);
  const { count, stacked } = width == null ? { count: repos.length, stacked: true } : fitDockRepos(repos, width);
  return (
    <div ref={trackRef} role="group" aria-label="Changes by repository" data-changed-files-repos className="flex min-w-0 flex-1 overflow-hidden">
      {repos.slice(0, count).map((repo) => (
        <button
          key={repo.key}
          type="button"
          aria-haspopup="dialog"
          aria-label={`${repo.label}: ${fileCount(repo.files)}, ${repo.additions} additions, ${repo.deletions} deletions. Open diff`}
          title={`${repo.label} diff`}
          onClick={() => onOpen(repo)}
          className={`${cell} min-w-0 flex-auto shrink border-r border-white/10 last:border-r-0 ${stacked ? "px-2" : "px-3.5"}`}
          style={{ justifyContent: "flex-start" }}
        >
          {!stacked && <FolderGit2 aria-hidden size={17} className="shrink-0 text-sky-300" />}
          <span className={`flex min-w-0 ${stacked ? "flex-col items-start leading-[1.15rem]" : "items-baseline gap-2.5"}`}>
            <span className="max-w-full truncate font-semibold text-white">{repo.label}</span>
            <span className="flex shrink-0 items-center gap-1.5 text-caption font-normal text-slate-300">
              {fileCount(repo.files)}
              <Counts additions={repo.additions} deletions={repo.deletions} />
            </span>
          </span>
        </button>
      ))}
      {count < repos.length && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`Show all ${repos.length} repositories`}
          title={`Show all ${repos.length} repositories`}
          onClick={() => onOpen(null, true)}
          className={`${cell} px-2 tabular-nums`}
        >
          +{repos.length - count}
        </button>
      )}
    </div>
  );
}
