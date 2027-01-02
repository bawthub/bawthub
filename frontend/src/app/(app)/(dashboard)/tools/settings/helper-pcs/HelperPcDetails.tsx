"use client";

import { useState } from "react";
import { failureText } from "@/lib/apiClient";
import { confirmAction } from "@/lib/ui/confirmAction";
import { Button } from "@/lib/ui/Button";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { TaskTag } from "@/app/tasks/TaskTag";
import { installed, since } from "./helperPcWords";
import LimitFields from "./LimitFields";
import type { HelperPatch, HelperPc, HelperRun } from "./useHelperPcs";

const HINT = "block text-caption text-[var(--text-secondary)]";

function Run({ run, now }: { run: HelperRun; now: number }) {
  const facts: [string, React.ReactNode][] = [
    ["Version", <code key="v" className="text-caption">{[run.repo, run.commit?.slice(0, 9)].filter(Boolean).join(" @ ")}</code>],
    ["Job", run.suite === "full" || run.suite === "gate" ? "Full test suite" : "Focused tests for this change"],
    ["Running", since(run.started_at, now)],
    ["Runs in", "Temporary Docker container · no GPU"],
  ];
  return (
    <div className="[&+&]:mt-4 [&+&]:border-t [&+&]:border-white/10 [&+&]:pt-4">
      <p className="flex flex-wrap items-center gap-2 font-semibold">{run.repo}{run.task && <TaskTag shortId={run.task} />}</p>
      <dl className="my-3 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2.5 gap-y-2">
        {facts.map(([name, value]) => value && (
          <div key={name} className="contents"><dt className="text-[var(--text-secondary)]">{name}</dt><dd className="min-w-0 break-words">{value}</dd></div>
        ))}
      </dl>
      {run.tests.length > 0 && (
        <div className="rounded-lg bg-black/20 px-3 py-2">
          <span className={HINT}>Test files</span>
          <ul className="mt-1 max-h-48 overflow-y-auto text-caption">{run.tests.map((file) => <li key={file} className="break-all font-mono">{file}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function Now({ pc, now }: { pc: HelperPc; now: number }) {
  if (pc.answering === false) return (
    <section>
      <h3 className="mb-1.5 font-semibold">Reconnect this computer</h3>
      <p className="text-[var(--text-secondary)]">Check that the computer is awake and Docker is running. It reconnects by itself.</p>
    </section>
  );
  if (pc.running.length) return (
    <section>
      <h3 className="mb-1.5 font-semibold">{pc.running.length > 1 ? "Current runs" : "Current run"}</h3>
      {pc.running.map((run) => <Run key={run.job_id} run={run} now={now} />)}
      <p className="mt-3 text-caption text-[var(--text-secondary)]">The PC receives the project code at this version and the tools to test it. It sends back the results and test log.</p>
    </section>
  );
  const has = installed(pc);
  return (
    <section className="max-w-[46ch] text-[var(--text-secondary)]">
      <h3 className="mb-1.5 font-semibold text-[var(--text-primary)]">No test running</h3>
      {has && <p>This computer has {has}.</p>}
      <p className="mt-2.5">Each job runs in Docker with a copy of the project code. It returns the results and test log.</p>
    </section>
  );
}

function Limits({ pc, onSave, onRemove }: { pc: HelperPc; onSave: (patch: HelperPatch) => Promise<void>; onRemove: () => Promise<void> }) {
  // Only what was touched, so a change made elsewhere shows through the rest.
  const [draft, setDraft] = useState<HelperPatch>({});
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const { suites, memory_limit_mb: limit, only_when_idle: idle } = { ...pc, ...draft };
  const dirty = suites.join() !== pc.suites.join() || limit !== pc.memory_limit_mb || idle !== pc.only_when_idle;
  useSaveSection({ dirty, discard: () => setDraft({}) });
  const change = (patch: HelperPatch) => { setDraft((old) => ({ ...old, ...patch })); setNote(null); };
  const act = async (kind: "save" | "remove", run: () => Promise<void>) => {
    setBusy(kind);
    setNote(null);
    try { await run(); }
    catch (error) { setNote({ text: failureText(error) ?? "That didn't work. Try again.", bad: true }); }
    setBusy(null);
  };
  const save = () => act("save", async () => {
    await onSave(draft);
    setDraft({});
    setNote({ text: "Saved", bad: false });
  });
  const remove = async () => {
    if (!(await confirmAction({ title: `Remove ${pc.name}?`, description: "It gets no more tests. Nothing on that computer is deleted.", confirmLabel: "Remove PC" }))) return;
    await act("remove", onRemove);
  };
  return (
    <div className="border-t border-white/10 pt-4 @min-[746px]:border-l @min-[746px]:border-t-0 @min-[746px]:pl-6 @min-[746px]:pt-0">
      <LimitFields name={pc.name} memory={pc.memory_mb} knowsIdle={pc.in_use !== null} limits={{ suites, memory_limit_mb: limit, only_when_idle: idle }}
        disabled={busy !== null} onChange={change} />
      <p className={HINT}>Changes apply to new work. Tests already running will finish.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <Button variant="secondary" size="lg" loading={busy === "remove"} disabled={busy !== null} onClick={remove}>Remove PC</Button>
        <span role="status" className={`ml-auto text-caption ${note?.bad ? "text-amber-200" : "text-emerald-300"}`}>{note?.text}</span>
        <Button variant="primary" size="lg" loading={busy === "save"} disabled={!dirty || !suites.length || busy !== null} onClick={save}>Save changes</Button>
      </div>
    </div>
  );
}

/** What a PC is running and how much of it to use, opened under its row. Only an admin gets the second half. */
export default function HelperPcDetails({ pc, now, isAdmin, onSave, onRemove }: {
  pc: HelperPc; now: number; isAdmin: boolean; onSave: (patch: HelperPatch) => Promise<void>; onRemove: () => Promise<void>;
}) {
  return (
    <div className={`grid min-w-0 items-start gap-4 px-2 pb-1 pt-4 @min-[746px]:gap-6 ${isAdmin ? "@min-[746px]:grid-cols-2" : ""}`}>
      <Now pc={pc} now={now} />
      {isAdmin && <Limits pc={pc} onSave={onSave} onRemove={onRemove} />}
    </div>
  );
}
