import type { ReactNode } from "react";
import { Info } from "lucide-react";
import type { UsageBalance } from "../useUsage";
import BalanceProvenance from "./BalanceProvenance";
import { uncountedTurnsDetail, uncountedTurnsNote } from "./providerQuota";

/** Where a balance comes from. Turns with no recorded cost are explained here
 * and only here: nobody can fix them, so they are never shown unasked (TASK-4295). */
export default function BalanceCostNotice({ balance, children }: { balance: UsageBalance; children?: ReactNode }) {
  const explanation = uncountedTurnsDetail(balance);
  if (!explanation) return <><BalanceProvenance balance={balance} />{children}</>;
  return (
    <details className="min-w-0 text-caption">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md text-white/70 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
        Balance details
      </summary>
      <div className="space-y-2 pb-1 leading-relaxed">
        <BalanceProvenance balance={balance} />
        <p className="text-white/70">
          <span className="font-medium">{uncountedTurnsNote(balance)}. </span>{explanation}
        </p>
        {children}
      </div>
    </details>
  );
}
