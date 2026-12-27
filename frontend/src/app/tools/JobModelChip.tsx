"use client";

import clsx from "clsx";
import { ServerCog } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import type { JobModel } from "@/app/tools/jobModel";
import type { ModelEndpoint } from "@/lib/api-types";
import { ModelPickerModal } from "@/app/models/ModelPickerModal";

const CHIP = "inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.05] py-1 pl-2 pr-2.5 text-label font-medium text-white/75";

/** The "Background jobs" chip in Who runs what (TASK-3848): a bot-like chip that opens the model picker. Without `onChange` it is only a label. */
export function JobModelChip({ jobs, onChange }: { jobs: JobModel; onChange?: (endpoint: ModelEndpoint) => void }) {
  const [open, setOpen] = useState(false);
  const face = <><ServerCog className="h-4 w-4 shrink-0" aria-hidden />Background jobs</>;
  if (!onChange) return <span title="Chat titles, summaries and other background work." className={CHIP}>{face}</span>;
  return <>
    <button type="button" onClick={() => setOpen(true)} disabled={jobs.saving || jobs.state !== "ready"} aria-haspopup="dialog" aria-label="Change the model background jobs use"
      title="Chat titles, summaries and other background work. Click to change the model."
      className={clsx(CHIP, "touch-manipulation hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-300 disabled:cursor-default disabled:opacity-60 pointer-coarse:min-h-11")}>
      {face}
    </button>
    {open ? <ModelPickerModal open mode="endpoint" onClose={() => setOpen(false)}
      value={jobs.endpoint?.id ?? null}
      onChange={(endpoint) => { if (endpoint) onChange(endpoint); }}
      endpoints={jobs.endpoints}
      subtitle="Default for background jobs · chat titles, summaries and more"
      currentLabel={jobs.ref || null}
      footerNote={<>Subscriptions can&apos;t run background jobs. To give one job its own model, or set a backup, open <Link to="/ops/automation" className="text-cyan-300/85 underline underline-offset-2">Ops → System jobs</Link>.</>}
    /> : null}
  </>;
}
