import clsx from "clsx";
import type { ReactNode } from "react";
import { Ban, ShieldAlert, ThumbsDown, ThumbsUp } from "lucide-react";

import { ApprovalPrompt, ApproveGate } from "@/app/chat/ApprovalFacts";
import { useBotIcon } from "@/lib/bots/useBotIcon";

import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import { SEV_COLOR, type ApprovalRequest, type Policy } from "@/lib/opsApi";

/**
 * The actionable half of the page: calls a bot is blocked on right now.
 *
 * Each row names the rule that stopped it, because the most common next move
 * after seeing a false positive is fixing the rule that caused it.
 */
export default function PendingPanel({
  requests,
  resolvingIds,
  policies,
  now,
  onResolve,
  onEditRule,
  catalogCount = 0,
  catalog,
}: {
  requests: ApprovalRequest[];
  resolvingIds: string[];
  policies: Policy[];
  now: number;
  onResolve: (req: ApprovalRequest, decision: "approve" | "deny" | "cancel") => void;
  onEditRule: (policy: Policy) => void;
  /** Pending ops catalog edit batches (TASK-2713), counted and shown here so
   *  "Waiting on you" never reads 0 while one is pending. */
  catalogCount?: number;
  catalog?: ReactNode;
}) {
  const botIcon = useBotIcon();
  const hasPending = requests.length + catalogCount > 0;
  return (
    <div
      className={clsx(
        "rounded-2xl border p-4",
        hasPending ? "border-amber-400/30 bg-amber-500/[0.04]" : "border-white/10 bg-black/20",
      )}
    >
      <div className="mb-3 flex items-center gap-2">
        <ShieldAlert className={clsx("h-4 w-4", hasPending ? "text-amber-400" : "text-white/30")} />
        <h2 className="text-body font-semibold text-white">Waiting on you</h2>
        <span
          className={clsx(
            "rounded-full px-2 py-0.5 text-caption font-semibold",
            hasPending ? "bg-amber-500/20 text-amber-300" : "bg-white/10 text-white/50",
          )}
        >
          {requests.length + catalogCount}
        </span>
      </div>
      {catalog}
      {requests.length === 0 ? (catalogCount > 0 ? null : (
        <div className="py-4 text-caption text-white/30">
          No pending requests in this loaded page. Approved and denied calls appear in Audit.
        </div>
      )) : (
        <div className="space-y-2">
          {requests.map((r) => {
            const matched = r.policy_id ? policies.find((p) => p.id === r.policy_id) : undefined;
            const hasLabel = r.label && r.label !== r.subject;
            return (
              <div key={r.id} className="@container/request rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={clsx(
                      "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
                      SEV_COLOR[r.severity],
                    )}
                  >
                    {r.severity}
                  </span>
                  <span className="font-mono text-caption text-white/70">
                    {botIcon(r.bot_id)} {r.bot_id || r.user_id || "unknown caller"} · {r.tool_name}
                  </span>
                  {r.backend && r.backend !== "claude-code" && (
                    <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-caption text-white/40">
                      {r.backend}
                    </span>
                  )}
                  {r.created_at && (
                    <span
                      className="text-caption tabular-nums text-white/35"
                      title={formatFullTimestamp(r.created_at)}
                    >
                      {formatRelativeTime(r.created_at, now)}
                    </span>
                  )}
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                    <ApproveGate toolName={r.tool_name} noteClassName="basis-full @md/request:mr-1.5 @md/request:basis-auto">
                      <button
                        type="button"
                        disabled={resolvingIds.includes(r.id)}
                        onClick={() => onResolve(r, "approve")}
                        className="flex min-h-11 items-center gap-1 rounded-lg disabled:cursor-not-allowed disabled:opacity-40 bg-emerald-600/80 px-2.5 py-1 text-caption font-medium text-white hover:bg-emerald-600"
                        title="Approve — run it and continue the turn."
                      >
                        <ThumbsUp className="h-3 w-3" /> {resolvingIds.includes(r.id) ? "Resolving…" : "Approve"}
                      </button>
                    </ApproveGate>
                    <button
                      type="button"
                      disabled={resolvingIds.includes(r.id)}
                      onClick={() => onResolve(r, "cancel")}
                      className="flex min-h-11 items-center gap-1 rounded-lg disabled:cursor-not-allowed disabled:opacity-40 border border-white/15 px-2.5 py-1 text-caption text-white/60 hover:bg-white/[0.06] hover:text-white/90"
                      title="Cancel — silently drop it. The agent is NOT told and spends no tokens."
                    >
                      <Ban className="h-3 w-3" /> Cancel
                    </button>
                    <button
                      type="button"
                      disabled={resolvingIds.includes(r.id)}
                      onClick={() => onResolve(r, "deny")}
                      className="flex min-h-11 items-center gap-1 rounded-lg disabled:cursor-not-allowed disabled:opacity-40 border border-red-500/30 px-2.5 py-1 text-caption text-red-400 hover:bg-red-500/10"
                      title="Deny this call and request a continuation notifying the agent."
                    >
                      <ThumbsDown className="h-3 w-3" /> Deny
                    </button>
                  </div>
                </div>

                {hasLabel && <p className="mt-1 text-caption text-white/50">{r.label}</p>}

                <pre className="mt-1.5 max-h-20 overflow-auto whitespace-pre-wrap break-words rounded bg-black/40 p-1.5 font-mono text-caption text-white/80">
                  {r.subject}
                </pre>

                {r.prompt && <ApprovalPrompt prompt={r.prompt} className="mt-1.5" />}

                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/30">
                  {matched ? (
                    <button
                      type="button"
                      onClick={() => onEditRule(matched)}
                      className="relative text-left text-sky-400/80 after:absolute after:inset-x-0 after:-inset-y-[13px] after:hidden after:content-[''] hover:text-sky-300 hover:underline pointer-coarse:after:block"
                    >
                      stopped by rule #{matched.order} {matched.tool_name} · {matched.matcher_type} — edit
                    </button>
                  ) : (
                    <span>{r.policy_id ? `Rule ${r.policy_id} is unavailable in the current list` : "No policy id recorded — server default or native gate"}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
