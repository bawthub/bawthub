"use client";

import { Loader2, RotateCcw } from "lucide-react";
import SourceBadge from "./SourceBadge";
import InfoTip from "@/app/_components/InfoTip";
import ContextSettingEditor from "./ContextSettingEditor";
import { useContextSettingMutations, type ContextScope } from "./useContextSettingMutations";
import {
  CONTEXT_GROUPS,
  isOverride,
  formatContextValue,
  type ResolvedSetting,
} from "../_lib/contextModel";

export type { ResolvedSetting };

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

/**
 * The curated, grouped, explained context editor (TASK-620). One component for
 * both scopes: global defaults and per-bot overrides. Every row shows the live
 * effective value, its provenance badge (default vs override), the registry
 * help text, an inline editor, and — when overridden on a bot — a reset-to-
 * default control. Global-only keys render read-only in a bot scope.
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
  const groups = hideKeys?.length
    ? CONTEXT_GROUPS
      .map((group) => ({ ...group, title: group.title.replace(/^\d+\s·\s/, ""), keys: group.keys.filter((meta) => !hideKeys.includes(meta.key)) }))
      .filter((group) => group.keys.length > 0)
    : CONTEXT_GROUPS;
  const { busyKey, error, save, reset } = useContextSettingMutations(scope, onSaved);

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
          {error}
        </div>
      ) : null}

      {groups.map((group) => (
        <section key={group.id}>
          <div className="mb-1 flex items-center gap-1.5 px-1">
            <h3 className="text-caption font-semibold uppercase tracking-wide text-white/45">
              {group.title}
            </h3>
            <InfoTip text={group.blurb} />
          </div>

          <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 bg-white/[0.02]">
            {group.keys.map((meta) => {
              const entry = schema[meta.key];
              const res = resolved.get(meta.key);
              const readOnly = scope.type === "bot" && !meta.botOverridable;
              const overridden = scope.type === "bot" && isOverride(res?.source);
              const inert = res?.consumed === false;
              const defaultHint =
                scope.type === "bot"
                  ? `Default: ${formatContextValue(entry?.default)}${
                      readOnly ? " · global-only (edit on the Global page)" : ""
                    }`
                  : undefined;
              return (
                // Mobile (<sm): label row stacked ABOVE the control row so the
                // fixed-width control never crushes the label to "R…". sm+ keeps
                // the original single-line label | control layout.
                <li
                  key={meta.key}
                  // JSON values stay stacked at every width so the editor gets the full row.
                  className={`flex flex-col gap-1.5 px-3 py-2 ${
                    meta.widget === "json" ? "" : "sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  } ${
                    inert ? "opacity-45" : ""
                  }`}
                >
                  {/* Label + info + provenance */}
                  {/* Phones wrap a long label (badges flow under it); sm+ truncates. */}
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:flex-nowrap">
                    <span className="min-w-0 text-label text-white/85 sm:truncate">
                      {entry?.label || meta.fallbackLabel}
                    </span>
                    <InfoTip text={entry?.help} extra={defaultHint} />
                    <SourceBadge source={res?.source} />
                    {inert ? (
                      <span className="rounded border border-white/15 bg-white/5 px-1 py-px text-caption uppercase tracking-wide text-white/40">
                        inert
                      </span>
                    ) : null}
                  </div>

                  {/* Editor + reset. The control (pill w-36 / dropdown / toggle)
                      is a fixed-width block so every row shares one right edge;
                      the unit lives inside the pill, so nothing pads the cluster
                      away from the card edge except the small reset slot. */}
                  <div className={`flex shrink-0 items-center justify-end gap-1.5 ${meta.widget === "json" ? "w-full" : ""}`}>
                    {readOnly ? (
                      <span
                        className="block h-8 w-36 truncate rounded-lg border border-white/10 bg-white/[0.03] px-2 text-right font-mono text-caption leading-8 text-white/70"
                        title={formatContextValue(res?.value)}
                      >
                        {formatContextValue(res?.value)}
                      </span>
                    ) : (
                      <ContextSettingEditor
                        key={`${scope.type === "bot" ? scope.slug : "global"}:${meta.key}`}
                        meta={meta}
                        value={res?.value}
                        disabled={busyKey !== null || res?.value === undefined}
                        label={entry?.label || meta.fallbackLabel}
                        onCommit={(v) => save(meta.key, v)}
                      />
                    )}
                    {/* Reset / busy slot. Only reserved on bot pages, where a
                        reset can toggle per-row — there the fixed w-4 keeps every
                        control's right edge aligned. On the global page no reset
                        ever shows, so we omit it entirely and let controls hug
                        the card edge (no dead trailing column). */}
                    {scope.type === "bot" || busyKey === meta.key ? (
                      <span className="flex w-4 shrink-0 justify-center">
                        {busyKey === meta.key ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-white/50" />
                        ) : overridden ? (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => reset(meta.key)}
                            aria-label={`Reset ${entry?.label || meta.fallbackLabel} to default`}
                            className="touch-hit flex items-center text-white/60 transition hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300"
                            title="Reset to default (delete override)"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
