"use client";

import { useState, type ReactNode } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, FolderGit2, GitBranch, Layers, RefreshCw, X,
} from "lucide-react";
import Link from "@/lib/AppLink";
import { isDone, type WorkRepo, type WorkRow } from "@/lib/repoWork";
import { timeAgo } from "@/lib/timeAgo";
import { Button, Select } from "@/lib/ui";
import type { BotIconFor } from "@/app/chat/useBotIcon";
import { TaskTag } from "@/app/tasks/TaskTag";
import type { StreamState } from "../api";
import {
  boardHref, boardSections, isFiltered, isOpen, NO_FILTERS, UNKNOWN_BOT, type BoardFilters, type BoardSection,
} from "./filters";
import { emptyText, readState, repoGap, repoSummary } from "./readState";
import type { RepoWork } from "./repoWorkState";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { unexplainedText, WorkOwners, WorkStatus } from "./WorkRowParts";

const RECENT_SHOWN = 10;
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

/** Second line: what changed, and anything the reader must know about the row. */
function rowDetail(row: WorkRow, repoName: string | null): string {
  return [
    repoName,
    isDone(row) ? row.release ?? row.commits[0]?.hash.slice(0, 8) : null,
    row.detail !== row.title ? row.detail : null,
    !isDone(row) && row.ownership !== "known" && row.branch ? `Branch: ${row.branch}` : null,
    !isDone(row) && row.ownership !== "known" && !row.branch && row.mainFolder ? "Main folder" : null,
    !isDone(row) && row.fileKeys.length > 0 && row.commitCount > 0 ? `${count(row.commitCount, "unmerged commit")}` : null,
    row.landed > 0 ? `${count(row.landed, "commit")} already merged` : null,
    row.unexplained > 0 ? unexplainedText(row) : null,
    row.stale ? "Last check failed" : null,
  ].filter(Boolean).join(" · ");
}

function WorkRowLink({ row, repoId, repoName, now, onOpen }: {
  row: WorkRow; repoId: string | null; repoName: string | null; now: number; onOpen: () => void;
}) {
  return (
    <Link href={boardHref(repoId, row.id)} onClick={onOpen} data-work-row={row.id}
      className={`mb-1.5 grid w-full min-h-11 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2.5 gap-y-2 rounded-lg border border-sky-200/[0.14] bg-[rgba(12,24,45,.88)] px-3 py-2.5 text-left transition-colors [grid-template-areas:'desc_desc_desc_arrow'_'owner_state_nums_time'] hover:bg-[#122540] active:bg-[#172d4c] motion-reduce:transition-none @[735px]/board:grid-cols-[minmax(0,1fr)_96px_132px_58px_58px_16px] @[735px]/board:[grid-template-areas:'desc_owner_state_nums_time_arrow'] @[940px]/board:grid-cols-[minmax(0,1fr)_112px_140px_150px_58px_16px] ${FOCUS}`}>
      <span className="min-w-0 [grid-area:desc]">
        <span className="line-clamp-2 text-body font-semibold leading-snug text-[#f3f7ff] [overflow-wrap:anywhere]">
          {row.task && <TaskTag shortId={row.task.shortId} className="mr-2 align-[1px]" />}{row.title}
        </span>
        <span className="mt-1 line-clamp-2 text-caption text-[#abbcd3] [overflow-wrap:anywhere]">{rowDetail(row, repoName)}</span>
      </span>
      <span className="flex min-w-0 max-w-32 [grid-area:owner]"><WorkOwners row={row} /></span>
      <WorkStatus row={row} className="min-w-0 [grid-area:state]" />
      <span className="flex items-center justify-end gap-1.5 whitespace-nowrap text-caption tabular-nums text-[#c1cfe4] [grid-area:nums]">
        {count(row.fileCount, "file")}
        <span className="hidden gap-1.5 font-mono @[490px]/board:max-[735px]:inline-flex @[940px]/board:inline-flex">
          <span className="text-[#75e7b6]">+{row.added.toLocaleString()}</span>
          <span className="text-[#f7a8b4]">−{row.deleted.toLocaleString()}</span>
        </span>
      </span>
      <time dateTime={row.updatedAt ?? undefined} className="whitespace-nowrap text-right text-caption tabular-nums text-[#a3b4cd] [grid-area:time]">
        {row.updatedAt ? timeAgo(row.updatedAt, now).replace("just now", "now") : ""}
      </time>
      <ChevronRight className="h-4 w-4 justify-self-end text-[#8ba2bc] [grid-area:arrow]" aria-hidden />
    </Link>
  );
}

function RepoButton({ label, summary, open, active, all = false, onClick }: {
  label: string; summary: string; open: number; active: boolean; all?: boolean; onClick: () => void;
}) {
  const Icon = all ? Layers : FolderGit2;
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={`my-0.5 flex min-h-[46px] w-full items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition-colors ${active ? "bg-sky-400/[0.07] text-[#89daff]" : "text-white/90 hover:bg-white/[0.05]"} ${FOCUS}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${active ? "" : "text-[#94adc8]"}`} aria-hidden />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block text-body font-semibold">{label}</span>
        <span className="mt-0.5 block text-caption text-[#a3b4cd]">{summary}</span>
      </span>
      {open > 0 && <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-caption font-semibold tabular-nums text-[#d7e5f8]">{open}</span>}
    </button>
  );
}

/** Older unmerged work: one line that opens in place. */
function Leftovers({ section, repoId, now, onOpen, initiallyOpen }: {
  section: BoardSection; repoId: string | null; now: number; onOpen: () => void; initiallyOpen: boolean;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? initiallyOpen;
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setToggled(!open)}
        className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-1.5 text-left text-caption text-[#a3b4cd] hover:bg-white/[0.04] hover:text-white/85 ${FOCUS}`}>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} aria-hidden />
        {count(section.leftovers.length, "older unmerged change")}
      </button>
      {open && section.leftovers.map((row) => (
        <WorkRowLink key={row.id} row={row} repoId={repoId} repoName={null} now={now} onOpen={onOpen} />
      ))}
    </>
  );
}

function quietNotes(repo: WorkRepo): string[] {
  return [
    ...(repo.scratchFiles ? [`${count(repo.scratchFiles, "temporary file")} in scratch folders, not counted`] : []),
    ...(repo.unreadable ? [`${count(repo.unreadable, "copy").replace(/copys$/, "copies")} not checked: the folder can’t be reached from here`] : []),
  ];
}

export default function RepoWorkBoard({ work, stream, repoId, filters, onFilters, onRepo, onOpen, onAdd, onRefresh, refreshing, refreshFailed, botName, botIcon }: {
  work: RepoWork;
  stream: StreamState;
  repoId: string | null;
  filters: BoardFilters;
  onFilters: (next: BoardFilters) => void;
  onRepo: (repoId: string | null) => void;
  onOpen: () => void;
  onAdd: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  refreshFailed: boolean;
  botName: (id: string) => string;
  botIcon: BotIconFor;
}) {
  const now = useMinuteNow();
  const [allRecent, setAllRecent] = useState(false);
  const filtered = isFiltered(filters);
  const { sections, recent, openCount } = boardSections(work, repoId, filters);
  const single = work.repos.length === 1;
  const names = new Map(work.repos.map((repo) => [repo.id, repo.name]));
  const openRows = work.rows.filter(isOpen);
  const shownRecent = allRecent ? recent : recent.slice(0, RECENT_SHOWN);
  const read = readState(work, repoId, stream, refreshFailed, now);
  const listed = sections.filter((section) => section.rows.length || section.leftovers.length || !filtered && quietNotes(section.repo).length);
  const scope = repoId || single ? sections[0]?.repo ?? null : null;
  const nothing = openCount === 0 && work.repos.length > 0;
  const warn = read.kind === "partial" || read.kind === "saved" && (work.ready || stream === "lost");
  const StampIcon = warn ? AlertTriangle : read.kind === "live" ? CheckCircle2 : RefreshCw;

  const pill = (label: ReactNode, name: string, clear: Partial<BoardFilters>) => (
    <button type="button" onClick={() => onFilters({ ...filters, ...clear })} aria-label={`Remove filter: ${name}`}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-md bg-sky-300/10 px-2.5 text-caption text-[#b1ddff] hover:bg-sky-300/20 ${FOCUS}`}>
      {label}<X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );

  return (
    <div className="@container/repos w-full">
      <div className={`grid min-w-0 gap-3 py-3 ${single ? "mx-auto max-w-[1260px]" : "@[999px]/repos:grid-cols-[clamp(222px,21%,306px)_minmax(0,1fr)]"}`}>
        {!single && (
          <nav aria-label="Repositories" className="hidden min-w-0 self-start rounded-xl border border-sky-200/[0.14] bg-[#0b172cdb] p-2.5 shadow-[0_6px_18px_rgba(2,6,23,0.18)] @[999px]/repos:block">
            <h2 className="mx-2.5 mb-2 mt-1 text-caption font-semibold uppercase tracking-[0.09em] text-[#a3b4cd]">Repositories · {work.repos.length}</h2>
            <RepoButton all label="All repositories" summary={repoSummary(work, null, openRows, read.kind)} open={openRows.length} active={!repoId} onClick={() => onRepo(null)} />
            {work.repos.map((repo) => {
              const rows = openRows.filter((row) => row.repoId === repo.id);
              return <RepoButton key={repo.id} label={repo.name} summary={repoSummary(work, repo, rows, read.kind)} open={rows.length} active={repoId === repo.id} onClick={() => onRepo(repo.id)} />;
            })}
            <p className="mx-2.5 mb-1 mt-3.5 text-caption leading-relaxed text-[#98adc9]">Counts include changes in the main folder and every bot’s copy.</p>
          </nav>
        )}

        <div className="@container/board min-w-0">
          {!single && (
            <div role="group" aria-label="Repository" className="mb-2 @[999px]/repos:hidden">
              <Select value={repoId ?? ""} onChange={(next) => onRepo(next || null)}
                options={[
                  { value: "", label: `All repositories · ${openRows.length}` },
                  ...work.repos.map((repo) => ({ value: repo.id, label: `${repo.name} · ${openRows.filter((row) => row.repoId === repo.id).length}${repoGap(work, repo)}` })),
                ]} />
            </div>
          )}

          {filtered && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {filters.query.trim() && pill(<span className="max-w-60 truncate">“{filters.query.trim()}”</span>, filters.query.trim(), { query: "" })}
              {filters.bot && pill(filters.bot === UNKNOWN_BOT ? "Unknown owner" : <>{botIcon(filters.bot)}{botName(filters.bot)}</>, "bot", { bot: "" })}
              {filters.status && pill(filters.status, "status", { status: "" })}
              <button type="button" onClick={() => onFilters(NO_FILTERS)} className={`min-h-8 rounded-md px-2 text-caption text-[#89daff] hover:text-white ${FOCUS}`}>Clear all</button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-0.5 pb-1">
            <h1 className="flex items-center gap-2 text-title font-semibold text-white">
              Open changes
              <span className="rounded-md bg-white/[0.05] px-2 py-0.5 text-caption font-semibold tabular-nums text-[#d7e5f8]">{openCount}</span>
            </h1>
            <span role="status" className={`inline-flex items-center gap-1.5 text-caption ${warn ? "text-[#fcd68a]" : "text-[#a3b4cd]"}`}>
              <StampIcon className={`h-3.5 w-3.5 shrink-0 ${read.kind === "live" ? "text-[#75e7b6]" : ""}`} aria-hidden />{read.label}
            </span>
          </div>

          {read.problems.length > 0 && (
            <div role="alert" className="my-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-400/30 bg-amber-400/[0.05] px-3 py-2 text-body text-[#ffda94]">
              <span className="min-w-0 flex-1">{read.problems.map((problem) => <span key={problem} className="block">{problem}</span>)}</span>
              <Button variant="warning" size="sm" className="min-h-9" loading={refreshing} onClick={onRefresh}>Try again</Button>
            </div>
          )}

          {nothing && (filtered ? (
            <div className="mt-2 rounded-lg border border-sky-200/[0.14] bg-[#081429] px-3.5 py-5 text-body text-[#c4d2e5]">
              {read.kind === "live" ? "No open changes match." : "No open changes match in what was checked."}{recent.length > 0 && " Finished work that does is below."}
            </div>
          ) : (
            <div className="mt-2 rounded-lg border border-sky-200/[0.14] bg-[#081429] px-3.5 py-5 text-body leading-relaxed text-[#c4d2e5]">
              <p className="flex items-center gap-2 font-semibold">{read.kind === "live" && <CheckCircle2 className="h-4 w-4 shrink-0 text-[#75e7b6]" aria-hidden />}{emptyText(read, scope)}</p>
              {read.kind !== "saved" && <p className="mt-1 text-[#a3b4cd]">Edits you or a bot make appear here as they happen.</p>}
              <Link href="/repos/files" className={`mt-2 inline-flex min-h-9 items-center gap-1 rounded-md text-[#89daff] hover:text-white ${FOCUS}`}>Browse files<ChevronRight className="h-4 w-4" aria-hidden /></Link>
            </div>
          ))}

          {listed.map((section) => (
            <section key={section.repo.id} aria-label={section.repo.name}>
              <div className="mx-0.5 mb-1.5 mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <FolderGit2 className="h-4 w-4 text-[#89daff]" aria-hidden />
                <h2 className="text-body font-semibold text-white [overflow-wrap:anywhere]">{section.repo.name}</h2>
                {section.repo.branch && <span className="inline-flex items-center gap-1 text-caption text-[#a3b4cd]"><GitBranch className="h-3 w-3" aria-hidden />{section.repo.branch}</span>}
                {section.fileCount > 0 && <span className="ml-auto text-caption tabular-nums text-[#a3b4cd]">{count(section.fileCount, "file")} changed</span>}
              </div>
              {section.rows.map((row) => <WorkRowLink key={row.id} row={row} repoId={repoId} repoName={null} now={now} onOpen={onOpen} />)}
              {section.leftovers.length > 0 && (
                <Leftovers key={filtered ? "filtered" : "all"} section={section} repoId={repoId} now={now} onOpen={onOpen} initiallyOpen={filtered && !section.rows.length} />
              )}
              {!filtered && quietNotes(section.repo).map((note) => <p key={note} className="px-1.5 py-1 text-caption text-[#8fa3bf]">{note}</p>)}
            </section>
          ))}

          {recent.length > 0 && (
            <section aria-label="Recently merged and released">
              <div className="mx-0.5 mb-2 mt-6 flex items-baseline justify-between gap-3">
                <h2 className="text-reading font-semibold text-white">Recently merged &amp; released</h2>
                <span className="shrink-0 text-caption text-[#a3b4cd]">Last 3 days</span>
              </div>
              {shownRecent.map((row) => (
                <WorkRowLink key={row.id} row={row} repoId={repoId} repoName={repoId || single ? null : names.get(row.repoId) ?? null} now={now} onOpen={onOpen} />
              ))}
              {recent.length > RECENT_SHOWN && (
                <button type="button" onClick={() => setAllRecent((value) => !value)}
                  className={`min-h-11 w-full rounded-lg text-caption font-medium text-[#89daff] hover:bg-white/[0.04] ${FOCUS}`}>
                  {allRecent ? "Show fewer" : `Show all ${recent.length}`}
                </button>
              )}
            </section>
          )}

          {!work.repos.length && work.ready && (
            <div className="mt-2 rounded-lg border border-sky-200/[0.14] bg-[#081429] px-3.5 py-5 text-body text-[#c4d2e5]">
              <p className="mb-3">Add a repository to see what is being worked on in it.</p>
              <Button variant="primary" size="lg" onClick={onAdd}>Add repository</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
