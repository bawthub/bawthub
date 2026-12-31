"use client";

// TASK-4931: a card's labels, everywhere they show. One chip, and clicking it
// always filters by that label (labelHref); one picker for the task views, all
// reading ?label= from the URL; and the editor in the task popup.

import { useCallback, useId, useMemo, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus, Tag, X } from "lucide-react";
import { Select } from "@/lib/ui";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { MAX_LABEL_LENGTH, countLabels, labelHref, normalizeLabel, suggestLabels, type LabelCount } from "@/lib/taskLabels";
import { agentsApi } from "./api";

/** The label the open task view is filtered by ("" for none), and how to change it. */
export function useLabelFilter(): { label: string; setLabel: (label: string) => void } {
  const [params, setParams] = useSearchParams();
  const setLabel = useCallback((label: string) => {
    // The live URL: another writer (the search box) may have moved it since this render.
    const next = new URLSearchParams(window.location.search);
    if (label) next.set("label", label);
    else next.delete("label");
    setParams(next, { replace: true });
  }, [setParams]);
  return { label: normalizeLabel(params.get("label") ?? ""), setLabel };
}

/** The labels in use, read when `enabled` (a picker or a `label:` search opens). */
export function useKnownLabels(enabled: boolean): LabelCount[] {
  const { data } = useQuery({
    queryKey: ["task-labels"],
    queryFn: ({ signal }) => agentsApi.listLabels({ signal }),
    enabled,
    staleTime: 10_000,
  });
  return data?.labels ?? [];
}

const CHIP = "inline-flex min-w-0 items-center gap-1 border border-teal-200/20 bg-teal-300/[0.07] px-1.5 text-caption font-medium text-teal-100/85";
const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * One label. Its clicks, presses and keys stay off the card it sits on, so it
 * neither opens the card nor starts a drag; `data-task-label` lets the task
 * table, which listens below React, tell too. `full` wraps a long name instead
 * of cutting it, for where there is room: names that start alike must read apart.
 */
export function TaskLabelChip({ label, full = false, onNavigate }: { label: string; full?: boolean; onNavigate?: () => void }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      data-task-label={label}
      title={`Show tasks labeled “${label}”`}
      aria-label={`Label ${label}: show tasks with it`}
      onClick={(event) => {
        event.stopPropagation();
        navigate(labelHref(window.location, label));
        onNavigate?.();
      }}
      onMouseDown={stop}
      onTouchStart={stop}
      onPointerDown={stop}
      // Only its own keys: Escape and Tab still belong to the popup or search around it.
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
      className={`touch-hit ${CHIP} ${full ? "min-h-5 max-w-full rounded-xl pointer-coarse:min-h-8 pointer-coarse:px-2.5" : "h-5 max-w-44 rounded-full"} cursor-pointer transition-colors hover:border-teal-200/45 hover:bg-teal-300/15 hover:text-teal-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60`}
    >
      <Tag className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
      <span className={full ? "text-left [overflow-wrap:anywhere]" : "truncate"}>{label}</span>
    </button>
  );
}

/** A card's labels; nothing without any. `max` cuts long names and leaves the rest to the open card; `oneLine` is for fixed-height rows. */
export function TaskLabels({ labels, max, oneLine = false, className = "", onNavigate }: {
  labels: readonly string[] | undefined;
  max?: number;
  oneLine?: boolean;
  className?: string;
  onNavigate?: () => void;
}) {
  if (!labels?.length) return null;
  const shown = max === undefined || labels.length <= max ? labels : labels.slice(0, max);
  const rest = labels.slice(shown.length);
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${oneLine ? "" : "flex-wrap"} ${className}`}>
      {shown.map((label) => <TaskLabelChip key={label} label={label} full={max === undefined} onNavigate={onNavigate} />)}
      {rest.length > 0 && <span className="text-caption text-white/50" title={rest.join(", ")}>+{rest.length}</span>}
    </span>
  );
}

/** The label filter beside a view's other filters; hidden until a task has a label. */
export function LabelFilterSelect({ rows }: { rows: readonly { labels?: readonly string[] }[] }) {
  const { label, setLabel } = useLabelFilter();
  const counts = useMemo(() => countLabels(rows), [rows]);
  if (counts.length === 0 && !label) return null;
  const options = [
    { value: "", label: "Any label" },
    ...(label && !counts.some((c) => c.label === label) ? [{ value: label, label, wrap: true }] : []),
    ...counts.map((c) => ({ value: c.label, label: c.label, wrap: true })),
  ];
  return (
    <div className="w-32 shrink-0">
      <Select
        size="sm"
        ariaLabel="Label"
        value={label}
        onChange={setLabel}
        options={options}
        searchPlaceholder={options.length > 8 ? "Find a label" : undefined}
        menuMinWidth={200}
        triggerClassName="h-8 px-2.5 text-caption"
      />
    </div>
  );
}

/** The open card's labels, with add and remove. Every edit names only the labels it changes. */
export function TaskLabelEditor({ labels, onEdit }: {
  labels: readonly string[];
  onEdit: (edit: { labelsAdd?: string[]; labelsRemove?: string[] }) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const known = useKnownLabels(draft !== null);
  const inputId = useId();
  const typed = normalizeLabel(draft ?? "");
  const suggestions = draft === null ? [] : suggestLabels(known, typed, labels);
  const add = (label: string) => {
    if (label && !labels.includes(label)) onEdit({ labelsAdd: [label] });
    setDraft("");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (typed) add(typed);
    else setDraft(null);
  };
  useOverlayEscape(draft !== null, () => setDraft(null));
  return (
    <div className="space-y-2">
      {/* One stacking context for the row, so no control's touch margin (`touch-hit`) covers a neighbour. */}
      <div className="isolate flex flex-wrap items-center gap-2 pointer-coarse:gap-y-3">
        {labels.map((label) => (
          <span key={label} className="isolation-auto! inline-flex min-w-0 max-w-full items-center">
            <TaskLabelChip label={label} full />
            <button
              type="button"
              aria-label={`Remove label ${label}`}
              title="Remove"
              onClick={() => onEdit({ labelsRemove: [label] })}
              className="touch-hit inline-flex h-5 w-6 pointer-coarse:h-8 pointer-coarse:w-8 shrink-0 items-center justify-center rounded-md text-white/45 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
        {draft === null && (
          <button
            type="button"
            onClick={() => setDraft("")}
            className="touch-hit inline-flex h-6 pointer-coarse:h-8 items-center gap-1 rounded-full border border-dashed border-white/20 px-2 text-caption text-white/60 hover:border-white/40 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60"
          >
            <Plus className="h-3 w-3" aria-hidden />
            Label
          </button>
        )}
      </div>
      {draft !== null && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.02] p-2">
          <div className="flex items-center gap-2">
            <label htmlFor={inputId} className="sr-only">Add a label</label>
            <input
              id={inputId}
              value={draft}
              maxLength={MAX_LABEL_LENGTH}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Type any label"
              autoComplete="off"
              autoFocus
              className="min-h-11 w-full min-w-0 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-reading text-white/90 placeholder:text-white/35 focus:border-white/25 focus:outline-none sm:text-body"
            />
            <button
              type="button"
              disabled={!typed}
              onClick={() => add(typed)}
              className="min-h-11 shrink-0 rounded-lg bg-white/[0.08] px-4 text-body font-medium text-white/90 hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60 disabled:opacity-40"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setDraft(null)}
              aria-label="Done adding labels"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          {suggestions.length > 0 && (
            <div role="group" aria-label="Labels in use" className="flex flex-wrap gap-2">
              {suggestions.map(({ label }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => add(label)}
                  className="inline-flex min-h-9 max-w-full items-center gap-1 rounded-2xl border border-white/10 bg-white/[0.04] px-3 text-caption text-white/75 hover:bg-white/[0.09] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200/60"
                >
                  <Plus className="h-3 w-3 shrink-0" aria-hidden />
                  <span className="text-left [overflow-wrap:anywhere]">{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
