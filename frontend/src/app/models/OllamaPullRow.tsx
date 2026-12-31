"use client";

import clsx from "clsx";
import { X } from "lucide-react";
import { useState } from "react";

import { removeOllamaPull, startOllamaPull, type OllamaPull } from "./ollamaPullsLive";
import { formatDownloadBytes } from "@/lib/format";

const actionClass = "inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-caption focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
const quietClass = `${actionClass} text-white/70 enabled:hover:bg-white/[0.05]`;
const mainClass = `${actionClass} font-medium text-cyan-200 enabled:hover:bg-cyan-400/10`;

function statusText(pull: OllamaPull): string {
  if (pull.state === "failed") return pull.error ?? "The download failed.";
  if (pull.state === "done") return "Downloaded";
  if (!pull.total) return "Starting download…";
  if (pull.completed >= pull.total) return `Finishing… · ${formatDownloadBytes(pull.total)}`;
  return `Downloading · ${pull.percent}% · ${formatDownloadBytes(pull.completed)} of ${formatDownloadBytes(pull.total)}`;
}

/**
 * One server-side download (TASK-3733): progress with Cancel, then the
 * finished model with Add, or what went wrong with Try again. The same row
 * shows in the Add model window and in the account's section on Models.
 */
export function OllamaPullRow({ pull, onAdd, readOnly = false, className }: { pull: OllamaPull; onAdd?: () => void; readOnly?: boolean; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = pull.name ?? pull.model;
  const running = pull.state === "running";
  const failed = error !== null || pull.state === "failed";
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't work."); } finally { setBusy(false); }
  };
  return (
    <div className={clsx("min-w-0", className)}>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 py-1.5">
          <p className="truncate text-body font-medium text-white/85" title={pull.model}>{name}</p>
          <p role={failed ? "alert" : undefined} className={clsx("text-caption tabular-nums [overflow-wrap:anywhere]", failed ? "text-red-300/80" : "text-white/60")}>{error ?? statusText(pull)}</p>
        </div>
        {readOnly ? null : <>
        {pull.state === "done" && onAdd ? <button type="button" onClick={onAdd} aria-label={`Add ${name}`} className={mainClass}>Add</button> : null}
        {pull.state === "failed" ? <button type="button" disabled={busy} onClick={() => void run(() => startOllamaPull(pull.access, pull.model, pull.context_length))} aria-label={`Try downloading ${name} again`} className={mainClass}>Try again</button> : null}
        {running
          ? <button type="button" disabled={busy} onClick={() => void run(() => removeOllamaPull(pull.id))} aria-label={`Cancel downloading ${name}`} className={quietClass}>Cancel</button>
          : <button type="button" disabled={busy} onClick={() => void run(() => removeOllamaPull(pull.id))} aria-label={`Dismiss ${name}`} title="Dismiss" className={`${quietClass} w-11 justify-center`}><X className="h-4 w-4" /></button>}
        </>}
      </div>
      {running ? (
        <div role="progressbar" aria-label={`Downloading ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pull.percent} className="mb-2 mr-2 h-1 overflow-hidden rounded-full bg-white/[0.08]">
          <div className="h-full bg-cyan-300/70 transition-[width]" style={{ width: `${pull.percent}%` }} />
        </div>
      ) : null}
    </div>
  );
}
