import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { TaskStatusBadge, TaskTag } from "@/app/tasks/TaskTag";
import { withTaskModalParam } from "@/app/tasks/taskModalUrl";
import { failureInWords } from "@/lib/requestError";
import type { TaskStatus } from "@/lib/taskStatuses";
import { RELEASES_QUERY_KEY } from "./releasesQueryKey";

/* TASK-2694: releases group the cards that ship together. One line per card
   (ID, title, status); the next release on top, shipped history below.
   Refreshes through the task_changed stream (RELEASES_QUERY_KEY is in
   TASK_COLLECTION_QUERY_KEYS); release writes publish that event too. */


type Line = { shortId: string; title: string; status: string; components: string[] };
type Release = {
  id: string; name: string; status: "PLANNED" | "RELEASED";
  targetAt: string | null; releasedAt: string | null;
  versions: Array<{ component: string; version: string }>;
  tasks: Line[]; done: number; total: number;
};
type Page = { next: Release | null; planned: Release[]; history: Release[] };

async function readReleases(signal: AbortSignal): Promise<Page> {
  const res = await fetch("/api/tasks/releases", { cache: "no-store", signal });
  if (!res.ok) throw failureInWords(res, new Error("Releases are temporarily unavailable."));
  return res.json() as Promise<Page>;
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }) : null);
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "No date set";
const cards = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

function Versions({ r }: { r: Release }) {
  if (!r.versions.length) return null;
  return <div className="flex flex-wrap gap-1">
    {r.versions.map((v) => <span key={v.component}
      className="rounded-md border border-white/[0.12] px-1.5 py-0.5 font-mono text-caption text-white/70">{v.component} {v.version}</span>)}
  </div>;
}

function TaskLines({ tasks, showStatus }: { tasks: Line[]; showStatus: boolean }) {
  const { pathname, search } = useLocation();
  if (!tasks.length) return <p className="px-1 py-2 text-body text-white/50">No cards tagged yet.</p>;
  return <ul className="flex flex-col">
    {tasks.map((t) => <li key={t.shortId}>
      <Link to={`${pathname}${withTaskModalParam(search, t.shortId)}`}
        className="flex min-h-10 min-w-0 items-center gap-2 rounded-lg px-1 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300">
        <TaskTag shortId={t.shortId} />
        <span className="min-w-0 flex-1 truncate text-body text-white/90">{t.title}</span>
        {showStatus && <TaskStatusBadge status={t.status as TaskStatus} icon={false} />}
      </Link>
    </li>)}
  </ul>;
}

function NextRelease({ r }: { r: Release }) {
  const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
  return <section aria-label="Next release" className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div className="min-w-0">
        <p className="text-caption font-semibold uppercase tracking-wider text-sky-300">Next release · {r.name}</p>
        <p className="text-lg font-semibold text-white">{when(r.targetAt)}</p>
      </div>
      <p className="text-body tabular-nums text-white/55">{r.done} of {r.total} ready</p>
    </div>
    <div className="h-1 rounded bg-white/[0.08]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Cards ready">
      <div className="h-1 rounded bg-emerald-400" style={{ width: `${pct}%` }} />
    </div>
    <Versions r={r} />
    <TaskLines tasks={r.tasks} showStatus />
  </section>;
}

function ReleaseRow({ r, open, onToggle }: { r: Release; open: boolean; onToggle: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  const date = day(r.status === "RELEASED" ? r.releasedAt : r.targetAt);
  return <li className="border-b border-white/[0.06] last:border-b-0">
    <button type="button" onClick={onToggle} aria-expanded={open}
      className="flex min-h-11 w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 text-left hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-300">
      <Chevron className="h-4 w-4 shrink-0 text-white/40" aria-hidden />
      <span className="font-semibold text-white">{r.name}{date && <span className="font-normal text-white/60"> · {date}</span>}</span>
      <span className="text-body text-white/50">{cards(r.total)}</span>
      {r.versions.length > 0 && <span className="basis-full truncate pl-6 font-mono text-caption text-white/55 @md:ml-auto @md:basis-auto @md:pl-0">
        {r.versions.map((v) => v.component).join(" · ")}
      </span>}
    </button>
    {open && <div className="space-y-2 px-3 pb-3 pl-9">
      <Versions r={r} />
      <TaskLines tasks={r.tasks} showStatus={r.status === "PLANNED"} />
    </div>}
  </li>;
}

function ReleaseList({ title, releases, firstOpen }: { title: string; releases: Release[]; firstOpen: boolean }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!releases.length) return null;
  return <section aria-label={title} className="space-y-1.5">
    <h2 className="px-1 text-caption font-semibold uppercase tracking-wider text-white/45">{title}</h2>
    <ul className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.025]">
      {releases.map((r, i) => {
        const isOpen = open[r.id] ?? (firstOpen && i === 0);
        return <ReleaseRow key={r.id} r={r} open={isOpen} onToggle={() => setOpen((s) => ({ ...s, [r.id]: !isOpen }))} />;
      })}
    </ul>
  </section>;
}

export default function TasksReleasesPage() {
  const query = useQuery({ queryKey: RELEASES_QUERY_KEY, queryFn: ({ signal }) => readReleases(signal), retry: false });
  const data = query.data;
  return <main className="@container mx-auto min-w-0 max-w-3xl space-y-5 px-3 py-4">
    {query.isPending && <p role="status" className="text-white/70">Loading releases…</p>}
    {query.error && <p role="status" className="text-white/80">{query.error.message}</p>}
    {data && <>
      {data.next
        ? <NextRelease r={data.next} />
        : <p className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3 text-body text-white/60">No release is planned yet.</p>}
      <ReleaseList title="Later" releases={data.planned} firstOpen={false} />
      <ReleaseList title="History" releases={data.history} firstOpen />
      {!data.history.length && <p className="px-1 text-body text-white/50">Nothing has shipped through a release yet.</p>}
    </>}
  </main>;
}
