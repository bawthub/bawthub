import { forwardRef, useState, type ReactNode } from "react";
import { ExternalLink, Loader2, Snowflake } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { signInWithPasskey } from "@/lib/auth/authClient";
import { FREEZE_QUERY_KEY, useFreezeActions } from "@/lib/systemFreezeApi";
import { freezeScopeLabel, type SystemFreeze, type SystemFreezeStatus } from "@/lib/systemGate";

function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** True when the status announces a live freeze. */
export function freezeIsLive(status: SystemFreezeStatus | undefined): status is SystemFreezeStatus {
  return !!status?.frozen && status.freezes.length > 0;
}

export interface SystemFreezeRowViewProps {
  status: SystemFreezeStatus | undefined;
  formatTime?: (iso: string) => string;
  busy?: boolean;
  error?: string | null;
  /** Lift every live freeze; `override` also lifts other people's. */
  onLift?: (override: boolean) => void;
  /** Sign in here (passkey) so the lift control works; offered only when status.signInAt is "here". */
  onSignIn?: () => void;
}

/**
 * The freeze row at the bottom of the ops drawer (TASK-2854): who froze the
 * system, why, when it lifts, and the control that lifts it. It stays visible
 * whether the drawer is collapsed or open. Nothing renders unless a freeze is
 * live; an unavailable status renders nothing, since chat shows any refusal.
 */
export const SystemFreezeRowView = forwardRef<HTMLDivElement, SystemFreezeRowViewProps>(function SystemFreezeRowView(
  { status, formatTime = clockTime, busy = false, error = null, onLift, onSignIn }, ref,
) {
  const [confirming, setConfirming] = useState(false);
  // A phone has no hover, so tapping the summary shows it in full (wrapped).
  const [expanded, setExpanded] = useState(false);
  if (!freezeIsLive(status)) return null;
  // The freeze that lasts longest decides when everything is clear again.
  const [lead, ...others] = [...status.freezes].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));
  const inRoom = status.freezes.every((f) => f.admitUser);
  const foreign = status.freezes.filter((f) => !f.mine);
  const owners = [...new Set(foreign.map((f) => f.actor))].join(", ");
  const button = "-my-1 inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-sky-200 disabled:opacity-50 motion-reduce:transition-none sm:min-h-7";
  const summary = `${inRoom ? "In the room" : "System frozen"} by ${lead.actor}${lead.reason ? `: ${lead.reason}` : ""}`;
  let action: ReactNode;
  if (!status.canManage) {
    // TASK-2854: offer only a sign-in that can actually verify someone. A
    // frontend that can't (no sessions, no trusted proxy) sends them to the
    // manage page on one that can; the freeze is the same everywhere.
    const elsewhere = status.signInAt !== "here" && status.signInAt ? new URL(status.signInAt) : null;
    action = status.signInAt === "here" ? (
      <button type="button" disabled={busy} onClick={onSignIn} title="Lifting a freeze needs a signed-in person"
        className={`${button} border border-sky-200/40 text-sky-50 hover:bg-sky-200/15`}>
        {busy && <Loader2 aria-hidden className="h-3 w-3 animate-spin" />}Sign in to lift
      </button>
    ) : elsewhere ? (
      <a href={elsewhere.href} target="_blank" rel="noopener noreferrer"
        title={`This site can't verify who you are; lift it at ${elsewhere.host}`}
        className={`${button} border border-sky-200/40 text-sky-50 hover:bg-sky-200/15`}>
        Lift<span className="hidden sm:inline">&nbsp;at {elsewhere.host}</span>
        <ExternalLink aria-hidden className="h-3 w-3" />
      </a>
    ) : (
      <span className="shrink-0 text-sky-100/70" title="Lifting a freeze needs a verified person; this site can't verify anyone">
        Can't lift here
      </span>
    );
  } else if (foreign.length > 0 && confirming) {
    action = (
      <span className="flex shrink-0 items-center gap-1">
        <button type="button" disabled={busy} onClick={() => { setConfirming(false); onLift?.(true); }}
          title={`Lift ${owners}'s freeze; logged as your override`}
          className={`${button} bg-amber-300/90 text-slate-950 hover:bg-amber-200`}>
          {busy && <Loader2 aria-hidden className="h-3 w-3 animate-spin" />}Override {owners}
        </button>
        <button type="button" onClick={() => setConfirming(false)} className={`${button} font-normal text-sky-100/80 hover:bg-white/10`}>
          Cancel
        </button>
      </span>
    );
  } else {
    action = (
      <button type="button" disabled={busy} onClick={() => (foreign.length > 0 ? setConfirming(true) : onLift?.(false))}
        className={`${button} bg-sky-100 text-slate-950 hover:bg-white`}>
        {busy && <Loader2 aria-hidden className="h-3 w-3 animate-spin" />}Lift
      </button>
    );
  }
  return (
    <div
      ref={ref}
      data-system-freeze-row
      data-in-room={inRoom ? "" : undefined}
      className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-sky-500/30 px-2 py-1 text-caption text-sky-50 shadow-[inset_0_1px_0_rgba(186,230,253,0.35)] sm:min-h-8"
    >
      <Snowflake className="h-4 w-4 shrink-0 text-sky-200" aria-hidden />
      <button type="button" data-freeze-summary aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}
        title={expanded ? undefined : summary}
        className={`min-w-0 flex-1 cursor-pointer rounded-sm text-left focus-visible:outline-2 focus-visible:outline-sky-200 ${expanded ? "basis-full whitespace-normal break-words" : "truncate"}`}>
        <strong className="font-semibold uppercase tracking-wide text-white">{inRoom ? "In the room" : "System frozen"}</strong>
        {" by "}<span className="font-mono text-white">{lead.actor}</span>
        {lead.reason && <span className="text-sky-50/90">: {lead.reason}</span>}
        {!lead.scope.allAgents && <span className="text-sky-100/70"> ({freezeScopeLabel(lead.scope)})</span>}
        {others.length > 0 && <span className="text-sky-100/70"> · +{others.length} more</span>}
      </button>
      <span className="shrink-0 tabular-nums text-sky-100/85" title={lead.expiresAt}>until {formatTime(lead.expiresAt)}</span>
      {action}
      {error && <span role="alert" className="basis-full truncate text-red-200" title={error}>{error}</span>}
    </div>
  );
});

/** Lift each live freeze: your own plainly, someone else's as an override. */
async function liftAll(freezes: readonly SystemFreeze[], override: boolean, thaw: (gateId: number, override: boolean) => Promise<unknown>) {
  for (const freeze of freezes) {
    if (!freeze.mine && !override) continue;
    await thaw(freeze.gateId, !freeze.mine);
  }
}

/** The freeze row with its lift and sign-in actions wired up. */
export const SystemFreezeRow = forwardRef<HTMLDivElement, { status: SystemFreezeStatus | undefined }>(function SystemFreezeRow({ status }, ref) {
  const queryClient = useQueryClient();
  const { thaw } = useFreezeActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (err) { setError(err instanceof Error ? err.message : "That didn't work"); } finally { setBusy(false); }
  };
  return (
    <SystemFreezeRowView
      ref={ref}
      status={status}
      busy={busy}
      error={error}
      onLift={(override) => void run(() => liftAll(status?.freezes ?? [], override,
        (gateId, asOverride) => thaw.mutateAsync({ gateId, override: asOverride })))}
      onSignIn={() => void run(async () => {
        const problem = await signInWithPasskey();
        if (problem) throw new Error(problem);
        await queryClient.invalidateQueries({ queryKey: FREEZE_QUERY_KEY, exact: true });
      })}
    />
  );
});
