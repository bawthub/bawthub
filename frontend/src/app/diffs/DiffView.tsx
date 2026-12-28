"use client";

import React from "react";
import { diffLines, diffWords, type Change } from "diff";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import type { DiffOwnership } from "@/app/diffs/attribution";

const MONO =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";

/** Render word-level highlights within a single line. */
function WordDiff({ oldLine, newLine, kind }: { oldLine: string; newLine: string; kind: "add" | "remove" }) {
  const changes = diffWords(oldLine, newLine);
  return (
    <>
      {changes.map((ch, i) => {
        if (kind === "add" && ch.removed) return null;
        if (kind === "remove" && ch.added) return null;
        const highlight =
          (kind === "add" && ch.added) || (kind === "remove" && ch.removed);
        return (
          <span
            key={i}
            className={highlight
              ? kind === "add"
                ? "bg-emerald-400/30 rounded-sm"
                : "bg-rose-400/30 rounded-sm"
              : ""
            }
          >
            {ch.value}
          </span>
        );
      })}
    </>
  );
}

/** A single diff line with +/- marker and colored background. */
function DiffLine({
  kind,
  text,
  oldText,
  newText,
  fullscreen,
  lineWrap,
}: {
  kind: "add" | "remove" | "context";
  text: string;
  oldText?: string;
  newText?: string;
  fullscreen?: boolean;
  lineWrap: boolean;
}) {
  const bg =
    kind === "add"
      ? "bg-emerald-950/50"
      : kind === "remove"
        ? "bg-rose-950/50"
        : "";
  const markerColor =
    kind === "add"
      ? "text-emerald-400/80"
      : kind === "remove"
        ? "text-rose-400/80"
        : "text-white/20";
  const textColor =
    kind === "add"
      ? "text-emerald-100/90"
      : kind === "remove"
        ? "text-rose-100/90"
        : "text-white/55";
  const marker = kind === "add" ? "+" : kind === "remove" ? "−" : " ";
  const fontSize = "text-diff-code";
  const leading = fullscreen ? "leading-[1.6]" : "leading-[1.5]";

  const hasWordDiff = kind !== "context" && oldText != null && newText != null;

  return (
    <div className={`flex min-h-[20px] ${bg}`}>
      <span
        className={`shrink-0 select-none w-5 text-center ${markerColor} ${fontSize} ${leading} ${MONO}`}
      >
        {marker}
      </span>
      <span className={`flex-1 min-w-0 px-2 ${textColor} ${fontSize} ${leading} ${MONO} ${lineWrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}>
        {hasWordDiff ? (
          <WordDiff oldLine={oldText} newLine={newText} kind={kind} />
        ) : (
          text
        )}
      </span>
    </div>
  );
}

const CONTEXT_LINES = 3;

function contextSlices(
  lines: string[],
  changeIndex: number,
  changeCount: number,
): { before: string[]; hidden: string[]; after: string[] } {
  if (lines.length <= CONTEXT_LINES * 2) {
    return { before: lines, hidden: [], after: [] };
  }
  if (changeIndex === 0) {
    return {
      before: [],
      hidden: lines.slice(0, -CONTEXT_LINES),
      after: lines.slice(-CONTEXT_LINES),
    };
  }
  if (changeIndex === changeCount - 1) {
    return {
      before: lines.slice(0, CONTEXT_LINES),
      hidden: lines.slice(CONTEXT_LINES),
      after: [],
    };
  }
  return {
    before: lines.slice(0, CONTEXT_LINES),
    hidden: lines.slice(CONTEXT_LINES, -CONTEXT_LINES),
    after: lines.slice(-CONTEXT_LINES),
  };
}

function ContextExpander({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button
      type="button"
      onClick={onExpand}
      className={`flex min-h-11 w-full items-center justify-center border-y border-sky-400/10 bg-sky-950/25 px-3 text-caption text-sky-200/70 transition-colors hover:bg-sky-950/45 hover:text-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${MONO}`}
    >
      Show {count} unchanged {count === 1 ? "line" : "lines"}
    </button>
  );
}

/** Per-hunk ownership strip: which bot/task wrote this hunk, if known. */
function HunkAttributionHeader({ hunk, ownership }: { hunk: number; ownership: DiffOwnership }) {
  const botIcon = useBotIcon();
  const owners = ownership.candidates.filter((candidate) => candidate.dirtyHunks.includes(hunk));
  const state = owners.length === 0 ? "Unattributed"
    : owners.length > 1 || ownership.state === "shared" ? "Shared"
      : owners[0].botId ?? "Attributed";
  const details = owners.length > 0
    ? owners.map((owner) => owner.taskLabels.join(", ") || owner.confidence).join(" · ")
    : "No durable turn matched this hunk";
  return (
    <div className={`flex min-h-7 items-center gap-2 border-y px-2 text-caption ${owners.length === 0 ? "border-violet-400/15 bg-violet-400/[0.05]" : owners.length > 1 || ownership.state === "shared" ? "border-amber-400/15 bg-amber-400/[0.05]" : "border-cyan-400/15 bg-cyan-400/[0.05]"}`}>
      <span className="font-semibold uppercase tracking-[0.12em] text-white/65">Hunk {hunk}</span>
      <span className="text-white/55">{owners.length === 1 && state === owners[0].botId && botIcon(state)} {state}</span>
      <span className="min-w-0 flex-1 truncate text-white/35">{details}</span>
    </div>
  );
}

/** Group diff changes into paired add/remove blocks for word-level highlighting. */
function renderChanges(
  changes: Change[],
  fullscreen: boolean | undefined,
  collapseContext: boolean,
  lineWrap: boolean,
  expandedContext: ReadonlySet<number>,
  onExpandContext: (index: number) => void,
  ownership?: DiffOwnership,
) {
  const elements: React.ReactNode[] = [];
  let i = 0;
  let hunk = 0;

  while (i < changes.length) {
    const ch = changes[i];

    if (!ch.added && !ch.removed) {
      const contextIndex = i;
      const lines = ch.value.replace(/\n$/, "").split("\n");
      const slices = collapseContext && !expandedContext.has(contextIndex)
        ? contextSlices(lines, contextIndex, changes.length)
        : { before: lines, hidden: [], after: [] };
      for (const line of slices.before) {
        elements.push(
          <DiffLine key={elements.length} kind="context" text={line} fullscreen={fullscreen} lineWrap={lineWrap} />
        );
      }
      if (slices.hidden.length > 0) {
        elements.push(
          <ContextExpander
            key={`context-${contextIndex}`}
            count={slices.hidden.length}
            onExpand={() => onExpandContext(contextIndex)}
          />,
        );
      }
      for (const line of slices.after) {
        elements.push(
          <DiffLine key={elements.length} kind="context" text={line} fullscreen={fullscreen} lineWrap={lineWrap} />
        );
      }
      i++;
      continue;
    }

    hunk += 1;
    if (ownership) elements.push(<HunkAttributionHeader key={`hunk-${hunk}`} hunk={hunk} ownership={ownership} />);

    // Collect consecutive remove + add pairs for word-level diff
    const removed: string[] = [];
    const added: string[] = [];

    while (i < changes.length && changes[i].removed) {
      removed.push(...changes[i].value.replace(/\n$/, "").split("\n"));
      i++;
    }
    while (i < changes.length && changes[i].added) {
      added.push(...changes[i].value.replace(/\n$/, "").split("\n"));
      i++;
    }

    // Pair removed/added lines for word-level highlighting
    const pairCount = Math.min(removed.length, added.length);

    for (let j = 0; j < removed.length; j++) {
      elements.push(
        <DiffLine
          key={elements.length}
          kind="remove"
          text={removed[j]}
          oldText={j < pairCount ? removed[j] : undefined}
          newText={j < pairCount ? added[j] : undefined}
          fullscreen={fullscreen}
          lineWrap={lineWrap}
        />
      );
    }
    for (let j = 0; j < added.length; j++) {
      elements.push(
        <DiffLine
          key={elements.length}
          kind="add"
          text={added[j]}
          oldText={j < pairCount ? removed[j] : undefined}
          newText={j < pairCount ? added[j] : undefined}
          fullscreen={fullscreen}
          lineWrap={lineWrap}
        />
      );
    }
  }

  return elements;
}

type SideBySideRow = {
  old?: string;
  new?: string;
  oldIdx?: number;
  newIdx?: number;
  contextKey?: number;
  hiddenCount?: number;
  hunkHeader?: number;
};

function SideBySideDiff({
  changes,
  fullscreen = false,
  collapseContext = false,
  lineWrap = true,
  expandedContext = new Set<number>(),
  onExpandContext = () => {},
  ownership,
}: {
  /** The parent's line diff, so each file is diffed once. */
  changes: Change[];
  fullscreen?: boolean;
  collapseContext?: boolean;
  lineWrap?: boolean;
  expandedContext?: ReadonlySet<number>;
  onExpandContext?: (index: number) => void;
  ownership?: DiffOwnership;
}) {
  const rows = React.useMemo(() => {
    const out: SideBySideRow[] = [];
    let oldIdx = 1;
    let newIdx = 1;
    let i = 0;
    let hunk = 0;
    while (i < changes.length) {
      const ch = changes[i];
      if (!ch.added && !ch.removed) {
        const contextIndex = i;
        const lines = ch.value.replace(/\n$/, "").split("\n");
        const slices = collapseContext && !expandedContext.has(contextIndex)
          ? contextSlices(lines, contextIndex, changes.length)
          : { before: lines, hidden: [], after: [] };
        for (const line of slices.before) {
          out.push({ old: line, new: line, oldIdx: oldIdx++, newIdx: newIdx++ });
        }
        if (slices.hidden.length > 0) {
          out.push({
            contextKey: contextIndex,
            hiddenCount: slices.hidden.length,
          });
          oldIdx += slices.hidden.length;
          newIdx += slices.hidden.length;
        }
        for (const line of slices.after) {
          out.push({ old: line, new: line, oldIdx: oldIdx++, newIdx: newIdx++ });
        }
        i++;
        continue;
      }
      hunk += 1;
      out.push({ hunkHeader: hunk });
      const removed: string[] = [];
      const added: string[] = [];
      while (i < changes.length && changes[i].removed) {
        removed.push(...changes[i].value.replace(/\n$/, "").split("\n"));
        i++;
      }
      while (i < changes.length && changes[i].added) {
        added.push(...changes[i].value.replace(/\n$/, "").split("\n"));
        i++;
      }
      const max = Math.max(removed.length, added.length);
      for (let j = 0; j < max; j++) {
        const hasOld = j < removed.length;
        const hasNew = j < added.length;
        out.push({
          old: hasOld ? removed[j] : undefined,
          new: hasNew ? added[j] : undefined,
          oldIdx: hasOld ? oldIdx++ : undefined,
          newIdx: hasNew ? newIdx++ : undefined,
        });
      }
    }
    return out;
  }, [changes, collapseContext, expandedContext]);

  const fontSize = "text-diff-code";
  const leading = fullscreen ? "leading-[1.6]" : "leading-[1.5]";

  return (
    <div className={`${fontSize} ${leading} ${MONO}`}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-3 border-b border-white/[0.06] pb-1 mb-1 text-white/40 select-none">
        <span className="w-10 text-right">#</span>
        <span>Before</span>
        <span className="w-10 text-right">#</span>
        <span>After</span>
      </div>
      {rows.map((row, i) => {
        if (row.hunkHeader != null) {
          return ownership && <HunkAttributionHeader key={`side-hunk-${row.hunkHeader}`} hunk={row.hunkHeader} ownership={ownership} />;
        }
        if (row.hiddenCount != null && row.contextKey != null) {
          return (
            <ContextExpander
              key={`side-context-${row.contextKey}`}
              count={row.hiddenCount}
              onExpand={() => onExpandContext(row.contextKey!)}
            />
          );
        }
        const removed = row.old !== undefined && row.new === undefined;
        const added = row.new !== undefined && row.old === undefined;
        const both = row.old !== undefined && row.new !== undefined;
        const changed = both && row.old !== row.new;
        return (
          <div key={i} className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-3">
            <span className="w-10 text-right text-white/20 select-none">
              {row.oldIdx ?? ""}
            </span>
            <span
              className={`${lineWrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"} px-2 rounded ${
                removed || changed
                  ? "bg-rose-950/50 text-rose-100/90"
                  : "text-white/55"
              }`}
            >
              {row.old ?? ""}
            </span>
            <span className="w-10 text-right text-white/20 select-none">
              {row.newIdx ?? ""}
            </span>
            <span
              className={`${lineWrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"} px-2 rounded ${
                added || changed
                  ? "bg-emerald-950/50 text-emerald-100/90"
                  : "text-white/55"
              }`}
            >
              {row.new ?? ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function DiffView({
  oldValue,
  newValue,
  fullscreen = false,
  sideBySide = false,
  collapseContext = false,
  lineWrap = true,
  ownership,
  bare = false,
  uncapped = false,
}: {
  oldValue: string;
  newValue: string;
  fullscreen?: boolean;
  sideBySide?: boolean;
  collapseContext?: boolean;
  lineWrap?: boolean;
  ownership?: DiffOwnership;
  /** Drop the bordered card chrome (continuous documents use separators instead). */
  bare?: boolean;
  /** Full height at the normal text size, without an inner scroll box. */
  uncapped?: boolean;
}) {
  const changes = React.useMemo(
    () => diffLines(oldValue, newValue),
    [oldValue, newValue],
  );
  const [contextState, setContextState] = React.useState(() => ({
    oldValue, newValue, expanded: new Set<number>(),
  }));
  // Reset only when the diff input changes; preserve user expansions otherwise.
  const expandedContext = contextState.oldValue === oldValue && contextState.newValue === newValue
    ? contextState.expanded : new Set<number>();
  const expandContext = (index: number) => {
    setContextState((state) => ({
      oldValue, newValue,
      expanded: new Set(state.oldValue === oldValue && state.newValue === newValue
        ? state.expanded : []).add(index),
    }));
  };

  return (
    <div className={bare ? "min-w-0 bg-slate-950/40" : "overflow-hidden rounded-xl border border-white/[0.08] bg-slate-950/60"}>
      <div
        className={`${fullscreen || uncapped ? "max-h-none" : "max-h-[30vh] overflow-y-auto scrollbar-hide"} ${lineWrap ? "overflow-x-hidden" : "overflow-x-auto"}`}
      >
        <div className={lineWrap ? "min-w-0" : "w-max min-w-full"}>
          {sideBySide ? (
            <SideBySideDiff
              changes={changes}
              fullscreen={fullscreen}
              collapseContext={collapseContext}
              lineWrap={lineWrap}
              expandedContext={expandedContext}
              onExpandContext={(index) => {
                expandContext(index);
              }}
              ownership={ownership}
            />
          ) : (
            renderChanges(
              changes,
              fullscreen,
              collapseContext,
              lineWrap,
              expandedContext,
              (index) => {
                expandContext(index);
              },
              ownership,
            )
          )}
        </div>
      </div>
    </div>
  );
}
