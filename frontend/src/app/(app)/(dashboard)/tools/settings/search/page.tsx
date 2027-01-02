"use client";

import clsx from "clsx";
import { Loader2 } from "lucide-react";
import { useRef, useState } from "react";

import { endpointName } from "@/app/models/endpointOptions";
import { ModelSelect } from "@/app/models/ModelSelect";
import { integrationDetailPath } from "@/app/integrations/integrationPages";
import { providerSettingsPath, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import { jobModelEndpoint, useJobEndpoints } from "@/app/tools/jobModel";
import { endpointRef } from "@/app/tools/routing/api";
import { failureText } from "@/lib/apiClient";
import Link from "@/lib/AppLink";
import { Button, Notice, RadioGroup, Switch } from "@/lib/ui";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import {
  isStandIn, keyRejected, searchHealth, useSearchSettings, usesMode,
  type SearchChange, type SearchDepth, type SearchSettings, type SearchSource, type XMode,
} from "./searchSettings";

/**
 * Settings > Search (TASK-4680): the search every bot uses and where it looks.
 * The server lists the sources, so a new one shows up here by itself. Keys are
 * kept in Settings > Integrations; this page only links there.
 */

const DEPTHS: { value: SearchDepth; label: string; description: string }[] = [
  { value: "deep", label: "Deep search", description: "Reads pages and uses a model to pick the most useful findings. Takes longer and uses more tokens." },
  { value: "quick", label: "Quick search", description: "Returns links and short previews without opening pages or using a sorting model." },
];
const X_MODES: { key: XMode; label: string; said: string }[] = [
  { key: "off", label: "Off", said: "Bots won’t search X." },
  { key: "asked", label: "Only when asked", said: "Bots search X only when you ask for it." },
  { key: "news", label: "Also for news", said: "Bots may now run paid X searches for news without being asked." },
];

const BOX = "min-w-0 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-3.5 @[58rem]/search:p-4.5";
const HEADING = "text-body font-semibold text-[var(--text-primary)]";
const QUIET = "text-caption text-[var(--text-secondary)]";
const ACTION = "min-h-11 whitespace-nowrap";
const LINK = "rounded text-cyan-300 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300";

type Save = (change: SearchChange) => void;

function SortingModel({ settings, isAdmin, onSave }: { settings: SearchSettings; isAdmin: boolean; onSave: Save }) {
  const list = useJobEndpoints();
  const named = (ref: string | null) => {
    const endpoint = ref ? jobModelEndpoint(ref, list.data ?? []) : undefined;
    return endpoint ? endpointName(endpoint) : ref;
  };
  const { sort_model: chosen } = settings;
  const utility = chosen ? null : named(settings.sort_model_in_use);
  return (
    <div className="mt-4 border-t border-[var(--border-default)] pt-4">
      <h2 className={HEADING}>Model for sorting results</h2>
      {isAdmin ? (
        <ModelSelect
          mode="endpoint"
          className="mt-2"
          triggerClassName="min-h-11"
          // -1: a saved model this list can't match still shows by name.
          value={chosen ? jobModelEndpoint(chosen, list.data ?? [])?.id ?? -1 : null}
          currentLabel={chosen}
          onChange={(endpoint) => onSave({ sort_model: endpoint ? endpointRef(endpoint) : "" })}
          endpoints={list.data}
          loading={list.isLoading}
          error={failureText(list.error)}
          includeNone
          noneLabel="Use utility model"
        />
      ) : <p className="mt-1 text-body text-white/85 [overflow-wrap:anywhere]">{chosen ? named(chosen) : "Utility model"}</p>}
      <p className={clsx(QUIET, "mt-2 [overflow-wrap:anywhere]")}>
        {chosen ? "Only deep search uses this choice. "
          : utility ? `Uses the current utility model, ${utility}. ` : "No utility model is set. "}
        If it can’t sort results, bots get the links instead.
      </p>
    </div>
  );
}

/** Where a source's key is added or replaced. */
function keyPage(id: string, providers: ProviderDescriptor[] | null): string {
  if (!providers) return "/settings/integrations";
  const account = providers.find((one) => one.id === id);
  return account ? providerSettingsPath(account) : integrationDetailPath(id);
}

type Note = { kind: "ask" } | { kind: "mode" } | { kind: "said"; text: string; failed?: boolean };

function SourceRow({ source, xMode, keyHref, isAdmin, onSave, onTest }: {
  source: SearchSource;
  xMode: XMode;
  keyHref: string;
  isAdmin: boolean;
  onSave: Save;
  onTest: () => Promise<SearchSource>;
}) {
  const [note, setNote] = useState<Note | null>(null);
  const [testing, setTesting] = useState(false);
  const testRef = useRef<HTMLButtonElement>(null);
  const { label, connected, enabled } = source;
  const byMode = usesMode(source);
  const rejected = keyRejected(source);
  const failed = connected && source.working === false;
  // Top right of a narrow row, where the switch would be.
  const actionOnTop = byMode || !connected;

  const run = async () => {
    setNote(null);
    setTesting(true);
    testRef.current?.focus();
    try {
      const result = await onTest();
      // A failure is told by the row itself, from the source's new status.
      if (result.working) setNote({ kind: "said", text: `Test passed. ${label} returned results.` });
    } catch (error) {
      setNote({ kind: "said", failed: true, text: failureText(error) ?? "The test couldn’t run. Try again." });
    } finally {
      setTesting(false);
    }
  };

  const [state, tone] = !connected ? ["Not connected", ""]
    : rejected ? ["Key rejected", "text-rose-300"]
      : failed ? ["Not working", "text-rose-300"]
        : [source.needs_key ? "Connected" : "No key needed", "text-emerald-300"];
  const details = [
    source.paid ? "Paid per search" : "Free",
    !connected ? (enabled && !byMode ? "On when connected" : null)
      : failed ? "Last search failed" : source.working ? "Working" : "Not tested",
    isAdmin ? null : byMode ? X_MODES.find((mode) => mode.key === xMode)?.label : !enabled ? "Off" : connected ? "On" : null,
  ].filter(Boolean);

  return (
    <li data-source={source.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-[var(--border-default)] py-3 last:pb-0 @[34rem]:grid-cols-[minmax(0,1fr)_auto_3.5rem]">
      <div className="min-w-0">
        <h3 className="text-body font-semibold text-[var(--text-primary)]">{label}</h3>
        <p className={clsx(QUIET, "mt-0.5")}>
          <span className={tone}>{state}</span>{details.map((detail) => ` · ${detail}`)}
        </p>
        {isStandIn(source) ? <p className={clsx(QUIET, "mt-0.5")}>Even when off, {label} steps in if no other source works.</p> : null}
      </div>
      {isAdmin ? (
        <div className={clsx("flex items-center", byMode && "@[34rem]:col-span-2",
          actionOnTop ? "justify-self-end" : "col-start-1 row-start-2 -ml-2.5 justify-self-start @[34rem]:col-start-2 @[34rem]:row-start-1 @[34rem]:ml-0 @[34rem]:justify-self-end")}>
          {!connected || rejected ? (
            <Link href={keyHref} aria-label={connected ? `Fix ${label} key` : `Connect ${label}`}
              className="inline-flex min-h-11 items-center rounded-[var(--radius-md)] px-2.5 text-caption text-cyan-200 hover:bg-[var(--surface-1)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
              {connected ? "Fix key" : "Connect"}
            </Link>
          ) : null}
          {connected ? (
            // The server won't test a source that is off.
            <Button ref={testRef} variant="secondary" size="sm" className={clsx(ACTION, "min-w-14 @max-[34rem]:justify-start")} aria-label={`Test ${label}`} loading={testing} disabled={!enabled}
              title={enabled ? undefined : `Turn ${label} on to test it`}
              onClick={() => { if (source.paid) setNote({ kind: "ask" }); else void run(); }}>
              {source.paid && !rejected ? "Test · 1 paid search" : "Test"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {isAdmin && !byMode ? (
        <div className={clsx("col-start-2 row-start-1 items-center justify-self-end @[34rem]:col-start-3", connected ? "flex" : "hidden @[34rem]:flex")}>
          <Switch label={`Use ${label}`} on={enabled} onChange={(on) => { setNote(null); onSave({ sources: { [source.id]: on } }); }} />
        </div>
      ) : null}
      {isAdmin && byMode ? (
        <div className="col-span-full mt-2">
          <SegmentedControl label={`When bots search ${label}`} items={X_MODES} value={xMode} disabled={!connected}
            onChange={(mode) => {
              if (mode === xMode) return;
              setNote({ kind: "mode" });
              onSave({ x_mode: mode });
            }} />
        </div>
      ) : null}
      <div role="status" className="col-span-full text-caption [overflow-wrap:anywhere]">
        {note?.kind === "ask" ? (
          <div className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[var(--text-primary)]">
            <p>Test {label} with 1 paid search?</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <Button size="sm" className={ACTION} onClick={() => { setNote(null); testRef.current?.focus(); }}>Cancel</Button>
              <Button size="sm" variant="accent" className={ACTION} onClick={() => run()}>Run paid test</Button>
            </div>
          </div>
        ) : note ? (
          <p className={clsx("mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2", note.kind === "said" && note.failed ? "text-rose-200" : "text-[var(--text-secondary)]")}>
            {/* Follows the saved choice, so a refused change doesn't leave its promise behind. */}
            {note.kind === "mode" ? X_MODES.find((mode) => mode.key === xMode)?.said : note.text}
          </p>
        ) : byMode && !connected ? (
          <p className={clsx(QUIET, "mt-2")}>Connect {label} to use this setting. No paid searches can run.</p>
        ) : rejected ? (
          <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[var(--text-secondary)]">Key rejected on last search. If you’ve replaced it, test again.</p>
        ) : failed && source.last_error ? (
          <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[var(--text-secondary)]">{source.last_error}</p>
        ) : null}
      </div>
    </li>
  );
}

export default function SearchSettingsPage() {
  const isAdmin = useIsAdmin();
  const { query, settings, save, saving, saved, saveError, clearSaveError, test } = useSearchSettings();
  const { providers } = useProviders();
  const health = settings ? searchHealth(settings) : null;

  return (
    <div className="@container/search mx-auto w-full max-w-[78rem]">
      <div className="relative">
        <SectionHeader title="Search" description="These settings apply to every bot." className="mb-1!" />
        <span role="status" className={clsx(QUIET, "absolute right-0 top-1")}>{saving ? "Saving…" : saved ? "Saved" : ""}</span>
      </div>
      {health ? <p aria-live="polite" className={clsx("max-w-[75ch] text-body", health.warn ? "text-amber-200" : "text-[var(--text-secondary)]")}>{health.text}</p> : null}
      {isAdmin ? null : <p className={clsx(QUIET, "mt-1")}>{ADMIN_ONLY_NOTE}</p>}
      <LoadError what="Search settings" kept="settings" load={query} className="mt-3" />
      {saveError ? (
        <Notice tone="error" size="sm" className="mt-3" title="That change wasn’t saved." onDismiss={clearSaveError}>{failureText(saveError)}</Notice>
      ) : null}
      {query.isPending ? <Loader2 aria-label="Loading search settings" className="mt-4 h-5 w-5 animate-spin text-white/50" /> : null}
      {settings ? (
        <div className="mt-4 grid items-start gap-3.5 @[58rem]/search:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[58rem]/search:gap-5">
          <section className={BOX}>
            <h2 className={HEADING}>Default search</h2>
            {isAdmin ? (
              <RadioGroup boxed size="md" className="mt-2.5" label="Default search" value={settings.default_depth} options={DEPTHS}
                onChange={(depth) => { if (depth !== settings.default_depth) save({ default_depth: depth }); }} />
            ) : DEPTHS.filter((depth) => depth.value === settings.default_depth).map((depth) => (
              <p key={depth.value} className="mt-1 text-body text-white/85">{depth.label}<span className={clsx(QUIET, "mt-0.5 block")}>{depth.description}</span></p>
            ))}
            {settings.default_depth === "deep" ? <SortingModel settings={settings} isAdmin={isAdmin} onSave={save} /> : null}
          </section>
          <section className={clsx(BOX, "@container")}>
            <h2 className={HEADING}>Sources</h2>
            <p className={clsx(QUIET, "mb-3 mt-0.5")}>
              Connect and manage keys in <Link href="/settings/integrations" className={LINK}>Settings → Integrations</Link>.
            </p>
            <ul>
              {settings.providers.map((source) => (
                <SourceRow key={source.id} source={source} xMode={settings.x_mode} keyHref={keyPage(source.id, providers)}
                  isAdmin={isAdmin} onSave={save} onTest={() => test(source.id)} />
              ))}
            </ul>
          </section>
        </div>
      ) : null}
    </div>
  );
}
