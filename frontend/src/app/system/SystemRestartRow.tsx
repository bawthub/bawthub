import { forwardRef } from "react";
import { RotateCw } from "lucide-react";
import { locksMessaging } from "./liveOpsJobs";
import { opsElapsed, type RestartBannerRow } from "./opsStrip";
import { useOpsRequester } from "./useOpsRequester";

/**
 * TASK-3250: a server restart in progress, as its own amber row in the system
 * banner (beside the freeze row), so anyone glancing at the chat sees it. It
 * replaces the restart's ops-strip item and clears into the "back up"
 * toast. Several restarts share a line when the strip is wide enough. Who and
 * which card follow the service (on a second line on phones), and the clock
 * counts from the restart's actual start.
 */
export const SystemRestartRows = forwardRef<HTMLDivElement, { rows: readonly RestartBannerRow[]; now: number }>(
  function SystemRestartRows({ rows, now }, ref) {
    const requester = useOpsRequester();
    if (rows.length === 0) return null;
    return (
      <div ref={ref} data-system-restart className={`grid shrink-0 grow grid-cols-1 bg-[#4f391d] ${rows.length > 1 ? "@min-[1200px]:grid-cols-2" : ""}`}>
        {rows.map((row) => (
          <div
            key={row.job.id}
            data-system-restart-row={row.job.id}
            // Yellow like the strip's jobs when it stops chat (TASK-4971).
            className={`flex min-h-9 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 px-3 py-1.5 text-label text-[#ffefcb] shadow-[inset_0_1px_#886332,inset_-1px_0_#876634] @min-[600px]:justify-center @min-[600px]:px-4 ${locksMessaging(row.job) ? "bg-[#6b5306]" : ""}`}
          >
            <span className="flex min-w-0 basis-full items-center gap-2 text-body text-[#fffbeb] @min-[600px]:basis-auto">
              <RotateCw className="h-4 w-4 shrink-0 animate-spin text-[#ffd574] motion-reduce:animate-none" aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]"><strong className="font-medium">Restarting</strong> {row.target}</span>
            </span>
            <span data-restart-who className="flex min-w-0 items-center gap-2.5 pl-6 @min-[600px]:border-l @min-[600px]:border-[#95734a] @min-[600px]:pl-3">
              {requester(row.requester)}
              {row.card && <span className="shrink-0 text-caption text-[#ffdfad]">{row.card}</span>}
            </span>
            {row.startedAt && <span data-restart-clock className="ml-auto shrink-0 text-right font-medium tabular-nums text-[#fff9e5] @min-[600px]:ml-0 @min-[600px]:min-w-12">{opsElapsed(row.startedAt, now)}</span>}
            {row.held && <span data-held-messages className="basis-full pl-6 @min-[600px]:pl-0 @min-[600px]:text-center">{row.held}</span>}
          </div>
        ))}
      </div>
    );
  },
);
