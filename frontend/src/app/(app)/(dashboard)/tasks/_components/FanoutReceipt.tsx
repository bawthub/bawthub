import clsx from "clsx";
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { NOT_SENT, outcomeHeadline, type DeliveryOutcome, type FanoutResult } from "./messageBots";

/** The Message bots result: what happened to each bot, read back from the stored rows. */
const OUTCOME_TONE: Record<DeliveryOutcome["kind"], string> = {
  interrupted: "text-emerald-300/90",
  uninterruptible: "text-sky-300/90",
  steered: "text-emerald-300/90",
  started: "text-emerald-300/90",
  waiting: "text-sky-300/90",
  skipped: "text-white/50",
  unsteerable: "text-white/50",
  notSent: "text-white/50",
  cancelled: "text-white/50",
  failed: "text-red-300/90",
  pending: "text-white/50",
};

const PENDING: DeliveryOutcome = { kind: "pending", label: "pending", settled: false };

export function FanoutReceipt({ result, outcomes, settling, skipped = [], chip }: {
  result: FanoutResult;
  outcomes: Record<string, DeliveryOutcome>;
  settling: boolean;
  /** Bots the dialog left out because "Running only" had nothing to steer. */
  skipped?: ReadonlyArray<string>;
  chip: (slug: string) => ReactNode;
}) {
  const rows = [
    ...result.deliveries.map((delivery) => ({
      key: delivery.id ?? delivery.target,
      target: delivery.target,
      outcome: delivery.accepted && delivery.id
        ? outcomes[delivery.id] ?? PENDING
        : { kind: "failed" as const, label: "not accepted", settled: true },
    })),
    ...skipped.map((target) => ({ key: `skipped:${target}`, target, outcome: NOT_SENT })),
  ];
  return (
    <div className="space-y-5">
      <p className="flex items-center gap-2 text-body text-white/85" aria-live="polite">
        {settling && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-white/50" aria-label="Checking" />}
        {outcomeHeadline(rows.map((r) => r.outcome), result.refused.length)}
      </p>
      {rows.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-caption font-medium text-white/70">Bots</h4>
          <ul className="space-y-1.5">
            {rows.map(({ key, target, outcome }) => (
              <li key={key} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-white/8 px-3 py-1.5">
                {chip(target)}
                <span className={clsx("text-right text-caption", OUTCOME_TONE[outcome.kind])}>{outcome.label}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.refused.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-caption font-medium text-amber-200/90">Refused ({result.refused.length})</h4>
          <ul className="space-y-1.5">
            {result.refused.map((refusal) => (
              <li key={refusal.target} className="rounded-lg border border-amber-400/20 bg-amber-500/[0.06] px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  {chip(refusal.target)}
                  <span className="font-mono text-caption text-amber-200/90">{refusal.error}</span>
                </div>
                {refusal.detail && <p className="mt-1 text-caption text-white/55">{refusal.detail}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
