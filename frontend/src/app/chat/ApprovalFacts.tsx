"use client";

/**
 * Key data points for an approval card. Every referenceable value opens a
 * popup in place: TASK-N → the shared task modal; operations → their catalog
 * entry; URLs, hashes, JSON and long values → an anchored popover with the
 * full value, copy, and (for URLs) open-in-new-tab.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, ExternalLink, Loader2 } from "lucide-react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import Link from "@/lib/AppLink";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { api, type Operation } from "@/lib/opsApi";
import { copyToClipboard } from "@/lib/clipboard";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { baseToolName, factOpensPopup, parseApprovalPrompt, splitTaskRefs, type ApprovalFact } from "./approvalSummary";

const POPOVER_CLASS =
  "floating-glass-surface w-[min(26rem,calc(100vw-16px))] rounded-xl border border-white/15 p-3 text-caption text-white/80 shadow-xl";
const LINK_CLASS =
  "rounded-sm text-sky-300/90 underline decoration-sky-300/30 underline-offset-2 transition-colors hover:text-sky-200 hover:decoration-sky-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/60";

function TaskLink({ id }: { id: string }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        useTaskModalStore.getState().openTask(id);
      }}
      className={`font-mono ${LINK_CLASS}`}
      title={`Open ${id}`}
    >
      {id}
    </button>
  );
}

/** Plain text with any embedded TASK-N references made clickable. */
function TextWithTasks({ text }: { text: string }) {
  return (
    <>
      {splitTaskRefs(text).map((part, i) =>
        part.task ? <TaskLink key={i} id={part.text} /> : <span key={i}>{part.text}</span>,
      )}
    </>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyToClipboard(value)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        }
      }}
      className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-caption text-white/65 transition-colors hover:bg-white/[0.06] hover:text-white/90"
    >
      {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Trigger + anchored popover pair; the trigger is styled as a link. */
function PopupTrigger({
  label,
  className = "",
  title,
  children,
}: {
  label: ReactNode;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        title={title}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`min-w-0 text-left ${LINK_CLASS} ${className}`}
      >
        {label}
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={anchorRef} className={POPOVER_CLASS}>
        {children}
      </AnchoredPopover>
    </>
  );
}

function FactPopup({ fact }: { fact: ApprovalFact }) {
  return (
    <div className="space-y-2">
      <div className="text-caption font-semibold uppercase tracking-wider text-white/45">{fact.label}</div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-white/10 bg-black/30 px-2.5 py-2 font-mono text-caption leading-snug text-white/85">
        {fact.value}
      </pre>
      <div className="flex justify-end gap-1.5">
        <CopyButton value={fact.value} />
        {fact.kind === "url" && (
          <a
            href={fact.value}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-sky-400/30 px-2 py-1 text-caption text-sky-200/85 transition-colors hover:bg-sky-500/10 hover:text-sky-100"
          >
            <ExternalLink className="h-3 w-3" aria-hidden /> Open
          </a>
        )}
      </div>
    </div>
  );
}

function FactValue({ fact }: { fact: ApprovalFact }) {
  if (fact.kind === "task") return <TaskLink id={fact.value} />;
  if (!factOpensPopup(fact)) {
    return <span className="break-words text-white/85"><TextWithTasks text={fact.value} /></span>;
  }
  return (
    <PopupTrigger label={fact.display} className="truncate" title={`Show full ${fact.label}`}>
      <FactPopup fact={fact} />
    </PopupTrigger>
  );
}

export function ApprovalFactList({ facts }: { facts: ApprovalFact[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border border-white/[0.07] bg-black/20 px-2.5 py-2 font-mono text-caption leading-snug">
      {facts.map((fact) => (
        <div key={fact.key} className="contents">
          <dt className="whitespace-nowrap font-sans text-caption uppercase tracking-wide text-white/40">{fact.label}</dt>
          <dd className="flex min-w-0">
            <FactValue fact={fact} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function OperationDetail({ slug }: { slug: string }) {
  const [op, setOp] = useState<Operation | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<Operation>(`/ops/operations/${encodeURIComponent(slug)}`).then(
      (row) => live && setOp(row),
      (err: Error) => live && setError(err.message || "Could not load operation"),
    );
    return () => {
      live = false;
    };
  }, [slug]);

  if (error) return <p className="text-rose-300/90">{error}</p>;
  if (!op) {
    return (
      <p className="inline-flex items-center gap-1.5 text-white/50">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading operation…
      </p>
    );
  }
  const rows: Array<[string, string | null]> = [
    ["status", op.enabled ? "enabled" : "disabled"],
    ["risk", op.risk_level],
    ["category", op.category],
    ["executor", op.executor_kind],
    ["target", op.target_host],
    ["timeout", `${op.timeout_seconds}s`],
    ["version", `v${op.version}`],
  ];
  return (
    <div className="space-y-2">
      <div>
        <div className="font-semibold text-white/90">{op.title || op.slug}</div>
        <div className="font-mono text-caption text-white/45">{op.slug}</div>
      </div>
      {op.description && <p className="leading-snug text-white/65">{op.description}</p>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-caption uppercase tracking-wide text-white/40">{k}</dt>
            <dd className="truncate font-mono text-white/80">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex justify-end">
        <Link
          href="/ops/approvals"
          className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-caption text-white/65 transition-colors hover:bg-white/[0.06] hover:text-white/90"
        >
          <ExternalLink className="h-3 w-3" aria-hidden /> Governance
        </Link>
      </div>
    </div>
  );
}

/** Headline of the card; an operation slug opens its catalog entry. */
export function ApprovalTitle({ title, kind }: { title: string; kind: "operation" | "text" }) {
  const text = "font-mono text-label font-semibold leading-snug";
  if (kind === "operation") {
    return (
      <PopupTrigger label={title} className={`${text} break-all text-amber-100`} title="Show operation details">
        <OperationDetail slug={title} />
      </PopupTrigger>
    );
  }
  return (
    <p className={`${text} line-clamp-2 break-words text-amber-100`}>
      <TextWithTasks text={title} />
    </p>
  );
}

function AdminOnly({ className, children }: { className: string; children: ReactNode }) {
  return useIsAdmin() ? children : (
    <p className={`text-caption leading-snug text-white/70 ${className}`}>Only an admin can change API keys. Ask one to do it.</p>
  );
}

/**
 * Wraps every Approve button. Provider keys are shared by the whole install, so
 * the server takes only an admin's Approve (TASK-4695); anyone else is told so.
 */
export function ApproveGate({ toolName, noteClassName = "", children }: { toolName: string; noteClassName?: string; children: ReactNode }) {
  return baseToolName(toolName) === "provider_key" ? <AdminOnly className={noteClassName}>{children}</AdminOnly> : children;
}

/**
 * The approval's prompt (TASK-1474). A one-line policy reason stays a muted
 * sentence; a multi-line card body keeps its lines, flags ALL-CAPS-led lines
 * and shows every "Label: value" in full, never elided.
 */
export function ApprovalPrompt({ prompt, className = "" }: { prompt: string; className?: string }) {
  const lines = parseApprovalPrompt(prompt);
  if (lines.length === 0) return null;
  if (lines.length === 1) {
    return <p className={`text-caption leading-snug text-white/45 ${className}`}>{prompt.trim()}</p>;
  }
  return (
    <div className={`space-y-1 rounded-lg border border-white/[0.07] bg-black/20 px-2.5 py-2 text-caption leading-snug ${className}`}>
      {lines.map((line, i) => {
        if (line.kind === "alert") {
          return (
            <p key={i} role="note" className="break-words rounded-md border-l-2 border-amber-400/70 bg-amber-500/[0.08] px-2 py-1 font-semibold text-amber-200/95">
              {line.text}
            </p>
          );
        }
        if (line.kind === "field") {
          return (
            <div key={i} className="min-w-0">
              <div className="text-caption uppercase tracking-wide text-white/40">{line.label}</div>
              <div className="whitespace-pre-wrap break-words font-mono text-caption text-white/80">{line.value}</div>
            </div>
          );
        }
        return <p key={i} className="break-words text-white/60">{line.text}</p>;
      })}
    </div>
  );
}
