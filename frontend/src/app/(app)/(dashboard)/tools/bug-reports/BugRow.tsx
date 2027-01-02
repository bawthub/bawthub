"use client";

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { agentsApi } from "@/app/tasks/api";
import { TaskTag } from "@/app/tasks/TaskTag";
import { readReportBody, systemName } from "@/lib/bugReports";
import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import { Button, Input } from "@/lib/ui";
import { confirmAction } from "@/lib/ui/confirmAction";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import LoadError from "../_components/LoadError";
import { blockSender, changeBug, fetchReports, laneOf, reviewProblem, shortMark, STATE_LABEL, taskFor, type Bug } from "./review";

const TONE = { open: "bg-sky-500/15 text-sky-400", fixed: "bg-emerald-500/15 text-emerald-400", junk: "bg-white/10 text-white/60" };
const JUNK_DAYS = 30;
/** As llm-bawt takes it. */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const count = (reports: number) => `${reports} report${reports === 1 ? "" : "s"}`;

interface Props {
  bug: Bug;
  open: boolean;
  onToggle: () => void;
  /** Marks the service refuses. */
  blocked: readonly string[];
  /** Does the work, refreshes the page and says why it failed. */
  run: (work: () => Promise<unknown>) => Promise<boolean>;
}

/** One bug: a line, and its reports and what can be done about it once opened. */
export default function BugRow({ bug, open, onToggle, blocked, run }: Props) {
  const lane = laneOf(bug);
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 py-1 text-left text-label text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
        {open ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />}
        <span className={clsx("rounded px-1.5 py-0.5 text-caption font-semibold uppercase", TONE[lane])}>{lane === "junk" ? "Junk" : STATE_LABEL[bug.state]}</span>
        <span className="text-caption text-white/65">{count(bug.reports)}</span>
        <span className="order-last w-full min-w-0 font-medium [overflow-wrap:anywhere] @lg:order-none @lg:w-auto @lg:flex-1">{bug.title}</span>
        <span className="ml-auto text-caption tabular-nums text-white/55" title={formatFullTimestamp(bug.last_at)}>{formatRelativeTime(bug.last_at)}</span>
      </button>
      {open && <Details bug={bug} blocked={blocked} run={run} />}
    </div>
  );
}

function Details({ bug, blocked, run }: Pick<Props, "bug" | "blocked" | "run">) {
  const reports = useQuery({ queryKey: ["bug-reports", "bug", bug.id], queryFn: ({ signal }) => fetchReports(bug.id, signal), staleTime: Infinity });
  const [at, setAt] = useState(0);
  const [fixing, setFixing] = useState(false);
  const [version, setVersion] = useState(bug.fixed_in ?? "");
  const openTask = useTaskModalStore((state) => state.openTask);
  const lane = laneOf(bug);
  const all = reports.data ?? [];
  const index = Math.min(at, all.length - 1);
  const report = all[index];
  const text = report ? readReportBody(report.body) : null;
  const change = (values: Parameters<typeof changeBug>[1]) => run(() => changeBug(bug.id, values));

  const makeCard = () => run(async () => {
    const { shortId } = await agentsApi.createTask(taskFor(bug, report!));
    await changeBug(bug.id, { state: "planned", task_ref: shortId });
  });
  const junk = async () => {
    if (await confirmAction({
      title: `Move ${bug.reports === 1 ? "this report" : `all ${count(bug.reports)}`} to Junk?`,
      description: `You can restore ${bug.reports === 1 ? "it" : "them"} for ${JUNK_DAYS} days.`, confirmLabel: "Move to Junk",
    })) await change({ junk: true });
  };
  const block = async () => {
    if (await confirmAction({
      title: `Block install ${shortMark(report!.sender)} and its network?`,
      description: "Existing reports stay. Undo under Junk.", confirmLabel: "Block",
    })) await run(() => blockSender(report!.receipt));
  };
  const fix = async () => {
    if (await change({ state: "fixed", fixed_in: version.trim() })) setFixing(false);
  };

  const lines: [string, string | null | undefined][] = [
    ["Asked for", text?.asked], ["Happened", text?.happened], ["Expected", text?.expected], ["Error", text?.error],
    ["Bot check", bug.note ?? (lane === "junk" ? null : "Not tried yet.")], ["Fixed in", bug.fixed_in],
  ];
  return (
    <div className="space-y-3 border-t border-white/10 py-3 text-label text-white/85">
      {bug.junk_at && <p className="text-white/70">
        Marked by {bug.junk_by === "model" ? "a bot" : "an admin"}. Removed {new Date(Date.parse(bug.junk_at) + JUNK_DAYS * 86_400_000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}.
      </p>}
      <LoadError what="Its reports" load={reports}>{reports.error ? reviewProblem(reports.error) : undefined}</LoadError>
      {reports.isPending && <p className="text-white/65">Loading…</p>}
      {report && <>
        <div className="flex items-center gap-2 text-white/70">
          <span className="min-w-0" title={formatFullTimestamp(report.sent_at)}>
            Report {index + 1} of {all.length}{text ? ` · ${text.version} · ${systemName(text.platform)}` : ""} · <span className="font-mono">{shortMark(report.sender)}</span>
          </span>
          {all.length > 1 && <Button className="min-h-11 shrink-0" onClick={() => setAt((index + 1) % all.length)}>Next report</Button>}
        </div>
        {lines.map(([label, value]) => value ? (
          <p key={label} className="max-w-[90ch] select-text whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="font-semibold text-white/60">{label}: </span>{value}</p>
        ) : null)}
        <details>
          <summary className="touch-hit cursor-pointer text-sky-200">Exactly as received</summary>
          <pre className="mt-2 select-text whitespace-pre-wrap rounded-lg bg-black/20 p-2 font-mono text-caption [overflow-wrap:anywhere]">{report.body}</pre>
        </details>
        <div className="flex flex-wrap items-center gap-2">
          {lane === "junk" ? <Button className="min-h-11" onClick={() => change({ junk: false })}>Not junk</Button> : <>
            {bug.task_ref ? (
              <button type="button" onClick={() => openTask(bug.task_ref!)} aria-label={`Open ${bug.task_ref}`} className="inline-flex min-h-11 items-center rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                <TaskTag shortId={bug.task_ref} size="sm" />
              </button>
            ) : <Button className="min-h-11" variant="primary" onClick={makeCard}>Make a card</Button>}
            {lane === "fixed" ? <Button className="min-h-11" onClick={() => change({ state: bug.task_ref ? "planned" : "new", fixed_in: null })}>Reopen</Button>
              : !fixing && <Button className="min-h-11" onClick={() => setFixing(true)}>Mark as fixed</Button>}
            <Button className="min-h-11" onClick={junk}>Mark as junk</Button>
          </>}
          {blocked.includes(report.sender) ? <span className="text-amber-200">Install {shortMark(report.sender)} blocked</span>
            : <Button className="min-h-11" variant="danger" onClick={block}>Block install {shortMark(report.sender)}</Button>}
        </div>
        {fixing && lane === "open" && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void fix(); }}>
            <label className="flex flex-col gap-1 text-caption text-white/65">Fixed in version
              <Input className="!w-40" value={version} onChange={(event) => setVersion(event.target.value)} placeholder="0.1.240" maxLength={40} autoFocus />
            </label>
            <Button className="min-h-11" type="submit" variant="primary" disabled={!VERSION.test(version.trim())}>Save</Button>
            <Button className="min-h-11" type="button" onClick={() => setFixing(false)}>Cancel</Button>
          </form>
        )}
      </>}
    </div>
  );
}
