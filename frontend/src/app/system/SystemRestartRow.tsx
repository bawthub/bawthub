import { forwardRef } from "react";
import { RotateCw } from "lucide-react";
import { opsElapsed, type RestartBannerRow } from "./opsStrip";

/**
 * TASK-3250: a server restart in progress, as its own amber row in the system
 * banner (beside the freeze row), so anyone glancing at the chat sees it. It
 * replaces the restart's ops-strip item and clears into the "Server back up"
 * toast. "Server restarting: <service>" stays whole; who and which card follow
 * (wrapping to a second line on phones), and the clock counts from the
 * restart's actual start.
 */
export const SystemRestartRows = forwardRef<HTMLDivElement, { rows: readonly RestartBannerRow[]; now: number }>(
  function SystemRestartRows({ rows, now }, ref) {
    if (rows.length === 0) return null;
    return (
      <div ref={ref} data-system-restart className="flex grow flex-col">
        {rows.map((row) => (
          <div
            key={row.job.id}
            data-system-restart-row={row.job.id}
            className="flex min-h-9 min-w-0 grow flex-wrap items-center gap-x-2 gap-y-0.5 bg-amber-500/30 px-2 py-1 text-caption text-amber-50 shadow-[inset_0_1px_0_rgba(253,230,138,0.35)] sm:min-h-8"
          >
            <RotateCw className="h-4 w-4 shrink-0 animate-spin text-amber-200 motion-reduce:animate-none" aria-hidden />
            <span className="flex min-w-0 flex-1 items-baseline gap-1">
              <strong className="shrink-0 whitespace-nowrap font-semibold text-white">Server restarting:</strong>
              <span className="min-w-0 truncate font-mono text-white" title={row.target}>{row.target}</span>
            </span>
            <span data-restart-who className="flex min-w-0 shrink items-baseline gap-1 text-amber-100/85">
              <span className="truncate">by {row.requester}</span>
              {row.card && <span className="shrink-0">· {row.card}</span>}
            </span>
            {row.startedAt && <span data-restart-clock className="shrink-0 tabular-nums text-amber-100/85">{opsElapsed(row.startedAt, now)}</span>}
            {row.held && <span data-held-messages className="basis-full pl-6 text-amber-50/90">{row.held}</span>}
          </div>
        ))}
      </div>
    );
  },
);
