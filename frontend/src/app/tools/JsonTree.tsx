"use client";

import React from "react";
import JsonView from "@uiw/react-json-view";

/** The app's dark theme for @uiw/react-json-view. */
export const bawthubDarkTheme = {
  "--w-rjv-font-family": "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  "--w-rjv-color": "#e2e8f0",
  "--w-rjv-key-number": "#c084fc",
  "--w-rjv-key-string": "#94a3b8",
  "--w-rjv-background-color": "transparent",
  "--w-rjv-line-color": "#334155",
  "--w-rjv-arrow-color": "#64748b",
  "--w-rjv-edit-color": "#e2e8f0",
  "--w-rjv-info-color": "#475569",
  "--w-rjv-update-color": "#c084fc",
  "--w-rjv-copied-color": "#22d3ee",
  "--w-rjv-copied-success-color": "#34d399",
  "--w-rjv-curlybraces-color": "#64748b",
  "--w-rjv-colon-color": "#64748b",
  "--w-rjv-brackets-color": "#64748b",
  "--w-rjv-ellipsis-color": "#ec4899",
  "--w-rjv-quotes-color": "#94a3b8",
  "--w-rjv-quotes-string-color": "#86efac",
  "--w-rjv-type-string-color": "#86efac",
  "--w-rjv-type-int-color": "#93c5fd",
  "--w-rjv-type-float-color": "#93c5fd",
  "--w-rjv-type-bigint-color": "#93c5fd",
  "--w-rjv-type-boolean-color": "#fbbf24",
  "--w-rjv-type-date-color": "#c084fc",
  "--w-rjv-type-url-color": "#38bdf8",
  "--w-rjv-type-null-color": "#f87171",
  "--w-rjv-type-nan-color": "#f87171",
  "--w-rjv-type-undefined-color": "#f87171",
} as React.CSSProperties;

// The library's Provider re-dispatches its store whenever JsonView re-renders
// (it rebuilds initialState each render). Memoizing keeps parent re-renders
// (streaming in-flight turns, query refreshes) from cascading into every tree.
const MemoJsonView = React.memo(JsonView);

// Module-level so the memo sees a stable style when a header spans the grid.
const headerThemeStyle = { ...bawthubDarkTheme, gridColumn: "1 / -1" };

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

interface JsonTreeProps {
  value: unknown;
  collapsed?: number | boolean;
  className?: string;
  shortenTextAfterLength?: number;
  showExpandControls?: boolean;
  /** Tool-card spacing only; other JSON inspectors retain their layout. */
  compactMobileControls?: boolean;
  /** A supplied tool-response label shares the control row only on mobile. */
  header?: React.ReactNode;
  /** Per-node initial expansion; overrides `collapsed` (raw-log search opens paths to matches). */
  shouldExpandNodeInitially?: (isExpanded: boolean, props: { keys: (number | string)[]; level: number }) => boolean;
}

export default function JsonTree({
  value,
  collapsed = 2,
  className = "",
  shortenTextAfterLength,
  showExpandControls = false,
  compactMobileControls = false,
  header,
  shouldExpandNodeInitially,
}: JsonTreeProps) {
  // Mirror the `collapsed` prop into local state so the Expand-all button can
  // override it. We avoid the classic "useEffect → setState" sync (which would
  // trigger react-hooks/set-state-in-effect) by tracking the previous prop
  // value in state and resetting during render when it changes.
  const [prevCollapsedProp, setPrevCollapsedProp] = React.useState<number | boolean>(collapsed);
  const [treeCollapsed, setTreeCollapsed] = React.useState<number | boolean>(collapsed);

  if (prevCollapsedProp !== collapsed) {
    setPrevCollapsedProp(collapsed);
    setTreeCollapsed(collapsed);
  }

  const renderValue = React.useMemo(() => parseJsonValue(value), [value]);

  if (isRecord(renderValue) || Array.isArray(renderValue)) {
    return (
      <div className={`${className} ${header ? "grid grid-cols-1 max-sm:grid-cols-[minmax(0,1fr)_auto]" : ""}`}>
        {header && <div className="mb-0.5 min-w-0 max-sm:mb-0">{header}</div>}
        {showExpandControls && (
          <div data-json-expand-controls className={`mb-1.5 flex items-center justify-end gap-1 ${header ? "max-sm:mb-0.5" : compactMobileControls ? "max-sm:mb-0.75" : ""}`}>
            <button
              type="button"
              onClick={() => setTreeCollapsed(false)}
              className={`rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-caption font-medium text-white/45 transition-colors hover:border-white/15 hover:bg-white/[0.06] hover:text-white/70 ${header ? "max-sm:min-h-8" : ""}`}
            >
              Expand all
            </button>
          </div>
        )}
        <MemoJsonView
          value={renderValue as object}
          style={header ? headerThemeStyle : bawthubDarkTheme}
          displayDataTypes={false}
          displayObjectSize={true}
          shortenTextAfterLength={shortenTextAfterLength ?? (treeCollapsed === false ? 0 : 140)}
          collapsed={treeCollapsed}
          shouldExpandNodeInitially={shouldExpandNodeInitially}
        />
      </div>
    );
  }

  return (
    <pre className={`text-caption text-white/75 whitespace-pre-wrap break-words ${className}`}>
      {String(renderValue ?? "")}
    </pre>
  );
}
