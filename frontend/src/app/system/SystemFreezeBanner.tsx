import { Snowflake } from "lucide-react";
import Link from "@/lib/AppLink";
import { currentFreezeStatus, useSystemFreeze } from "@/lib/systemFreezeApi";
import { freezeScopeLabel, type SystemFreezeStatus } from "@/lib/systemGate";
import { MOBILE_CHROME_ATTR, MOBILE_CHROME_OFFSET_VAR } from "@/lib/mobileChrome";

export const FREEZE_MANAGE_HREF = "/ops/approvals?tab=operations";

function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/**
 * The global freeze banner (TASK-1233): who froze the system, why, and when
 * it lifts. Nothing renders unless a freeze is live; an unavailable status
 * also renders nothing, since chat shows any refusal on its own.
 */
export function SystemFreezeBannerView({ status, formatTime = clockTime, inStack = false }: {
  status: SystemFreezeStatus | undefined;
  formatTime?: (iso: string) => string;
  inStack?: boolean;
}) {
  if (!status?.frozen || status.freezes.length === 0) return null;
  // The freeze that lasts longest decides when everything is clear again.
  const [lead, ...others] = [...status.freezes].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));
  const scope = freezeScopeLabel(lead.scope);
  return (
    <div
      role="status"
      aria-live="polite"
      className={`floating-glass-surface pointer-events-auto mx-auto flex w-fit items-center gap-2 rounded-full border px-3 py-1 text-caption text-white/80 ${inStack ? "min-w-0 max-w-full" : "fixed inset-x-0 z-[90] max-w-[calc(100vw-1.5rem)]"}`}
      {...(inStack ? {} : { [MOBILE_CHROME_ATTR]: "sticky" })}
      style={inStack ? undefined : { top: `calc(var(--app-nav-height, 56px) + var(--app-secondary-nav-height, 0px) - var(${MOBILE_CHROME_OFFSET_VAR}, 0px) + 0.375rem)` }}
    >
      <Snowflake className="h-3.5 w-3.5 flex-shrink-0 text-sky-300" aria-hidden />
      <span className="min-w-0 truncate">
        <span className="font-semibold text-white/90">
          {status.freezes.every((f) => f.admitUser) ? "In the room" : "System frozen"}
        </span>
        {" by "}<span className="font-mono text-white/90">{lead.actor}</span>
        {lead.reason && <>: {lead.reason}</>}
        {!lead.scope.allAgents && <span className="text-white/50"> ({scope})</span>}
      </span>
      <span className="flex-shrink-0 tabular-nums text-white/60" title={lead.expiresAt}>
        until {formatTime(lead.expiresAt)}
      </span>
      {others.length > 0 && <span className="flex-shrink-0 text-white/50">+{others.length} more</span>}
      <Link href={FREEZE_MANAGE_HREF} className="flex-shrink-0 text-sky-300/90 underline-offset-2 hover:text-sky-200 hover:underline">
        Manage
      </Link>
    </div>
  );
}

export default function SystemFreezeBanner() {
  return <SystemFreezeBannerView status={currentFreezeStatus(useSystemFreeze())} />;
}
