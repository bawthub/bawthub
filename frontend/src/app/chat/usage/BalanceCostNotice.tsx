import { useRef, type ReactNode } from "react";
import { Info } from "lucide-react";
import type { UsageBalance } from "../useUsage";
import BalanceProvenance from "./BalanceProvenance";
import { uncountedTurnsDetail, uncountedTurnsNote } from "./providerQuota";

type Acknowledgment = { acknowledged: boolean; canAcknowledge: boolean; acknowledge: () => void };

/** Acknowledgement collapses presentation, never reconciles missing costs. */
export default function BalanceCostNotice({ balance, acknowledgment, children }: {
  balance: UsageBalance;
  acknowledgment: Acknowledgment;
  children?: ReactNode;
}) {
  const summary = useRef<HTMLElement>(null);
  const explanation = uncountedTurnsDetail(balance);
  if (!explanation) return <><BalanceProvenance balance={balance} />{children}</>;
  return (
    <details open={!acknowledgment.acknowledged} className="mt-2 min-w-0 text-caption">
      <summary ref={summary} className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-white/70 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 [&::-webkit-details-marker]:hidden">
        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
        Balance details
      </summary>
      <div className="space-y-2 pb-1 leading-relaxed">
        <BalanceProvenance balance={balance} />
        <p className={acknowledgment.acknowledged ? "text-white/70" : "text-amber-300/90"}>
          <span className="font-medium">{uncountedTurnsNote(balance)}. </span>{explanation}
        </p>
        {!acknowledgment.acknowledged && acknowledgment.canAcknowledge && (
          <button type="button" onClick={() => {
            acknowledgment.acknowledge();
            summary.current?.focus();
          }} className="min-h-11 rounded-md border border-white/15 px-3 text-caption font-medium text-white/80 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300">
            Dismiss notice
          </button>
        )}
        {children}
      </div>
    </details>
  );
}
