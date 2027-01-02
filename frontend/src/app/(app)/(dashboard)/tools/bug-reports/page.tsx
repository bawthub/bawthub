"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bug as BugIcon, Search } from "lucide-react";
import { useState } from "react";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { notify } from "@/lib/notifications/notify";
import { formatRelativeTime } from "@/lib/dates";
import { Button, Notice, Switch } from "@/lib/ui";
import { ViewTabPanel, ViewTabs } from "@/lib/ui/ViewTabs";
import { ADMIN_ONLY_VALUE, useAdminCheck } from "@/lib/useIsAdmin";
import LoadError from "../_components/LoadError";
import ToolsPageShell from "../_components/ToolsPageShell";
import BugRow from "./BugRow";
import { fetchOverview, findBugs, laneOf, problemText, reviewProblem, shortMark, takeReports, unblock, type Intake, type Lane } from "./review";

const KEY = ["bug-reports"];
const LANES: readonly [Lane, string][] = [["open", "Open"], ["fixed", "Fixed"], ["junk", "Junk"]];

/** Ops › Bug reports (TASK-4919): what people sent about BawtHub. Built from the Audit panel. */
export default function BugReportsPage() {
  const { isAdmin, checked } = useAdminCheck();
  return (
    <ToolsPageShell header={<h1 className="sr-only">Bug reports</h1>}>
      {!checked ? null : isAdmin ? <Review /> : <Notice tone="info">{ADMIN_ONLY_VALUE}</Notice>}
    </ToolsPageShell>
  );
}

function Review() {
  const client = useQueryClient();
  const overview = useQuery({ queryKey: [...KEY, "overview"], queryFn: ({ signal }) => fetchOverview(signal), staleTime: Infinity });
  const refresh = () => client.invalidateQueries({ queryKey: KEY });
  useLiveRefresh(() => { void refresh(); }, { stateTopics: ["bug_reports"] });
  const [lane, setLane] = useState<Lane>("open");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      await refresh();
      return true;
    } catch (error) {
      notify.error(reviewProblem(error));
      return false;
    }
  };

  const bugs = overview.data?.bugs ?? [];
  const intake = overview.data?.intake ?? null;
  const shown = findBugs(bugs, lane, query);
  return (
    <div className="@container rounded-2xl border border-white/10 bg-black/20 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <BugIcon className="h-4 w-4 text-white/50" aria-hidden />
        <h2 className="text-body font-semibold text-white">Bug reports</h2>
        {overview.data && <span className="rounded-full bg-white/10 px-2 py-0.5 text-caption font-semibold text-white/70">{shown.length}</span>}
        <label className="relative w-full @md:ml-auto @md:w-52">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" aria-hidden />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search bug reports" placeholder="Search reports"
            className="min-h-11 w-full rounded-lg border border-white/10 bg-white/5 py-1 pl-8 pr-2 text-caption text-white placeholder:text-white/50 focus:border-white/25 focus:outline-none" />
        </label>
      </div>
      <LoadError what="Bug reports" load={overview} className="mb-3">{overview.error ? reviewProblem(overview.error) : undefined}</LoadError>
      {overview.data?.problem && <Notice tone="warning" className="mb-3" action={<Button className="min-h-11" onClick={refresh}>Try again</Button>}>
        {problemText(overview.data.problem)} Reports already collected stay here.
      </Notice>}
      {intake && <Taking intake={intake} run={run} />}
      {!overview.data ? !overview.error && <p className="py-3 text-label text-white/65">Loading reports…</p> : (
        <>
          <div className="my-2">
            <ViewTabs label="Which bug reports" idBase="bug-reports" value={lane} onChange={(next) => { setLane(next); setOpenId(null); }}
              items={LANES.map(([key, label]) => ({ key, label, count: bugs.filter((bug) => laneOf(bug) === key).length }))} />
          </div>
          <ViewTabPanel idBase="bug-reports" value={lane}>
            {shown.length === 0 && <p className="py-3 text-label text-white/65">{query.trim() ? "No matching reports." : "Nothing here."}</p>}
            <div className="space-y-1.5">
              {shown.map((bug) => (
                <BugRow key={bug.id} bug={bug} open={openId === bug.id} onToggle={() => setOpenId(openId === bug.id ? null : bug.id)}
                  blocked={intake?.blocked.map(({ mark }) => mark) ?? []} run={run} />
              ))}
            </div>
            {lane === "junk" && !!intake?.blocked.length && <Blocked blocked={intake.blocked} run={run} />}
          </ViewTabPanel>
        </>
      )}
    </div>
  );
}

type Run = (work: () => Promise<unknown>) => Promise<boolean>;

function Taking({ intake, run }: { intake: Intake; run: Run }) {
  const [busy, setBusy] = useState(false);
  const change = async (open: boolean) => {
    setBusy(true);
    await run(() => takeReports(open));
    setBusy(false);
  };
  const count = (value: number) => value.toLocaleString();
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
      <div className="flex min-h-11 items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-label font-medium text-white/90">Take new reports</p>
          <p className="text-caption tabular-nums text-white/65">
            Last 24 hours: {count(intake.today)} of {count(intake.limits.perDay)}. Waiting to be collected: {count(intake.waiting)} of {count(intake.limits.waiting)}.
          </p>
        </div>
        <Switch label="Take new reports" on={intake.open} disabled={busy} onChange={change} />
      </div>
      {!intake.open && <p role="status" className="pt-1 text-label text-amber-200">New reports are off. Existing reports stay here.</p>}
    </div>
  );
}

function Blocked({ blocked, run }: { blocked: Intake["blocked"]; run: Run }) {
  return (
    <section className="mt-3">
      <h3 className="text-caption font-semibold uppercase text-white/55">Blocked installs</h3>
      <ul>
        {blocked.map(({ mark, kind, at }) => (
          <li key={mark} className="mt-2 flex items-center gap-3 text-label text-white/85">
            <span className="min-w-0 flex-1">{kind === "install" ? "Install" : "Network"} <span className="font-mono">{shortMark(mark)}</span> <span className="text-caption text-white/55">{formatRelativeTime(at)}</span></span>
            <Button className="min-h-11" onClick={() => run(() => unblock(mark))}>Unblock</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
