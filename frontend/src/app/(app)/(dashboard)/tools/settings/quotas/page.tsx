"use client";

import { failureInWords } from "@/lib/requestError";
import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Loader2, RefreshCw } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useProviderHealth, useProviders } from "@/app/providers/useProviders";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import { reportName, type ProviderUsage } from "@/app/chat/useUsage";
import { mergeProviderBalance, mergePushedReport, mergeRecentBalanceUpdates, pushedReport, type ProviderUsagePush } from "@/app/chat/usage/balanceEvents";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { Select } from "@/lib/ui/Select";
import { AccountDetails, accountId, canEditBalance, timeAgo, type Account } from "./accounts";
import { accountTone, AccountTiles } from "./AccountTiles";
import { byAccount } from "../../_components/quotaCards";
import { ToolWastePanel, toolRangeText } from "./ToolWastePanel";
import { helperRangeText, UtilityUsagePanel } from "./UtilityUsagePanel";
import { DetailDialog, dialogAccentButton, dialogButton } from "./usageParts";
import { Notice } from "@/lib/ui/Notice";
import { emitAppEvent, onAppEvent } from "@/lib/appEvents";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { asSentence } from "@/lib/asSentence";
import { busyClick } from "@/lib/pressFeedback";

interface AllUsage {
  fetched_at: number;
  providers: ProviderUsage[];
}

const RANGE_DAYS = [1, 7, 30] as const;
/** Query keys of the breakdown panels, so Refresh covers the whole page. */
const USAGE_BREAKDOWN_KEYS = ["utility-usage", "tool-waste"] as const;

/** Provider id from a `#balance-<provider>` link (chat links here to set one). */
function linkedBalance(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    return hash.startsWith("balance-") ? hash.slice("balance-".length) : null;
  } catch { return null; }
}

function RangeField({ label, value, onChange, text }: { label: string; value: number; onChange: (days: number) => void; text: (days: number) => string }) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <div className="text-white">{label}</div>
      <Select value={String(value)} onChange={(next) => onChange(Number(next))} triggerClassName="min-h-11 w-full"
        options={RANGE_DAYS.map((days) => ({ value: String(days), label: text(days) }))} />
    </div>
  );
}

/** Where usage goes. Helpers count UTC days and tools count rolling hours, so
 * each keeps its own range. */
function UsageBreakdown() {
  const [helperDays, setHelperDays] = useState(1);
  const [toolDays, setToolDays] = useState(7);
  const [draft, setDraft] = useState<{ helper: number; tool: number } | null>(null);
  return (
    <>
      <div className="mb-2.5 mt-5 flex items-center justify-between gap-3">
        <h2 className="text-title font-semibold text-white">Usage breakdown</h2>
        <button type="button" onClick={() => setDraft({ helper: helperDays, tool: toolDays })} aria-haspopup="dialog" className={headerButton}>
          <CalendarDays className="h-4 w-4" aria-hidden="true" />Date ranges
        </button>
      </div>
      <div className="grid items-start gap-3 @[58rem]:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] @[58rem]:grid-rows-[auto_1fr] @[58rem]:gap-4">
        <UtilityUsagePanel days={helperDays} className="@[58rem]:col-start-1 @[58rem]:row-start-1" />
        <ToolWastePanel days={toolDays}
          botsClassName="@[58rem]:col-start-2 @[58rem]:row-span-2 @[58rem]:row-start-1"
          toolsClassName="@[58rem]:col-start-1 @[58rem]:row-start-2" />
      </div>
      {draft && (
        <DetailDialog title="Date ranges" onClose={() => setDraft(null)} footer={<>
          <button type="button" className={clsx(dialogButton, "ml-auto")} onClick={() => setDraft(null)}>Cancel</button>
          <button type="button" className={dialogAccentButton} onClick={() => { setHelperDays(draft.helper); setToolDays(draft.tool); setDraft(null); }}>Apply</button>
        </>}>
          <p>Subscription windows and API credit stay as they are.</p>
          <RangeField label="Helper model" value={draft.helper} onChange={(helper) => setDraft({ ...draft, helper })} text={helperRangeText} />
          <RangeField label="Tools and bots" value={draft.tool} onChange={(tool) => setDraft({ ...draft, tool })} text={toolRangeText} />
        </DetailDialog>
      )}
    </>
  );
}

const headerButton = "flex min-h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-caption font-medium text-white/85 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-60 pointer-coarse:min-h-11";

// ── Main page ──────────────────────────────────────────────────────────

function QuotasPage() {
  const queryClient = useQueryClient();
  const [data, setData] = useState<AllUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);
  const [linked, setLinked] = useState(linkedBalance);
  const [opened, setOpened] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const isAdmin = useIsAdmin();
  const now = useMinuteNow();
  const { inactive, error: inactiveError, setInactive } = useInactiveUsageProviders();

  const updateVisibility = async (provider: string, value: boolean) => {
    setUpdatingProvider(provider);
    setVisibilityError(null);
    try {
      await setInactive(provider, value);
    } catch (e) {
      setVisibilityError(e instanceof Error ? e.message : "Could not update provider visibility");
    } finally {
      setUpdatingProvider(null);
    }
  };

  // Reads can overlap (Refresh, a saved balance, a reconnect): the last one started wins.
  const latestLoad = useRef(0);
  // Reports pushed while that read runs: its answer may be older than they are.
  const pushedMeanwhile = useRef<ProviderUsage[] | null>(null);
  const load = useCallback(async (force: boolean) => {
    const id = ++latestLoad.current;
    pushedMeanwhile.current = [];
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (force) q.set("force", "true");
      const qs = q.toString();
      const url = `/api/chat/proxy/v1/usage${qs ? `?${qs}` : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw failureInWords(res, new Error(`Usage request failed (${res.status})`));
      const json = (await res.json()) as AllUsage;
      if (id === latestLoad.current) setData({ ...json, providers: json.providers.map((report) =>
        mergeRecentBalanceUpdates((pushedMeanwhile.current ?? []).reduce(mergePushedReport, report))) });
      return true;
    } catch (e) {
      if (id === latestLoad.current) setError(e instanceof Error ? e.message : "Failed to fetch usage data");
      return false;
    } finally {
      if (id === latestLoad.current) {
        pushedMeanwhile.current = null;
        setLoading(false);
      }
    }
  }, []);
  // Usage pushed while the app was asleep or offline is not replayed: read it again.
  useLiveRefresh(() => { void load(false); }, {});

  const refreshAll = () => {
    void load(true);
    for (const key of USAGE_BREAKDOWN_KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
  };

  useEffect(() => {
    const t = setTimeout(() => void load(false), 0);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    const offBalance = onAppEvent("app:provider-balance", (update) => {
      setData((current) => current ? {
        ...current, providers: current.providers.map((report) => mergeProviderBalance(report, update)),
      } : current);
    });
    // Subscription windows the server just read for a turn, as the chat shows them.
    const offUsage = onAppEvent("app:provider-usage", (push) => {
      const report = pushedReport(push as ProviderUsagePush | null | undefined);
      if (!report) return;
      pushedMeanwhile.current?.push(report);
      setData((current) => current ? {
        ...current, providers: current.providers.map((old) => mergeRecentBalanceUpdates(mergePushedReport(old, report))),
      } : current);
    });
    const onSaved = () => void load(true);
    const offSaved = onAppEvent("app:provider-balance-saved", onSaved);
    return () => {
      offBalance();
      offUsage();
      offSaved();
    };
  }, [load]);

  const { health, refresh: refreshHealth } = useProviderHealth();
  const { providers: descriptors, refresh: refreshProviders } = useProviders();
  useEffect(() => {
    const onHashChange = () => setLinked(linkedBalance());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  /** Refresh everything after a reconnect — usage, health, and provider descriptors.
   *  Also fires the global event so the Home "Needs you" banner updates. */
  const handleReconnected = useCallback(() => {
    void load(true);
    void refreshHealth();
    void refreshProviders();
    emitAppEvent("providers:health-refresh");
  }, [load, refreshHealth, refreshProviders]);

  const accounts: Account[] = (data?.providers ?? []).map((provider) => {
    const adapter = accountId(provider);
    return { provider, health: health?.find((h) => h.id === adapter), descriptor: descriptors?.find((d) => d.id === adapter) };
  });
  const hiddenAccounts = accounts.filter((account) => inactive.has(account.provider.provider));
  const rank = (account: Account) => ({ error: 0, warning: 1, none: 2 })[accountTone(account, now) ?? "none"];
  const visible = accounts.filter((account) => !inactive.has(account.provider.provider))
    .sort((a, b) => rank(a) - rank(b) || byAccount(a.provider, b.provider));
  const issues = visible.filter((account) => accountTone(account, now)).length;
  const cached = visible.filter((account) => account.provider.cached).length;
  // A link to a balance nobody can enter shows the account instead.
  const linkedAccount = accounts.find((account) => account.provider.provider === linked);
  const linkedForm = isAdmin && !!linkedAccount && visible.includes(linkedAccount) && canEditBalance(linkedAccount);
  const current = accounts.find((account) => account.provider.provider === opened) ?? (linkedForm ? undefined : linkedAccount);

  const closeLinked = () => {
    if (!linked) return;
    setLinked(null);
    // Drop the used link so following it again opens the form again.
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  };
  const closeAccount = () => {
    setOpened(null);
    closeLinked();
  };

  return (
    <div className="@container mx-auto w-full max-w-[1500px] pb-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3">
          <h1 className="text-subtitle font-semibold text-white">Limits</h1>
          {data && (
            <p className="flex items-center gap-1.5 text-caption text-white/70">
              <span aria-hidden="true" className={clsx("h-2 w-2 rounded-full", issues || error ? "bg-amber-400" : "bg-emerald-400")} />
              {[`${visible.length} account${visible.length === 1 ? "" : "s"}`, cached && `${cached} cached`,
                issues && `${issues} need${issues === 1 ? "s" : ""} attention`, `updated ${timeAgo(data.fetched_at, now)}`].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {hiddenAccounts.length > 0 && (
            <button type="button" onClick={() => setShowHidden(true)} aria-haspopup="dialog"
              className="min-h-9 rounded-lg px-2 text-caption text-cyan-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11">
              Hidden ({hiddenAccounts.length})
            </button>
          )}
          <button type="button" onClick={refreshAll} disabled={loading} className={headerButton}>
            <RefreshCw className={clsx("h-4 w-4", loading && "motion-safe:animate-spin")} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {loading && !data && (
        <div role="status" className="flex items-center justify-center gap-2 py-12 text-body text-white/65">
          <Loader2 className="h-5 w-5 motion-safe:animate-spin" aria-hidden="true" />
          Loading accounts…
        </div>
      )}

      {error && (
        <Notice tone="error" className="mb-3" action={<button type="button" onClick={(event) => busyClick(event, () => load(false))}
            className="min-h-9 rounded-lg px-2 text-caption font-medium underline underline-offset-2 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11">
            Try again
          </button>}>{asSentence(error)}{data ? " Showing the last loaded values." : ""}</Notice>
      )}

      {(visibilityError || inactiveError) && (
        <p role="alert" className="mb-3 text-body text-red-300">
          {visibilityError || "Could not load hidden accounts; showing all of them."}
        </p>
      )}

      {data && (accounts.length === 0
        ? <p className="rounded-xl border border-white/10 px-4 py-6 text-center text-body text-white/65">No accounts connected</p>
        : <AccountTiles accounts={visible} readOnly={!isAdmin} onDetails={setOpened} onReconnected={handleReconnected}
            onRenamed={async () => { await Promise.all([load(true), refreshProviders()]); }}
            linked={linkedForm && !opened ? linked : null} onLinkedClosed={closeLinked} />)}

      <UsageBreakdown />

      {current && (
        <DetailDialog title={reportName(current.provider)} onClose={closeAccount}>
          <AccountDetails
            key={current.provider.provider}
            account={current}
            hidden={inactive.has(current.provider.provider)}
            updating={updatingProvider !== null}
            onReconnected={handleReconnected}
            onBalanceRefresh={async () => {
              void queryClient.invalidateQueries({ queryKey: ["provider-usage"] });
              if (!await load(true)) throw new Error("Current credit could not be refreshed.");
            }}
            onVisibility={() => {
              void updateVisibility(current.provider.provider, !inactive.has(current.provider.provider));
              closeAccount();
            }}
          />
        </DetailDialog>
      )}

      {showHidden && hiddenAccounts.length > 0 && (
        <DetailDialog title="Hidden accounts" onClose={() => setShowHidden(false)}>
          <p>Hidden from usage screens only. Their models and sign-ins stay available.{isAdmin ? "" : " Only an admin can show them again."}</p>
          {visibilityError && <p role="alert" className="text-red-300">{visibilityError}</p>}
          <ul>
            {hiddenAccounts.map(({ provider }) => (
              <li key={provider.provider} className="flex min-h-14 items-center justify-between gap-3 border-b border-white/[0.07]">
                <span className="min-w-0 break-words text-white">{reportName(provider)}</span>
                {isAdmin && <button type="button" disabled={updatingProvider !== null} aria-label={`Show ${reportName(provider)}`}
                  onClick={() => void updateVisibility(provider.provider, false)} className={dialogButton}>Show</button>}
              </li>
            ))}
          </ul>
        </DetailDialog>
      )}
    </div>
  );
}

export default function QuotasPageWrapper() {
  return (
    <Suspense>
      <QuotasPage />
    </Suspense>
  );
}
