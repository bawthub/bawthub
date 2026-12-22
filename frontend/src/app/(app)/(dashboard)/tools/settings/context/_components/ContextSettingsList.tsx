"use client";

import { useState } from "react";
import { ChevronRight, Loader2, RotateCcw } from "lucide-react";
import SourceBadge from "./SourceBadge";
import InfoTip from "@/app/_components/InfoTip";
import AdvancedParametersDialog from "./AdvancedParametersDialog";
import ContextSettingEditor from "./ContextSettingEditor";
import { ProvenanceMark } from "./ProvenanceMark";
import { useContextSettingMutations, type ContextScope } from "./useContextSettingMutations";
import {
  CONTEXT_GROUPS,
  contextSettingLabel,
  isOverride,
  formatContextValue,
  isSetGlobally,
  rowValue,
  savedValue,
  type ContextGroup,
  type ContextKeyMeta,
  type ResolvedSetting,
} from "../_lib/contextModel";

export type { ResolvedSetting };

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

// Sizes follow the list's own width (split pane or phone), not the window.
const SIZES = [
  "[--gap:14px] [--pad:12px] [--head:48px] [--row:62px] [--field:126px] [--control:44px] [--unit:0px]",
  "@[526px]:[--pad:14px] @[526px]:[--head:50px] @[526px]:[--row:56px] @[526px]:[--field:206px] @[526px]:[--unit:70px]",
  "@[900px]:[--gap:12px] @[900px]:[--row:53px] @[900px]:[--field:184px] @[900px]:[--control:36px]",
  "@[1120px]:[--gap:16px] @[1120px]:[--pad:18px] @[1120px]:[--field:204px]",
].join(" ");

/** The window minus the reply reserve, using the global values on the page. */
function BudgetPreview({ contextWindow, reserve }: { contextWindow: number; reserve: number }) {
  const room = Math.max(0, contextWindow - reserve);
  return (
    // Its height fills out the right column so both columns end level.
    <div className="flex min-h-[calc(var(--head)+var(--row)+var(--gap)+2px)] flex-col justify-center gap-2 border-y border-white/10 bg-slate-950/30 px-[var(--pad)] py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-caption text-white/75">
        <span><strong className="text-title font-semibold tabular-nums text-white">{room.toLocaleString()}</strong> prompt tokens</span>
        <span><b className="font-semibold tabular-nums">{reserve.toLocaleString()}</b> for replies</span>
      </div>
      <div aria-hidden className="h-[7px] overflow-hidden rounded-full bg-violet-400">
        <div className="h-full bg-cyan-400" style={{ width: `${contextWindow > 0 ? (room / contextWindow) * 100 : 0}%` }} />
      </div>
      <p className="text-caption text-white/65">
        {room > 0 ? "Applies when the model has no context window of its own." : "Reduce the reply reserve to leave room for the prompt."}
      </p>
    </div>
  );
}

/**
 * The curated, grouped, explained context editor (TASK-620). One component for
 * both scopes: global defaults and per-bot overrides. Every row shows the live
 * effective value, where it comes from, the registry help text, an inline
 * editor, and — when overridden on a bot — a reset-to-default control.
 * Global-only keys render read-only in a bot scope.
 */
export default function ContextSettingsList({
  scope,
  schema,
  resolved,
  onSaved,
  hideKeys,
}: {
  scope: ContextScope;
  schema: Record<string, SchemaEntry>;
  resolved: Map<string, ResolvedSetting>;
  onSaved: () => unknown;
  /** Keys edited elsewhere on the host page; their rows (and emptied groups) are omitted. */
  hideKeys?: readonly string[];
}) {
  const isBot = scope.type === "bot";
  // Section numbers only make sense when every section is there.
  const numbered = !hideKeys?.length;
  const groups = CONTEXT_GROUPS
    .map((group, index) => ({ ...group, number: index + 1, keys: group.keys.filter((meta) => !hideKeys?.includes(meta.key)) }))
    .filter((group) => group.keys.length > 0);
  const columns = (["left", "right"] as const)
    .map((column) => groups.filter((group) => group.column === column))
    .filter((column) => column.length > 0);
  const { busyKey, error, save, reset } = useContextSettingMutations(scope, onSaved);
  const [advancedKey, setAdvancedKey] = useState<string | null>(null);
  const advanced = groups.flatMap((group) => group.keys.map((meta) => ({ group, meta }))).find(({ meta }) => meta.key === advancedKey);

  const renderRow = (meta: ContextKeyMeta) => {
    const entry = schema[meta.key];
    const res = resolved.get(meta.key);
    const value = rowValue(meta, res, entry?.default);
    const defaultValue = rowValue(meta, { value: entry?.default, source: "code_default" }, undefined);
    const label = contextSettingLabel(meta, entry?.label);
    const readOnly = isBot && !meta.botOverridable;
    const inert = res?.consumed === false;
    const explicit = isSetGlobally(meta, res);
    const defaultText = `Default: ${formatContextValue(defaultValue)}`;
    const hint = isBot
      ? `${defaultText}${readOnly ? " · global-only (edit on the Global page)" : ""}`
      : `${explicit ? "Set globally" : "Built-in default"} · ${defaultText}`;
    // Phone: a dropdown takes its own line so its value stays readable; very narrow, number fields do too.
    const wrap = meta.widget === "bool" ? "" : meta.widget === "enum"
      ? "@max-[526px]:flex-wrap @max-[526px]:pb-3"
      : "@max-[341px]:flex-wrap @max-[341px]:pb-3";
    const controlWidth = meta.widget === "bool" ? "@[526px]:w-[var(--field)]" : meta.widget === "enum"
      ? "w-[var(--field)] @max-[526px]:w-full"
      : "w-[var(--field)] @max-[341px]:w-full";
    return (
      <li key={meta.key} data-context-key={meta.key}
        className={`mx-[var(--pad)] flex min-h-[var(--row)] items-center gap-x-2.5 border-t border-white/[0.07] first:border-t-0 ${wrap} ${inert ? "opacity-45" : ""}`}>
        {isBot ? null : (
          <span className="flex w-3 shrink-0 justify-center">
            {busyKey === meta.key
              ? <Loader2 aria-label={`Saving ${label}`} className="h-3 w-3 animate-spin text-white/70" />
              : <ProvenanceMark explicit={explicit} />}
          </span>
        )}
        <div className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1">
            <span className="min-w-0 text-body leading-snug text-white/90 [overflow-wrap:anywhere]">{label}</span>
            {isBot ? <SourceBadge source={res?.source} /> : null}
            {inert ? (
              <span className="rounded border border-white/15 bg-white/5 px-1 py-px text-caption uppercase tracking-wide text-white/40">
                inert
              </span>
            ) : null}
          </div>
          <InfoTip label={`About ${label}`} text={meta.help ?? entry?.help} extra={hint} roomy />
        </div>
        <div className={`flex shrink-0 items-center justify-end ${controlWidth}`}>
          {readOnly ? (
            <span
              className="block min-h-[var(--control)] w-full min-w-12 truncate rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-right text-body leading-[calc(var(--control)-2px)] tabular-nums text-white/70"
              title={formatContextValue(res?.value)}
            >
              {formatContextValue(value)}
            </span>
          ) : (
            <ContextSettingEditor
              key={`${isBot ? scope.slug : "global"}:${meta.key}`}
              meta={meta}
              value={value}
              disabled={busyKey !== null || value === undefined}
              label={label}
              onCommit={(next) => save(meta.key, savedValue(meta, res, next))}
            />
          )}
        </div>
        {/* A bot row can gain a reset, so its slot is always kept and the controls stay aligned. */}
        {isBot ? (
          <span className="flex w-4 shrink-0 justify-center">
            {busyKey === meta.key ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-white/50" />
            ) : isOverride(res?.source) ? (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => reset(meta.key)}
                aria-label={`Reset ${label} to default`}
                className="touch-hit flex items-center text-white/60 transition hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300"
                title="Reset to default (delete override)"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            ) : null}
          </span>
        ) : null}
      </li>
    );
  };

  const renderGroup = (group: ContextGroup & { number: number }) => {
    const advancedMeta = isBot ? undefined : group.keys.find((meta) => meta.field);
    const contextWindow = Number(resolved.get("model_context_window_default")?.value);
    const reserve = Number(resolved.get("request_output_reserve")?.value);
    const showBudget = !isBot && group.id === "budget" && Number.isFinite(contextWindow) && Number.isFinite(reserve);
    // The preview sits right under the two values it is worked out from.
    const split = showBudget ? group.keys.findIndex((meta) => meta.key === "model_context_window_default") + 1 : group.keys.length;
    return (
      <section key={group.id} className="min-w-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-1)]">
        <div className="flex min-h-[var(--head)] items-center gap-2.5 border-b border-white/10 bg-white/[0.03] px-[var(--pad)]">
          {numbered ? <b className="text-body font-semibold tabular-nums text-cyan-200">{group.number}</b> : null}
          <h3 className="text-body font-semibold text-white">{group.title}</h3>
          <InfoTip label={`About ${group.title}`} text={group.blurb} roomy className="-ml-2" />
        </div>
        <ul>{group.keys.slice(0, split).map(renderRow)}</ul>
        {showBudget ? <BudgetPreview contextWindow={contextWindow} reserve={reserve} /> : null}
        {split < group.keys.length ? <ul>{group.keys.slice(split).map(renderRow)}</ul> : null}
        {advancedMeta ? (
          <div className="mx-[var(--pad)] border-t border-white/[0.07]">
            <button type="button" onClick={() => setAdvancedKey(advancedMeta.key)}
              className="flex min-h-[var(--row)] w-full items-center justify-between text-body text-cyan-200 transition hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300">
              Advanced job parameters <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </section>
    );
  };

  return (
    <div className="@container">
      {error && !advanced ? (
        <div role="alert" className="mb-3 rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
          {error}
        </div>
      ) : null}
      <div className={`grid items-start gap-[var(--gap)] ${SIZES} ${columns.length > 1 ? "@[900px]:grid-cols-2" : ""}`}>
        {columns.map((column) => (
          <div key={column[0].column} className="flex min-w-0 flex-col gap-[var(--gap)]">
            {column.map(renderGroup)}
          </div>
        ))}
      </div>
      {advanced ? (
        <AdvancedParametersDialog
          title={`${advanced.group.title} parameters`}
          meta={advanced.meta}
          setting={resolved.get(advanced.meta.key)}
          registryDefault={schema[advanced.meta.key]?.default}
          busy={busyKey !== null}
          error={error}
          onSave={(value) => save(advanced.meta.key, value)}
          onClose={() => setAdvancedKey(null)}
        />
      ) : null}
    </div>
  );
}
