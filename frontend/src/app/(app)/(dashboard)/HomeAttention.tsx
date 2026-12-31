"use client";

/**
 * HomeAttention — "Needs you" panel on the home screen.
 * ─────────────────────────────────────────────────────
 * Surfaces the things that otherwise sit buried inside a chat thread and
 * require the user's decision: tool APPROVALS, AskUserQuestions and computer access,
 * across every agent bot — and lets them resolve them IN PLACE without opening
 * a chat.
 *
 * Zero new resolution logic. Each item is rendered with the same self-contained
 * component the chat/timeline already use:
 *   - approvals → <ApprovalCard> (inline Approve/Deny/Respond/Cancel + continuation)
 *   - questions → <DockedQuestion> (collapsed bar → fullscreen picker + continuation)
 *
 * Data flow: the layout-level PendingApprovalsSync hydrates every agent bot's
 * approvals; useHomeAttentionHydration hydrates questions. <BotAttention> renders those buckets; unified SSE
 * events (tool_approval_required / tool_await_result / *_resolved) keep them
 * live. Bots with nothing pending render null.
 *
 * With an empty queue the panel is one quiet line on a wide Home, and nothing
 * at all on narrower ones.
 */

import { useEffect, useMemo } from "react";
import clsx from "clsx";
import Link from "@/lib/AppLink";
import { BellRing, ChevronRight, ShieldAlert } from "lucide-react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useAppStore } from "@/lib/useAppStore";
import { useChatStore } from "@/app/chat/useChatStore";
import { HomeIdleLine } from "./HomeIdleLine";
import { useHomeAttentionHydration } from "./useHomeAttentionHydration";
import { useSettled } from "./useFirstHome";
import { ApprovalCard } from "@/app/chat/ApprovalCard";
import DockedQuestion from "@/app/chat/DockedQuestion";
import {
  isClaudeAccountId,
  providerSettingsPath,
  useProviderHealth,
  useProviders,
  type ProviderDescriptor,
  type ProviderHealthEntry,
} from "@/app/providers/useProviders";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { useAccessState } from "@/app/computerAccess/useAccessState";
import ComputerAccessAttention from "./ComputerAccessAttention";
import { useSystemHealth } from "@/app/system/useSystemHealth";
import SystemHealthAttention from "@/app/system/SystemHealthAttention";
import { emitAppEvent } from "@/lib/appEvents";
import { useHeldPlace } from "@/lib/lastKnown";
import { useApprovalsReadFor } from "@/app/notifications/useCrossBotApprovalsHydration";

/** One agent bot's slice of the attention queue, hydrated by its parent. */
function BotAttention({ botId }: { botId: string }) {
  const approvals = useChatStore((s) => s.pendingApprovalsByBot[botId]);
  const questions = useChatStore((s) => s.pendingQuestionsByBot[botId]);

  const requestIds = useMemo(
    () => Object.keys(approvals ?? {}),
    [approvals],
  );
  const hasQuestions = questions ? Object.keys(questions).length > 0 : false;

  if (requestIds.length === 0 && !hasQuestions) return null;

  return (
    <div className="space-y-2">
      {requestIds.map((requestId) => (
        <ApprovalCard key={requestId} botId={botId} requestId={requestId} />
      ))}
      {hasQuestions && <DockedQuestion botId={botId} />}
    </div>
  );
}

/** A single broken/expiring provider — shows what's wrong and how to fix it.
 *  Server-URL providers are never described as a credential (TASK-2104). */
function CredentialProblem({ problem }: { problem: ProviderHealthEntry }) {
  // Fetched only while a problem is shown; its category picks the settings page.
  const { providers } = useProviders();
  const descriptor: ProviderDescriptor | undefined = providers?.find((d) => d.id === problem.id);
  const isClaude = isClaudeAccountId(problem.id);
  const details = (
    <>
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-caption font-medium text-red-200/90">
          {problem.endpoint
            ? `${problem.label} server ${problem.state === "broken" ? "isn't working" : "needs attention"}`
            : `${problem.label} credential ${problem.state === "broken" ? "expired" : "expiring"}`}
        </div>
        {problem.detail && (
          <div className="text-caption leading-snug text-white/55">{problem.detail}</div>
        )}
        {isClaude ? (
          <ClaudeUsageReconnect
            providerId={problem.id}
            onReconnected={() => {
              emitAppEvent("providers:health-refresh");
            }}
          />
        ) : (
          <div className="text-caption font-medium leading-snug text-cyan-300/80">
            {problem.endpoint
              ? "Check the server settings →"
              : problem.fix === "reconnect"
              ? "Tap to reconnect →"
              : problem.fix === "cli"
                ? "Re-run the login command on the host to refresh."
                : "Check provider credentials."}
          </div>
        )}
      </div>
    </>
  );

  if (isClaude) {
    return (
      <div className="flex w-full items-start gap-2 rounded-xl border border-red-400/20 bg-red-400/[0.06] p-3 text-left">
        {details}
      </div>
    );
  }

  return (
    <Link
      to={providerSettingsPath(descriptor)}
      className="flex w-full items-start gap-2 rounded-xl border border-red-400/20 bg-red-400/[0.06] p-3 text-left no-underline transition-colors hover:bg-red-400/[0.12]"
    >
      {details}
      <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-white/30" />
    </Link>
  );
}

export default function HomeAttention({ idle = false, onReady }: { /** Says "Nothing pending" when empty, instead of taking no room. */ idle?: boolean; /** Everything here has been read. */ onReady?: () => void }) {
  const { bots, isLoading } = useBots();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const userId = selectedUser.trim();

  const agentBots = useMemo(() => bots.filter(isAgentBot), [bots]);
  const botIdsKey = agentBots.map((b) => b.slug).join("\0");
  const questionsRead = useHomeAttentionHydration(botIdsKey, userId);
  const approvalsRead = useApprovalsReadFor((s) => s.userId === userId);
  const agentSlugs = useMemo(() => new Set(agentBots.map((b) => b.slug)), [agentBots]);

  // Provider credential health — expired/broken creds show as action items.
  const { problems: credentialProblems } = useProviderHealth();
  // Needs you = critical health only; noncritical failures surface in the bell.
  const { alerts: allHealthAlerts, isPending: healthPending } = useSystemHealth();
  // Provider rows show as their own action card above (with the reconnect
  // flow), so they aren't listed twice (TASK-2104).
  const systemHealthAlerts = allHealthAlerts.filter((a) => a.critical && a.kind !== "provider");

  // Live counts straight from the store, scoped to agent bots (the only buckets
  // this panel hydrates). Drives the header badge and whether the panel shows.
  const approvalCount = useChatStore((s) =>
    Object.entries(s.pendingApprovalsByBot).reduce(
      (n, [bot, bucket]) => (agentSlugs.has(bot) ? n + Object.keys(bucket).length : n),
      0,
    ),
  );
  const questionCount = useChatStore((s) =>
    Object.entries(s.pendingQuestionsByBot).reduce(
      (n, [bot, bucket]) => (agentSlugs.has(bot) ? n + Object.keys(bucket).length : n),
      0,
    ),
  );
  // One decision however many bots wait on it.
  const { waiting: computerRequests, needsPerson: computerNeeds, read: computerRead } = useAccessState();
  const total = (computerNeeds ? 1 : 0) + approvalCount + questionCount + credentialProblems.length + systemHealthAlerts.length;

  // The <BotAttention> list is rendered in ONE place always (so the bot cards
  // never remount when the queue flips empty↔non-empty). Only
  // the surrounding chrome toggles: a styled panel when something's pending, or
  // display:contents (zero layout, no empty gap in the home flex column) when
  // the queue is clear.
  // Until everything is read, it keeps the room it had last time (TASK-4753).
  const ready = !isLoading && !healthPending && computerRead && (agentBots.length === 0 || (questionsRead && approvalsRead));
  const [placeRef, held] = useHeldPlace<HTMLDivElement>("needs-you", { ready, present: total > 0 });
  useEffect(() => { if (ready) onReady?.(); }, [ready, onReady]);
  // Its cards take their room but stay out of sight until then: one read later
  // would push an Approve button down from under a finger.
  const settled = useSettled(ready);
  const empty = total === 0 && !held;
  return (
    <section className={empty ? "contents" : "home-content-grid__needs w-full max-w-2xl px-2"}>
      <div
        ref={placeRef}
        className={
          empty
            ? "contents"
            : "rounded-2xl border border-amber-400/25 bg-amber-500/[0.06] p-3 shadow-[0_0_30px_-12px_rgba(245,158,11,0.5)] backdrop-blur-sm sm:p-4"
        }
      >
        {empty ? idle && <HomeIdleLine icon={BellRing} title="Needs you" text={ready ? "Nothing pending" : null} /> : (
          <div className="mb-3 flex items-center gap-2">
            <BellRing className="h-4 w-4 text-amber-300" aria-hidden />
            <h2 className="text-label font-semibold uppercase tracking-[0.16em] text-amber-100/90">
              Needs you
            </h2>
            {total > 0 && <span className={clsx("ml-auto rounded-full bg-amber-500/20 px-2 py-0.5 text-caption font-semibold text-amber-200", !settled && "invisible")}>
              {total}
            </span>}
          </div>
        )}
        <div className={empty ? "contents" : clsx("space-y-2", !settled && "invisible")}>
          <SystemHealthAttention alerts={systemHealthAlerts} />
          {credentialProblems.map((p) => (
            <CredentialProblem key={p.id} problem={p} />
          ))}
          {computerNeeds && <ComputerAccessAttention requests={computerRequests} />}
          {agentBots.map((b) => (
            <BotAttention key={b.slug} botId={b.slug} />
          ))}
        </div>
      </div>
    </section>
  );
}
