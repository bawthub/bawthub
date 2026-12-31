"use client";

/**
 * Task popup "Steps" (TASK-1616). Bots record plans, designs, findings and
 * review notes as steps, so the popup shows them in task order. Each row with
 * output is a toggle that reveals the output as markdown. Long lists keep the
 * latest steps plus every step still open (pending, running, failed) and fold
 * the rest of the finished ones behind "Show all".
 */

import type { StepStatus } from "@/lib/wire/tasks";
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import type { AgentStep } from "@/app/tasks/api";
import StepTypeIcon from "./StepTypeIcon";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";

/** Finished steps kept visible at the end of a long list. */
export const RECENT_STEP_COUNT = 5;

const OPEN_STATUSES: ReadonlySet<StepStatus> = new Set(["PENDING", "RUNNING", "FAILED"]);

const STATUS_LABEL: Record<StepStatus, string> = {
  PENDING: "Pending",
  RUNNING: "Running",
  COMPLETED: "Done",
  FAILED: "Failed",
  SKIPPED: "Skipped",
};

const STATUS_STYLE: Record<StepStatus, string> = {
  PENDING: "border-white/20 text-white/70",
  RUNNING: "border-sky-300/40 bg-sky-400/10 text-sky-200",
  COMPLETED: "border-emerald-300/30 bg-emerald-400/10 text-emerald-200",
  FAILED: "border-red-300/40 bg-red-400/10 text-red-200",
  SKIPPED: "border-white/10 text-white/50",
};

/**
 * Steps to render, in task order. Lists no longer than the recent window plus
 * one show in full; otherwise only the last `RECENT_STEP_COUNT` steps and any
 * open step (pending, running, failed) earlier in the list stay visible.
 */
export function visibleSteps(steps: readonly AgentStep[], showAll: boolean): { visible: AgentStep[]; hiddenCount: number } {
  if (showAll || steps.length <= RECENT_STEP_COUNT + 1) return { visible: [...steps], hiddenCount: 0 };
  const cutoff = steps.length - RECENT_STEP_COUNT;
  const visible = steps.filter((step, index) => index >= cutoff || OPEN_STATUSES.has(step.status));
  return { visible, hiddenCount: steps.length - visible.length };
}

function StepStatusBadge({ status }: { status: StepStatus }) {
  return (
    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-caption font-medium ${STATUS_STYLE[status] ?? STATUS_STYLE.PENDING}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function StepRow({ step, number }: { step: AgentStep; number: number }) {
  const [open, setOpen] = useState(false);
  const outputId = `task-step-output-${step.id}`;
  const heading = (
    <>
      <span className="w-6 shrink-0 pt-0.5 text-right text-caption tabular-nums text-white/45">{number}</span>
      <StepTypeIcon type={step.type} size={14} className="mt-1" />
      {/* Narrow panes stack the badge under the title so the title keeps the width. */}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:gap-2">
        <span className="min-w-0 self-stretch text-body leading-6 text-white/90 [overflow-wrap:anywhere] sm:flex-1">{step.title}</span>
        <StepStatusBadge status={step.status} />
      </span>
    </>
  );

  if (!step.output) {
    return (
      <li className="flex min-h-11 items-start gap-2 rounded-xl border border-white/8 px-3 py-2.5">
        {heading}
        <span className="w-4 shrink-0" aria-hidden />
      </li>
    );
  }

  return (
    <li className="rounded-xl border border-white/8">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={outputId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-start gap-2 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      >
        {heading}
        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-white/50 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {/* The panel always exists so aria-controls resolves; its markdown renders only when open. */}
      <div id={outputId} hidden={!open} className="border-t border-white/8 px-3 py-3 sm:pl-11">
        {open && (
          <>
            {step.filePath && <p className="mb-2 break-all font-mono text-caption text-white/55">{step.filePath}</p>}
            <RichMarkdown content={step.output} htmlCards="compact" className="markdown-body chat-markdown chat-compact break-words text-label leading-relaxed text-white/85" />
          </>
        )}
      </div>
    </li>
  );
}

export default function TaskStepsSection({ steps, closedTask = false }: { steps: readonly AgentStep[]; closedTask?: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const headingId = useId();
  if (steps.length === 0) return null;
  const { visible, hiddenCount } = visibleSteps(steps, showAll);
  const done = steps.filter((step) => step.status === "COMPLETED" || step.status === "SKIPPED").length;
  const numberOf = new Map(steps.map((step, index) => [step.id, index + 1]));

  const content = (
    <section data-task-jump={closedTask ? undefined : "Steps"} aria-labelledby={headingId} className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 id={headingId} className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">Steps</h4>
        <span className="text-caption text-white/55">{done} of {steps.length} done</span>
      </div>
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="min-h-11 rounded-lg px-3 text-body text-blue-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70"
        >
          Show {hiddenCount} earlier {hiddenCount === 1 ? "step" : "steps"}
        </button>
      )}
      <ol className="space-y-1.5">
        {visible.map((step) => <StepRow key={step.id} step={step} number={numberOf.get(step.id) ?? 0} />)}
      </ol>
      {showAll && steps.length > RECENT_STEP_COUNT + 1 && (
        <button
          type="button"
          onClick={() => setShowAll(false)}
          className="min-h-11 rounded-lg px-3 text-body text-blue-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70"
        >
          Show recent steps only
        </button>
      )}
    </section>
  );
  return closedTask ? (
    <TaskHistoryDisclosure jump="Steps" label={`Work log: ${steps.length} ${steps.length === 1 ? "step" : "steps"}`}>
      {content}
    </TaskHistoryDisclosure>
  ) : content;
}
