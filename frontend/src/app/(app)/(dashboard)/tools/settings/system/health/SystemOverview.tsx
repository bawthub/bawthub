import { useMemo, type ReactNode } from "react";
import { Container, KeyRound, Loader2, Radar, RefreshCw } from "lucide-react";
import clsx from "clsx";
import Link from "@/lib/AppLink";
import type { SystemHealthPayload } from "@/lib/systemHealth";
import { formatRelativeTime } from "@/lib/dates";
import { buildSystemSections, SECTION_LABEL, type SystemItem } from "./systemSections";
import { GroupFold, MutedMark, shownSince, STATUS_DOT, stateWord, useFoldState, WatchedRow } from "./SystemRows";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../../../../tasks/_components/RetryButton";

const PANE = "min-w-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)]";
const LINK = "inline-flex min-h-11 items-center whitespace-nowrap text-caption text-cyan-300 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300";

function SectionCard({ icon, title, explanation, links, children, id }: {
  icon: ReactNode; title: string; explanation: string; links: ReactNode; children: ReactNode; id: string;
}) {
  return (
    <section aria-labelledby={id} className={PANE}>
      <header className="flex flex-wrap items-center gap-x-3 border-b border-white/[0.08] px-3 @[28rem]:px-4">
        <h2 id={id} className="flex min-h-11 items-center gap-2 text-body font-semibold text-[var(--text-primary)]">
          <span aria-hidden="true" className="text-white/60">{icon}</span>{title}
        </h2>
        <p className="order-last min-w-0 basis-full pb-2 text-caption text-white/45 @[40rem]:order-none @[40rem]:basis-0 @[40rem]:flex-1 @[40rem]:pb-0">{explanation}</p>
        <div className="ml-auto flex gap-3">{links}</div>
      </header>
      {children}
    </section>
  );
}

/**
 * TASK-3140: Settings → System. Top line and Problems span the page; below,
 * Containers on the left and the rest on the right on a wide pane, each
 * column growing on its own; one column otherwise.
 */
export default function SystemOverview({ payload, loading, error, onRetry, retrying, checking, onCheckNow, onConfigure, servicesPage, llmExtra, maintenance }: {
  payload: SystemHealthPayload | undefined;
  loading: boolean;
  error: Error | null;
  /** Loads the status again; "Check now" runs every check instead. */
  onRetry: () => void;
  retrying: boolean;
  checking: boolean;
  onCheckNow: () => void;
  /** Left out for someone who can't change the monitors. */
  onConfigure?: () => void;
  /** This install has the Services page to link to. */
  servicesPage: boolean;
  /** Facts shown inside the opened llm-bawt app row. */
  llmExtra?: ReactNode;
  maintenance: ReactNode;
}) {
  const sections = useMemo(() => buildSystemSections(payload?.checks ?? []), [payload]);
  const folds = useFoldState();
  const problems = sections.problems.length;
  // Without a verdict an empty section means unknown, not "nothing is monitored".
  const empty = (text: string) => <p className="px-4 py-3 text-caption text-white/55">{payload ? text : "Couldn't be loaded."}</p>;
  const extra = (item: SystemItem) => (item.check.slug === "llm-bawt.app" ? llmExtra : null);

  return (
    <div className="mx-auto w-full max-w-3xl @[68rem]:max-w-[88rem]">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        {payload && !payload.checks.length ? <span className="text-caption text-white/55">No checks set up</span> : payload ? (
          <>
            <span className={clsx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption",
              problems === 0 ? "border-emerald-300/35 bg-emerald-400/10 text-emerald-200"
                : sections.problems.some((p) => p.check.status === "down") ? "border-red-300/35 bg-red-400/10 text-red-200"
                  : "border-amber-300/35 bg-amber-400/10 text-amber-200")}
            >
              <span aria-hidden="true">●</span>{problems === 0 ? "All OK" : `${problems} ${problems === 1 ? "problem" : "problems"}`}
            </span>
            <span className="text-caption text-white/55">
              {payload.checks.length} checks · checked {formatRelativeTime(payload.checkedAt)}
            </span>
          </>
        ) : loading ? <span className="text-caption text-white/55">Checking…</span> : null}
        <span className="flex-1" />
        <button type="button" onClick={onCheckNow} disabled={checking} aria-label="Check now" title="Check now"
          className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-white/15 text-caption text-white/80 hover:bg-white/5 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-cyan-300 @[28rem]:px-3">
          {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}<span className="hidden @[28rem]:inline">Check now</span>
        </button>
      </div>

      {error ? (
        <Notice tone="error" className="mb-3"
          title={payload ? "System status couldn't be refreshed. Showing the last loaded results." : "System status couldn't be loaded."}
          action={<RetryButton label="Retry loading system status" onRetry={onRetry} retrying={retrying} />}>
          {error.message}
        </Notice>
      ) : null}

      {problems ? (
        <section aria-label="Problems" className={clsx(PANE, "mb-3", sections.problems.some((p) => p.check.status === "down") ? "border-red-300/35 bg-red-400/[0.05]" : "border-amber-300/35 bg-amber-400/[0.05]")}>
          <ul className="divide-y divide-white/[0.06]">
            {sections.problems.map(({ check, section }) => {
              const word = stateWord(check);
              return (
                <li key={check.slug} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-2 @[28rem]:px-4" data-health-problem={check.slug}>
                  <span aria-hidden="true" className={clsx("h-2 w-2 shrink-0 translate-y-[-1px] rounded-full", STATUS_DOT[check.status])} />
                  <b className="font-semibold text-[var(--text-primary)]">{check.name}</b>
                  <span className={clsx("text-caption", word.className)}>{word.text}</span>
                  <MutedMark check={check} />
                  {check.reason ? <span className="min-w-0 basis-full break-words pl-4 text-caption text-white/65 [overflow-wrap:anywhere] @[40rem]:basis-auto @[40rem]:flex-1 @[40rem]:pl-0"><span aria-hidden="true" className="hidden @[40rem]:inline">· </span>{check.reason}</span> : <span className="flex-1" />}
                  <span className="whitespace-nowrap pl-4 text-caption text-white/45 @[40rem]:pl-0">
                    {SECTION_LABEL[section]}
                    {shownSince(check) ? <> · since {formatRelativeTime(shownSince(check))}</> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {payload || !loading ? (
        <div className="flex flex-col gap-3 @[68rem]:flex-row @[68rem]:items-start">
          <div className="flex min-w-0 flex-col gap-3 @[68rem]:flex-1">
            <SectionCard id="system-containers" icon={<Container className="h-4 w-4" />} title="Containers"
              explanation="Programs running on the server"
              links={servicesPage ? <Link to="/ops/services" className={LINK}>Services →</Link> : null}>
              {sections.containers.length ? sections.containers.map((group) => (
                <GroupFold key={group.key} group={group} open={folds.isOpen(`c:${group.key}`, group.status)}
                  onToggle={() => folds.toggle(`c:${group.key}`, group.status)} renderExtra={extra} />
              )) : empty("No containers are monitored.")}
            </SectionCard>
          </div>
          <div className="flex min-w-0 flex-col gap-3 @[68rem]:flex-1">
            <SectionCard id="system-accounts" icon={<KeyRound className="h-4 w-4" />} title="Accounts & keys"
              explanation="AI models, search and services the bots sign in to"
              links={<><Link to="/settings/integrations" className={LINK}>Integrations →</Link><Link to="/ops/limits" className={LINK}>Limits →</Link></>}>
              {sections.accounts.length ? sections.accounts.map((group) => (
                <GroupFold key={group.key} group={group} open={folds.isOpen(`a:${group.key}`, group.status)}
                  onToggle={() => folds.toggle(`a:${group.key}`, group.status)} />
              )) : empty("No accounts are monitored.")}
            </SectionCard>
            <SectionCard id="system-watched" icon={<Radar className="h-4 w-4" />} title="Watched outside the app"
              explanation="House, backups and network"
              links={onConfigure ? <button type="button" onClick={onConfigure} className={LINK}>Edit monitors →</button> : null}>
              {sections.watched.length ? (
                <ul className="px-3 py-1.5 @[28rem]:px-4">{sections.watched.map((item) => <WatchedRow key={item.check.slug} item={item} />)}</ul>
              ) : empty(`Nothing outside the app is watched yet.${onConfigure ? " Add a check from Edit monitors." : ""}`)}
            </SectionCard>
            {maintenance}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 @[68rem]:flex-row">
          {[0, 1].map((i) => <div key={i} className={clsx(PANE, "h-48 animate-pulse @[68rem]:flex-1")} />)}
        </div>
      )}
    </div>
  );
}
