"use client";

import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import AdvancedParametersDialog from "./AdvancedParametersDialog";
import ContextSettingEditor from "./ContextSettingEditor";
import ContextSettingRow, { ManagedValue, type ContextControlKind } from "./ContextSettingRow";
import { CONTEXT_SIZES, ContextSection } from "./ContextSection";
import { sourceLabel } from "./ProvenanceMark";
import { useContextSettingMutations, type ContextScope } from "./useContextSettingMutations";
import {
  BOT_CONTEXT_GROUPS,
  CONTEXT_GROUPS,
  contextSettingLabel,
  isOverride,
  formatContextValue,
  isSetGlobally,
  rowValue,
  savedValue,
  sourceKind,
  type ContextGroup,
  type ContextKeyMeta,
  type ResolvedSetting,
} from "../_lib/contextModel";
import { Notice } from "@/lib/ui/Notice";
import { ADMIN_ONLY_SHORT } from "@/lib/useIsAdmin";

export type { ResolvedSetting };

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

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
 * editor, and — when overridden on a bot — a reset to the inherited value.
 * Global-only keys render read-only in a bot scope.
 */
export default function ContextSettingsList({
  scope,
  schema,
  resolved,
  readOnly: viewOnly = false,
  onSaved,
  hideKeys,
  botName,
  included,
  budget,
}: {
  scope: ContextScope;
  schema: Record<string, SchemaEntry>;
  resolved: Map<string, ResolvedSetting>;
  /** For someone who isn't an admin: the same values, with nothing to change. */
  readOnly?: boolean;
  /** The saved setting itself shows at once; pass this to re-read what a bot resolves from it. */
  onSaved?: () => unknown;
  /** Keys edited elsewhere on the host page; their rows (and emptied groups) are omitted. */
  hideKeys?: readonly string[];
  /** Names the bot in its marks. */
  botName?: string;
  /** Replaces the "What gets included" rows where the page saves them itself. */
  included?: ReactNode;
  /** The bot's calculated budget, shown above the budget settings. */
  budget?: ReactNode;
}) {
  const isBot = scope.type === "bot";
  const allGroups = isBot ? BOT_CONTEXT_GROUPS : CONTEXT_GROUPS;
  const groups = allGroups
    .map((group, index) => ({ ...group, number: index + 1, keys: group.keys.filter((meta) => !hideKeys?.includes(meta.key)) }))
    .filter((group) => group.keys.length > 0);
  // Section numbers only make sense when every section is there.
  const numbered = groups.length === allGroups.length;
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
    const managedGlobally = isBot && !meta.botOverridable;
    const readOnly = viewOnly || managedGlobally;
    // Bots don't read global-only settings from their own scope, so "not used" would be wrong there.
    const inert = !managedGlobally && res?.consumed === false;
    const kind = meta.field ? (isSetGlobally(meta, res) ? "global" : "default") : sourceKind(res?.source);
    const control: ContextControlKind = readOnly ? "static"
      : meta.widget === "bool" ? "switch" : meta.widget === "enum" ? "select" : isBot ? "inline" : "number";
    return (
      <ContextSettingRow
        key={meta.key}
        settingKey={meta.key}
        kind={control}
        source={res?.withheld ? undefined : kind}
        botName={botName}
        label={label}
        help={meta.help ?? entry?.help}
        hint={res?.withheld ? undefined : `${sourceLabel(kind, botName)} · Default: ${formatContextValue(defaultValue)}${managedGlobally ? " · Managed in Settings → Context, not on this bot" : ""}`}
        busy={busyKey === meta.key}
        inert={inert}
        resettable={isBot && !viewOnly}
        onReset={!readOnly && isOverride(res?.source) ? () => void reset(meta.key) : undefined}
        resetDisabled={busyKey !== null}
      >
        {res?.withheld ? <ManagedValue value={ADMIN_ONLY_SHORT} locked={false} /> : readOnly ? <ManagedValue value={formatContextValue(value)} unit={meta.unit} locked={managedGlobally} /> : (
          <ContextSettingEditor
            key={`${isBot ? scope.slug : "global"}:${meta.key}`}
            meta={meta}
            value={value}
            disabled={busyKey !== null || value === undefined}
            label={label}
            inline={isBot}
            onCommit={(next) => save(meta.key, savedValue(meta, res, next))}
          />
        )}
      </ContextSettingRow>
    );
  };

  const renderGroup = (group: ContextGroup & { number: number }) => {
    const advancedMeta = isBot || viewOnly ? undefined : group.keys.find((meta) => meta.field);
    const contextWindow = Number(resolved.get("model_context_window_default")?.value);
    const reserve = Number(resolved.get("request_output_reserve")?.value);
    const showBudget = !isBot && group.id === "budget" && Number.isFinite(contextWindow) && Number.isFinite(reserve);
    // The preview sits right under the two values it is worked out from.
    const split = showBudget ? group.keys.findIndex((meta) => meta.key === "model_context_window_default") + 1 : group.keys.length;
    const slot = isBot && group.id === "budget" ? budget : null;
    return (
      <ContextSection key={group.id} number={numbered ? group.number : undefined} title={group.title} blurb={group.blurb}
        // The calculated budget takes up the slack, so both columns end level.
        className={slot ? "flex flex-1 flex-col" : ""}>
        {slot}
        <ul className={slot ? "border-t border-white/10" : ""}>
          {group.id === "scope" && included ? included : group.keys.slice(0, split).map(renderRow)}
        </ul>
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
      </ContextSection>
    );
  };

  return (
    <div className="@container">
      {error && !advanced ? (
        <Notice tone="error" size="sm" className="mb-3">
          {error}
        </Notice>
      ) : null}
      <div className={`grid gap-[var(--gap)] ${CONTEXT_SIZES} ${columns.length > 1 ? "@[900px]:grid-cols-2" : ""}`}>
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
