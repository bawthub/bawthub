"use client";

// Compact, centered system notification for approval continuations
// (TASK-305; MCP result variants added in TASK-639). Extracted out of
// MessageList.tsx, which is on the anti-monolith shrink list. TASK-1631: the
// collapsed card names the target and outcome; tapping expands the receipt.

import * as React from "react";
import {
  CheckCircle2,
  ChevronDown,
  MessageSquare,
  ShieldCheck,
  ShieldOff,
  ShieldX,
  XCircle,
} from "lucide-react";
import { formatMessageTimestamp } from "./chatTimestamps";
import type { ParsedApprovalContinuation } from "./approvalContinuation";
import type { ApprovalContinuationKind } from "./approvalContinuation";
import { api } from "@/app/(app)/(dashboard)/tools/approvals/_lib/types";
import { ApprovalContinuationDetails } from "./ApprovalContinuationDetails";
import { opsHeadline, parseContinuationJob, type OpsCatalogLabel } from "./approvalContinuationView";

const CONTINUATION_STYLES: Record<
  ApprovalContinuationKind,
  { icon: React.ReactNode; label: string; border: string; bg: string; text: string }
> = {
  approved: {
    icon: <ShieldCheck className="h-3 w-3" />,
    label: "Approved",
    border: "border-emerald-400/30",
    bg: "bg-emerald-500/[0.06]",
    text: "text-emerald-300/90",
  },
  denied: {
    icon: <ShieldX className="h-3 w-3" />,
    label: "Denied",
    border: "border-rose-400/30",
    bg: "bg-rose-500/[0.06]",
    text: "text-rose-300/90",
  },
  responded: {
    icon: <MessageSquare className="h-3 w-3" />,
    label: "Responded",
    border: "border-sky-400/30",
    bg: "bg-sky-500/[0.06]",
    text: "text-sky-300/90",
  },
  reviewed: {
    icon: <ShieldOff className="h-3 w-3" />,
    label: "Declined",
    border: "border-white/15",
    bg: "bg-white/[0.04]",
    text: "text-white/60",
  },
  // MCP approvals differ from harness ones in a way worth showing: by the time
  // this renders, the tool has already run server-side. "Approved" would
  // understate it — the work is done.
  executed: {
    icon: <CheckCircle2 className="h-3 w-3" />,
    label: "Ran",
    border: "border-emerald-400/30",
    bg: "bg-emerald-500/[0.06]",
    text: "text-emerald-300/90",
  },
  failed: {
    icon: <XCircle className="h-3 w-3" />,
    label: "Failed",
    border: "border-rose-400/30",
    bg: "bg-rose-500/[0.06]",
    text: "text-rose-300/90",
  },
};

// One catalog read per operation slug per page; a failed read stays null and
// the headline falls back to the slug's humanized last segment.
const catalogLabels = new Map<string, Promise<OpsCatalogLabel | null>>();

function loadCatalogLabel(slug: string): Promise<OpsCatalogLabel | null> {
  let pending = catalogLabels.get(slug);
  if (!pending) {
    pending = api<OpsCatalogLabel>(`/ops/operations/${encodeURIComponent(slug)}`).catch(() => null);
    catalogLabels.set(slug, pending);
  }
  return pending;
}

function useCatalogLabel(slug: string | undefined): OpsCatalogLabel | null {
  const [label, setLabel] = React.useState<OpsCatalogLabel | null>(null);
  React.useEffect(() => {
    if (!slug) return;
    let live = true;
    void loadCatalogLabel(slug).then((row) => live && setLabel(row));
    return () => {
      live = false;
    };
  }, [slug]);
  return label;
}

export function ApprovalContinuationCard({
  continuation,
  timestamp,
  animate,
}: {
  continuation: ParsedApprovalContinuation;
  timestamp: ReturnType<typeof formatMessageTimestamp>;
  animate: boolean;
}) {
  const { kind, toolName, detail, result, approvalRequestId } = continuation;
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();
  const job = React.useMemo(() => (result ? parseContinuationJob(result) : null), [result]);
  const catalog = useCatalogLabel(job?.operation);
  const headline = job ? opsHeadline(job, catalog) : null;
  // A failed ops job keeps the red treatment even when the envelope said ok.
  const style = CONTINUATION_STYLES[headline?.failed && kind === "executed" ? "failed" : kind];
  const expandable = !!result || !!approvalRequestId;

  const summary = (
    <>
      <span className={`flex shrink-0 items-center gap-1.5 text-caption font-semibold ${style.text}`}>
        {style.icon}
        {!headline && style.label}
      </span>
      {headline ? (
        <>
          <span className="min-w-0 truncate text-caption font-medium text-white/85" title={headline.target}>
            {headline.target}
          </span>
          {headline.outcome && (
            <span className={`shrink-0 text-caption ${style.text}`}>{headline.outcome}</span>
          )}
        </>
      ) : (
        <>
          {/* An ops_run refused before dispatch has no job to name; its error says it all. */}
          {!(toolName === "ops_run" && detail) && (
            <span className="shrink-0 text-caption text-white/40">{toolName}</span>
          )}
          {detail && (
            <span
              className="min-w-0 truncate text-caption text-white/50 [font-family:var(--font-mono),ui-monospace,SFMono-Regular,monospace]"
              title={detail}
            >
              {detail}
            </span>
          )}
        </>
      )}
      {timestamp && (
        <span className="ml-auto shrink-0 pl-1 text-caption text-white/25" title={timestamp.full}>
          {timestamp.short}
        </span>
      )}
    </>
  );

  return (
    <div className={`flex justify-center ${animate ? "animate-slide-in-right" : ""}`}>
      <div
        className={`min-w-0 max-w-full border ${style.border} ${style.bg} ${
          open ? "w-full max-w-xl rounded-xl" : "rounded-full"
        }`}
        data-approval-request-id={approvalRequestId}
      >
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen((value) => !value)}
            className={`flex min-h-11 w-full min-w-0 items-center gap-2 px-3 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-cyan-300 ${
              open ? "rounded-t-xl" : "rounded-full"
            }`}
          >
            {summary}
            <ChevronDown
              aria-hidden
              className={`h-3.5 w-3.5 shrink-0 text-white/40 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        ) : (
          <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">{summary}</div>
        )}
        {open && (
          <div id={panelId} className="border-t border-white/[0.06] px-3 py-2">
            <ApprovalContinuationDetails
              toolName={toolName}
              job={job}
              result={result}
              approvalRequestId={approvalRequestId}
            />
          </div>
        )}
      </div>
    </div>
  );
}
