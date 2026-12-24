"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/lib/ui";
import HsvColorField from "@/app/_components/HsvColorField";
import { useExclusivePicker } from "@/app/_components/useExclusivePicker";
import ClaudeToolCallCard from "@/app/chat/ClaudeToolCallCard";
import type { ToolActivityCall } from "@/app/chat/activity/agentActivity";
import {
  autoToolChipBg,
  hexToRgbText,
  parseColorInput,
  TOOL_CHIP_DEFAULTS,
  TOOL_CHIP_FAMILIES,
  TOOL_FRAME_DEFAULTS,
  TOOL_PANE_DEFAULTS,
  TOOL_PANE_KEY,
  type ToolChipColor,
  type ToolChipColors,
  type ToolChipFamily,
  type ToolColorKey,
} from "@/lib/toolChipColors";
import {
  flushToolChipColorSave,
  queueToolChipColorSave,
  setToolHeaderOutline,
  subscribeToolChipSaveStatus,
  TOOL_CHIP_COLORS_QUERY_KEY,
  useToolChipColors,
  useToolHeaderOutline,
  type ToolChipSaveStatus,
} from "@/lib/useToolChipColors";
import { rememberForUndo, useUndoStep } from "@/lib/useUndoStep";
import { getToolMeta } from "@/app/chat/toolRegistry";
import { TOOL_CARD_DENSITY_OPTIONS, autoDensityForFamily, toolDensityKey, type ToolCardAutoDensity, type ToolCardDensity } from "@/app/chat/toolCardDensity";
import { useToolCardAutoDensity, useToolCardDensitySetting } from "@/app/chat/useToolCardDensity";

/** Label and a representative tool per family, rendered as a real chat tool card. */
const FAMILY_SAMPLES: Record<ToolChipFamily, { label: string; tool: string; args: Record<string, unknown> }> = {
  shell: { label: "Shell", tool: "Bash", args: { command: "git status --short" } },
  read: { label: "Read", tool: "Read", args: { file_path: "/src/app/chat/toolRegistry.ts" } },
  file: { label: "File edits", tool: "Edit", args: { file_path: "/src/app/globals.css" } },
  search: { label: "Search", tool: "Grep", args: { pattern: "data-tool-chip" } },
  web: { label: "Web", tool: "WebFetch", args: { url: "https://example.com" } },
  browser: { label: "Browser", tool: "mcp__playwright__browser_navigate", args: { url: "https://example.com/app" } },
  tasks: { label: "Tasks", tool: "mcp__bawthub__tasks_get", args: { task_id: "TASK-1999" } },
  messaging: { label: "Messaging", tool: "mcp__bawthub__bots_send_message", args: { target_bot_id: "helper" } },
  memory: { label: "Memory", tool: "mcp__bawthub__companion_memory_search", args: { query: "tool colors" } },
  ops: { label: "Ops", tool: "mcp__bawthub__ops_list_operations", args: {} },
  agents: { label: "Agents", tool: "Task", args: { description: "Review the change" } },
  harness: { label: "Harness", tool: "ToolSearch", args: { query: "select:Read" } },
  other: { label: "Other", tool: "mcp__example__lookup", args: { id: "42" } },
};

function sampleCall(family: ToolChipFamily): ToolActivityCall {
  const { tool, args } = FAMILY_SAMPLES[family];
  return {
    key: `tool-chip-preview-${family}`, name: tool, turnId: "tool-chip-preview", messageId: "tool-chip-preview",
    index: 1, iteration: 1, createdAt: "2026-11-04T00:00:00Z", status: "completed", arguments: args, result: "ok",
  };
}

const PANE_SAMPLE: ToolActivityCall = {
  ...sampleCall("shell"), key: "tool-pane-preview", result: "M frontend/src/app/globals.css\n?? notes.md",
};

const SAMPLE_CALLS = Object.fromEntries(TOOL_CHIP_FAMILIES.map((f) => [f, sampleCall(f)])) as Record<ToolChipFamily, ToolActivityCall>;

type SaveState = "idle" | ToolChipSaveStatus["state"];
type ChipPart = "text" | "bg" | "frame" | "rim";
const PANE_PART_DEFAULTS = { ...TOOL_PANE_DEFAULTS, ...TOOL_FRAME_DEFAULTS };

/** TASK-3926: puts back what one control held before its last change. */
export function UndoButton({ label, step }: {
  label: string;
  step: { canUndo: boolean; undo: () => void };
}) {
  return (
    <Button type="button" variant="secondary" size="md" disabled={!step.canUndo} onClick={step.undo} aria-label={`Undo ${label}`} title="Put back the value before your last change">
      <Undo2 className="h-3.5 w-3.5" /> Undo
    </Button>
  );
}

const undoKey = (key: ToolColorKey, part: ChipPart | OpacityPart) => `tool:${key}:${part}`;

/**
 * One color of a chip (text or background): swatch that opens the in-app
 * picker seeded from the shown color (the native <input type="color"> dialog
 * often ignored its value and started at black), exact hex/RGB entry, reset.
 */
export function ColorControl({ id, undoId, saved, label, shown, custom, resetLabel, resetTitle, defaultNote, disabled, onChange }: {
  id: string;
  /** Names this color's undo entry in the browser. */
  undoId: string;
  /** The stored value, null when on its default; Undo restores exactly this. */
  saved: string | null;
  label: string;
  /** The color the chip shows now, saved or default/derived. */
  shown: string;
  custom: boolean;
  /** Omit both to hide the reset button (a color with no default). */
  resetLabel?: string;
  resetTitle?: string;
  /** Status text beside the label when not custom; defaults to the reset label. */
  defaultNote?: string;
  disabled: boolean;
  onChange: (color: string | null) => void;
}) {
  // A draft exists only while typing; otherwise the field shows the live color.
  const [draft, setDraft] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useExclusivePicker(pickerOpen, setPickerOpen, [rootRef]);
  const step = useUndoStep<string>(undoId, saved, onChange);
  const text = draft ?? shown;
  const parsed = parseColorInput(text);
  const invalid = text.trim() !== "" && parsed === null;

  return (
    <div ref={rootRef} className="min-w-0">
      <div className="mb-1 flex items-center gap-2">
        <label htmlFor={id} className="text-caption font-medium text-[var(--text-secondary)]">{label}</label>
        {custom ? <span className="text-caption text-sky-200/70">custom</span> : <span className="text-caption text-[var(--text-muted)]">{(defaultNote ?? resetLabel ?? "").toLowerCase()}</span>}
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setPickerOpen((open) => !open)}
          aria-expanded={pickerOpen}
          aria-controls={`${id}-picker`}
          aria-label={`${label} color picker`}
          className="h-11 w-12 shrink-0 cursor-pointer rounded-lg border border-[var(--border-default)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 disabled:cursor-not-allowed disabled:opacity-50"
          style={{ backgroundColor: shown }}
        />
        <div className="min-w-0">
          <input
            id={id}
            type="text"
            value={text}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            onFocus={() => setDraft(shown)}
            onBlur={() => { setDraft(null); step.endStep("text"); }}
            onChange={(event) => {
              setDraft(event.target.value);
              const next = parseColorInput(event.target.value);
              if (next && next !== shown) step.change(next, "text");
            }}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
            aria-invalid={invalid}
            aria-describedby={`${id}-rgb`}
            placeholder="#rrggbb or r, g, b"
            className="min-h-11 w-36 rounded-lg border border-[var(--border-default)] bg-[var(--surface-0)] px-2.5 py-1.5 font-mono text-body text-white placeholder:text-[var(--text-muted)] focus:border-[var(--focus-border)] focus:outline-none aria-[invalid=true]:border-rose-400/60"
          />
          <p id={`${id}-rgb`} className="mt-0.5 font-mono text-caption text-[var(--text-secondary)]">
            {invalid ? "Use #rrggbb or r, g, b" : `rgb ${hexToRgbText(parsed ?? shown)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {resetLabel && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={disabled || !custom}
              onClick={() => step.changeOnce(null)}
              title={resetTitle}
            >
              <RotateCcw className="h-3.5 w-3.5" /> {resetLabel}
            </Button>
          )}
          <UndoButton label={label} step={{ canUndo: step.canUndo && !disabled, undo: () => { setDraft(null); step.undo(); } }} />
        </div>
      </div>
      {pickerOpen && !disabled && (
        <div id={`${id}-picker`} className="mt-2 max-w-xs" {...step.dragProps}>
          <HsvColorField value={shown} onChange={(hex) => step.change(hex, "drag")} />
        </div>
      )}
    </div>
  );
}

type OpacityPart = "bgOpacity" | "frameOpacity";

/** TASK-2026: 0–100% slider; 100 is the default and stores nothing. */
function OpacitySlider({ id, undoId, label, value, disabled, onChange }: {
  id: string;
  undoId: string;
  label: string;
  value: number;
  disabled: boolean;
  onChange: (percent: number) => void;
}) {
  const step = useUndoStep<number>(undoId, value === 100 ? null : value, (percent) => onChange(percent ?? 100));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <label htmlFor={id} className="text-caption font-medium text-[var(--text-secondary)]">{label}</label>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        disabled={disabled}
        {...step.dragProps}
        onChange={(event) => step.change(Number(event.target.value), "drag")}
        className="min-h-11 min-w-32 flex-1 accent-cyan-400"
      />
      <span className="w-10 text-right text-caption tabular-nums text-[var(--text-primary)]">{value}%</span>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="md" disabled={disabled || value === 100} title="Reset to 100%" onClick={() => step.changeOnce(null)}>
          Default
        </Button>
        <UndoButton label={label} step={{ ...step, canUndo: step.canUndo && !disabled }} />
      </div>
    </div>
  );
}

/** TASK-2026: tool card pane text/fill and frame/rim, previewed on an expanded card. */
function PaneRow({ saved, disabled, onChange, onOpacityChange }: {
  saved: ToolChipColor | undefined;
  disabled: boolean;
  onChange: (key: ToolColorKey, part: ChipPart, color: string | null) => void;
  onOpacityChange: (part: OpacityPart, percent: number) => void;
}) {
  return (
    <li className="@container grid gap-3 rounded-xl border border-sky-200/[0.1] bg-black/15 p-3">
      <div className="min-w-0">
        <div className="mb-1.5 text-body font-medium text-[var(--text-primary)]">Tool card</div>
        <div inert className="min-w-0">
          <ClaudeToolCallCard call={PANE_SAMPLE} defaultExpanded groupViewLevel="expanded" />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <ColorControl
          id="tool-pane-text"
          undoId={undoKey(TOOL_PANE_KEY, "text")}
          saved={saved?.text ?? null}
          label="Pane text"
          shown={saved?.text ?? TOOL_PANE_DEFAULTS.text}
          custom={Boolean(saved?.text)}
          resetLabel="Default"
          resetTitle="Reset to the default pane text"
          disabled={disabled}
          onChange={(color) => onChange(TOOL_PANE_KEY, "text", color)}
        />
        <ColorControl
          id="tool-pane-bg"
          undoId={undoKey(TOOL_PANE_KEY, "bg")}
          saved={saved?.bg ?? null}
          label="Pane background"
          shown={saved?.bg ?? TOOL_PANE_DEFAULTS.bg}
          custom={Boolean(saved?.bg)}
          resetLabel="Default"
          resetTitle={`Reset to ${TOOL_PANE_DEFAULTS.bg}`}
          disabled={disabled}
          onChange={(color) => onChange(TOOL_PANE_KEY, "bg", color)}
        />
      </div>
      <OpacitySlider id="tool-pane-bg-opacity" undoId={undoKey(TOOL_PANE_KEY, "bgOpacity")} label="Pane background opacity" value={saved?.bgOpacity ?? 100} disabled={disabled} onChange={(n) => onOpacityChange("bgOpacity", n)} />
      <div className="grid gap-3 @sm:grid-cols-2">
        <ColorControl
          id="tool-frame"
          undoId={undoKey(TOOL_PANE_KEY, "frame")}
          saved={saved?.frame ?? null}
          label="Frame"
          shown={saved?.frame ?? TOOL_FRAME_DEFAULTS.frame}
          custom={Boolean(saved?.frame)}
          resetLabel="Default"
          resetTitle={`Reset to ${TOOL_FRAME_DEFAULTS.frame}`}
          disabled={disabled}
          onChange={(color) => onChange(TOOL_PANE_KEY, "frame", color)}
        />
        <ColorControl
          id="tool-rim"
          undoId={undoKey(TOOL_PANE_KEY, "rim")}
          saved={saved?.rim ?? null}
          label="Rim"
          shown={saved?.rim ?? TOOL_FRAME_DEFAULTS.rim}
          custom={Boolean(saved?.rim)}
          resetLabel="Default"
          resetTitle={`Reset to ${TOOL_FRAME_DEFAULTS.rim}`}
          disabled={disabled}
          onChange={(color) => onChange(TOOL_PANE_KEY, "rim", color)}
        />
      </div>
      <OpacitySlider id="tool-frame-opacity" undoId={undoKey(TOOL_PANE_KEY, "frameOpacity")} label="Frame opacity" value={saved?.frameOpacity ?? 100} disabled={disabled} onChange={(n) => onOpacityChange("frameOpacity", n)} />
    </li>
  );
}

const STATE_OPTIONS = TOOL_CARD_DENSITY_OPTIONS.filter((o): o is typeof o & { value: ToolCardDensity } => o.value !== "auto");

/** TASK-2834: Min/Med/Full for Auto mode; `inherit` adds a "Default" choice that stores nothing. */
function AutoStatePicker({ label, value, inherit, onChange }: {
  label: string;
  value: ToolCardDensity | undefined;
  inherit?: ToolCardDensity;
  onChange: (value: ToolCardDensity | undefined) => void;
}) {
  const options: Array<{ value: ToolCardDensity | undefined; label: string; title: string }> = [
    ...(inherit ? [{ value: undefined, label: "Default", title: `Use the Default state (${STATE_OPTIONS.find((o) => o.value === inherit)?.label})` }] : []),
    ...STATE_OPTIONS,
  ];
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-caption font-medium text-[var(--text-secondary)]">{label}</span>
      <div className="inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.04] p-0.5">
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button key={opt.label} type="button" onClick={() => onChange(opt.value)} title={opt.title} aria-pressed={active}
              className={`min-h-9 min-w-11 whitespace-nowrap rounded px-2 text-caption font-medium transition-colors ${
                active ? "bg-cyan-400/20 text-cyan-200" : "text-white/55 hover:text-white/90"
              }`}>
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ColorRow({ family, saved, disabled, onChange, auto, onAutoChange }: {
  family: ToolChipFamily;
  saved: ToolChipColor | undefined;
  disabled: boolean;
  onChange: (family: ToolColorKey, part: ChipPart, color: string | null) => void;
  auto: ToolCardAutoDensity;
  onAutoChange: (family: ToolChipFamily, value: ToolCardDensity | undefined) => void;
}) {
  const textColor = saved?.text ?? TOOL_CHIP_DEFAULTS[family];
  const inputId = `tool-chip-${family}`;

  return (
    <li className="grid gap-3 rounded-xl border border-sky-200/[0.1] bg-black/15 p-3">
      <div className="min-w-0">
        <div className="mb-1.5 text-body font-medium text-[var(--text-primary)]">{FAMILY_SAMPLES[family].label}</div>
        {/* The real chat card: same chip markup, globals.css fill and card chrome. */}
        <div inert className="min-w-0">
          <ClaudeToolCallCard call={SAMPLE_CALLS[family]} defaultExpanded={false} groupViewLevel="minimal" />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <ColorControl
          id={inputId}
          undoId={undoKey(family, "text")}
          saved={saved?.text ?? null}
          label="Text"
          shown={textColor}
          custom={Boolean(saved?.text)}
          resetLabel="Default"
          resetTitle={`Reset to ${TOOL_CHIP_DEFAULTS[family]}`}
          disabled={disabled}
          onChange={(color) => onChange(family, "text", color)}
        />
        <ColorControl
          id={`${inputId}-bg`}
          undoId={undoKey(family, "bg")}
          saved={saved?.bg ?? null}
          label="Background"
          shown={saved?.bg ?? autoToolChipBg(textColor)}
          custom={Boolean(saved?.bg)}
          resetLabel="Auto"
          resetTitle="Derive the background from the text color"
          disabled={disabled}
          onChange={(color) => onChange(family, "bg", color)}
        />
      </div>
      <AutoStatePicker
        label="Auto state"
        value={auto.families?.[family]}
        inherit={autoDensityForFamily({ default: auto.default }, family)}
        onChange={(value) => onAutoChange(family, value)}
      />
    </li>
  );
}

/**
 * TASK-3415: per-tool Auto states, added by tool key. A tool's own state beats
 * its group's; size only (colors stay per group). Unknown keys are allowed and
 * show the group they fall in, so a typo is visible.
 */
function SpecificToolStates({ auto, onChange }: {
  auto: ToolCardAutoDensity;
  onChange: (tools: Record<string, ToolCardDensity>) => void;
}) {
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const tools = auto.tools ?? {};
  const names = Object.keys(tools).sort();
  const add = () => {
    const key = toolDensityKey(draft);
    if (!key) { setMessage("Type a tool key, like tasks_board."); return; }
    if (key in tools) { setMessage(`${key} is already in the list.`); return; }
    onChange({ ...tools, [key]: autoDensityForFamily(auto, getToolMeta(key).family) });
    setDraft("");
    setMessage(null);
  };
  return (
    <div className="mt-3 grid gap-2 rounded-xl border border-sky-200/[0.1] bg-black/15 p-3">
      <div className="text-body font-medium text-[var(--text-primary)]">Specific tools</div>
      <p className="text-caption text-[var(--text-secondary)]">A tool listed here uses its own state instead of its group&apos;s.</p>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0">
          <input
            type="text"
            value={draft}
            aria-label="Tool key"
            aria-invalid={message !== null}
            aria-describedby="tool-density-add-msg"
            spellCheck={false}
            autoComplete="off"
            placeholder="tool key, e.g. tasks_board"
            onChange={(event) => { setDraft(event.target.value); setMessage(null); }}
            onKeyDown={(event) => { if (event.key === "Enter") add(); }}
            className="min-h-11 w-60 max-w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-0)] px-2.5 py-1.5 font-mono text-body text-white placeholder:text-[var(--text-muted)] focus:border-[var(--focus-border)] focus:outline-none aria-[invalid=true]:border-rose-400/60"
          />
          {message && <p id="tool-density-add-msg" role="alert" className="mt-0.5 text-caption text-rose-300">{message}</p>}
        </div>
        <Button type="button" variant="secondary" size="md" onClick={add}>
          <Plus className="h-3.5 w-3.5" /> Add
        </Button>
      </div>
      {names.length > 0 && (
        <ul className="grid gap-2">
          {names.map((name) => (
            <li key={name} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-white/[0.06] px-2.5 py-1.5">
              <span className="min-w-0 break-all font-mono text-body text-[var(--text-primary)]">{name}</span>
              <span className="text-caption text-[var(--text-muted)]">in {FAMILY_SAMPLES[getToolMeta(name).family].label}</span>
              <AutoStatePicker
                label="State"
                value={tools[name]}
                onChange={(value) => { if (value) onChange({ ...tools, [name]: value }); }}
              />
              <Button
                type="button"
                variant="secondary"
                size="md"
                aria-label={`Remove ${name}`}
                title={`Remove ${name}; it goes back to its group's state`}
                onClick={() => { const next = { ...tools }; delete next[name]; onChange(next); }}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Per-family tool chip colors (TASK-1999). Each edit updates the shared query
 * cache, so every mounted chip (the previews and any chat card) repaints
 * immediately; the full map is saved after a short pause.
 */
export default function ToolChipColorSettings() {
  const queryClient = useQueryClient();
  const { colors, loaded } = useToolChipColors();
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const outline = useToolHeaderOutline();
  const [outlineError, setOutlineError] = useState<string | null>(null);

  useEffect(() => subscribeToolChipSaveStatus(({ state, error: message }) => {
    setSaveState(state);
    setError(message ?? null);
  }), []);

  // Leaving the page mid-pause saves the last edit right away.
  useEffect(() => () => { void flushToolChipColorSave(queryClient); }, [queryClient]);

  const commit = (next: ToolChipColors) => queueToolChipColorSave(queryClient, next);

  const change = (family: ToolColorKey, part: ChipPart, color: string | null) => {
    const current = queryClient.getQueryData<ToolChipColors>(TOOL_CHIP_COLORS_QUERY_KEY) ?? colors;
    const entry: ToolChipColor = { ...current[family] };
    // A color equal to its default (or a cleared one) stores nothing.
    const fallback = family === TOOL_PANE_KEY ? PANE_PART_DEFAULTS[part] : part === "text" ? TOOL_CHIP_DEFAULTS[family] : null;
    if (color && color !== fallback) entry[part] = color;
    else delete entry[part];
    commitEntry(current, family, entry);
  };

  const commitEntry = (current: ToolChipColors, family: ToolColorKey, entry: ToolChipColor) => {
    const next = { ...current };
    if (entry.text || entry.bg || entry.frame || entry.rim || entry.bgOpacity !== undefined || entry.frameOpacity !== undefined) next[family] = entry;
    else delete next[family];
    commit(next);
  };

  /** Pane or frame opacity in whole percent; 100 (the default) stores nothing. */
  const changePaneOpacity = (part: OpacityPart, percent: number) => {
    const current = queryClient.getQueryData<ToolChipColors>(TOOL_CHIP_COLORS_QUERY_KEY) ?? colors;
    const entry: ToolChipColor = { ...current[TOOL_PANE_KEY] };
    if (percent < 100) entry[part] = percent;
    else delete entry[part];
    commitEntry(current, TOOL_PANE_KEY, entry);
  };

  const [densitySetting, setDensitySetting] = useToolCardDensitySetting();
  const [savedAuto, saveAuto] = useToolCardAutoDensity();
  // TASK-2901: editing Auto's states is a request to use them, so it turns Auto on.
  const setAuto = (next: ToolCardAutoDensity) => {
    saveAuto(next);
    if (densitySetting !== "auto") setDensitySetting("auto");
  };
  const auto = savedAuto;
  const changeAutoFamily = (family: ToolChipFamily, value: ToolCardDensity | undefined) => {
    const families = { ...auto.families };
    if (value) families[family] = value;
    else delete families[family];
    setAuto({ ...auto, families });
  };

  const customCount = Object.keys(colors).length;
  const status = saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? `Not saved: ${error}` : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p role="status" aria-live="polite" className={saveState === "error" ? "text-caption text-rose-300" : "text-caption text-[var(--text-secondary)]"}>
          {!loaded ? "Loading saved colors…" : status ?? `${customCount} of ${TOOL_CHIP_FAMILIES.length + 1} customized`}
        </p>
        <Button
          type="button"
          variant="secondary"
          size="md"
          disabled={!loaded || customCount === 0}
          onBlur={() => setConfirmReset(false)}
          onClick={() => {
            if (!confirmReset) { setConfirmReset(true); return; }
            setConfirmReset(false);
            // Reset all changes every customized control, so each one can be undone.
            rememberForUndo(Object.fromEntries(Object.entries(colors).flatMap(([key, entry]) =>
              Object.entries(entry).map(([part, value]) => [undoKey(key as ToolColorKey, part as ChipPart | OpacityPart), value]))));
            commit({});
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" /> {confirmReset ? "Confirm reset all" : "Reset all"}
        </Button>
      </div>
      <label className="mb-3 flex items-center gap-2 text-body text-[var(--text-primary)]">
        <input
          type="checkbox"
          className="h-4 w-4 accent-cyan-400"
          checked={outline.enabled}
          disabled={!outline.loaded}
          onChange={(event) => {
            setOutlineError(null);
            setToolHeaderOutline(queryClient, event.target.checked)
              .catch((err) => setOutlineError(err instanceof Error ? err.message : "Save failed"));
          }}
        />
        Text outline on tool headers
        {outlineError && <span role="alert" className="text-caption text-rose-300">Not saved: {outlineError}</span>}
      </label>
      <div className="mb-3 grid gap-1 rounded-xl border border-sky-200/[0.1] bg-black/15 p-3">
        <AutoStatePicker
          label="Auto tool cards: Default state"
          value={autoDensityForFamily({ default: auto.default }, "other")}
          onChange={(value) => setAuto({ ...auto, default: value })}
        />
        <p className="text-caption text-[var(--text-secondary)]">
          With Tool cards set to Auto in the composer menu, each type below uses its own state; a type left on Default uses this one.
          {densitySetting !== "auto" && " Auto is off right now; changing a state here turns it on."}
        </p>
      </div>
      <ul className="grid gap-2 @[56rem]:grid-cols-2 @[80rem]:grid-cols-3">
        {TOOL_CHIP_FAMILIES.map((family) => (
          <ColorRow key={family} family={family} saved={colors[family]} disabled={!loaded} onChange={change} auto={auto} onAutoChange={changeAutoFamily} />
        ))}
        <PaneRow saved={colors[TOOL_PANE_KEY]} disabled={!loaded} onChange={change} onOpacityChange={changePaneOpacity} />
      </ul>
      <SpecificToolStates
        auto={auto}
        onChange={(tools) => {
          const next = { ...auto };
          if (Object.keys(tools).length) next.tools = tools;
          else delete next.tools;
          setAuto(next);
        }}
      />
    </div>
  );
}
