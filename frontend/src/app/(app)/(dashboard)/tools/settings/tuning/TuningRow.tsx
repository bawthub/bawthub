"use client";

// TASK-3195: one Tuning setting row. A coloured left edge plus words say where
// the value comes from; the value is edited in place, typed by kind.

import { Loader2, Pencil, Plus, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import type { BotIconFor } from "@/lib/bots/useBotIcon";
import { Button, Input, Select, Textarea, useSaveSection } from "@/lib/ui";
import { hasOpenOverlay } from "@/lib/ui/overlayStack";
import {
  allBotsValue,
  formatValue,
  parseEdit,
  rowView,
  type SettingKind,
  type TuningSetting,
} from "./tuningModel";
import { valueToEditorText } from "./tuningValue";

export type Scope = { type: "global" } | { type: "bot"; bot: string };

export interface RowActions {
  save: (setting: TuningSetting, scope: Scope, value: unknown) => Promise<void>;
  remove: (setting: TuningSetting, scope: Scope) => Promise<void>;
}

const EDGE = { default: "#475569", changed: "#fbbf24", own: "#a78bfa", inherited: "#fbbf24" } as const;

const PILL = {
  default: "border-slate-400/30 bg-slate-400/10 text-slate-300",
  changed: "border-amber-300/40 bg-amber-400/15 text-amber-200",
  own: "border-violet-300/40 bg-violet-400/15 text-violet-200",
} as const;

function SourcePill({ tone, children }: { tone: keyof typeof PILL; children: React.ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-caption font-medium ${PILL[tone]}`}>{children}</span>;
}

function scopeId(s: Scope): string {
  return s.type === "global" ? "global" : `bot:${s.bot}`;
}

/** Typed in-place editor. Escape cancels; Enter saves single-line kinds. */
function InlineEditor({
  kind,
  initial,
  label,
  onSave,
  onCancel,
}: {
  kind: SettingKind;
  initial: unknown;
  label: string;
  onSave: (value: unknown) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(() =>
    kind === "json" ? valueToEditorText(initial) : initial === undefined || initial === null ? "" : String(initial),
  );
  const [list, setList] = useState<string[]>(() => (Array.isArray(initial) ? initial.map(String) : []));
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the editor opened with, so leaving the page asks only when something was changed.
  const [opened] = useState({ text, list });
  useSaveSection({ dirty: text !== opened.text || list !== opened.list || !!draft.trim(), discard: onCancel });

  async function commit(input: unknown) {
    if (saving) return;
    const parsed = parseEdit(kind, input);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(parsed.value);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
      setSaving(false);
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (hasOpenOverlay(window)) return; // an open Select closes first
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Enter" && (kind === "number" || kind === "text")) {
      e.preventDefault();
      void commit(text);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-cyan-300/30 bg-[var(--surface-3)] p-2" onKeyDown={onKey}>
      <div className="text-caption text-[var(--text-muted)]">{label}</div>
      {kind === "bool" ? (
        <div className="flex gap-2">
          {[true, false].map((v) => (
            <Button key={String(v)} variant={initial === v ? "accent" : "secondary"} size="sm" disabled={saving} onClick={() => void commit(v)} autoFocus={initial === v}>
              {v ? "On" : "Off"}
            </Button>
          ))}
        </div>
      ) : kind === "list" ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {list.length === 0 ? <span className="text-caption text-[var(--text-muted)]">None</span> : null}
            {list.map((item, i) => (
              <span key={`${item}-${i}`} className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-caption">
                {item}
                <button type="button" aria-label={`Remove ${item}`} disabled={saving} className="opacity-60 hover:opacity-100" onClick={() => setList(list.filter((_, j) => j !== i))}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <Input
            autoFocus
            value={draft}
            readOnly={saving}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add an item, press Enter"
            onKeyDown={(e) => {
              if (e.key === "Enter" && draft.trim() && !saving) {
                e.preventDefault();
                setList([...list, draft.trim()]);
                setDraft("");
              }
            }}
          />
        </div>
      ) : kind === "json" ? (
        <Textarea autoFocus autoGrow minRows={3} maxRows={18} value={text} readOnly={saving} onChange={(e) => setText(e.target.value)} className="font-mono" />
      ) : (
        <Input autoFocus value={text} readOnly={saving} onChange={(e) => setText(e.target.value)} inputMode={kind === "number" ? "decimal" : undefined} />
      )}
      {error ? <div className="text-caption text-red-300">{error}</div> : null}
      <div className="flex items-center gap-2">
        {kind !== "bool" ? (
          <Button variant="primary" size="sm" disabled={saving} onClick={() => void commit(kind === "list" ? (draft.trim() ? [...list, draft.trim()] : list) : text)}>
            Save
          </Button>
        ) : null}
        <Button variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        {saving ? (
          <span className="inline-flex items-center gap-1 text-caption text-[var(--text-secondary)]">
            <Loader2 className="h-3 w-3 animate-spin" /> Saving…
          </span>
        ) : (
          <span className="text-caption text-[var(--text-muted)]">Esc to cancel</span>
        )}
      </div>
    </div>
  );
}

function LinkButton({ onClick, children, disabled }: { onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="font-medium text-cyan-300 hover:text-cyan-200 hover:underline disabled:opacity-50">
      {children}
    </button>
  );
}

export function TuningRow({
  setting,
  viewBot,
  botName,
  botIcon,
  bots,
  actions,
  onEditing,
}: {
  setting: TuningSetting;
  viewBot: string | null;
  botName: (slug: string) => string;
  botIcon: BotIconFor;
  bots: { slug: string; name: string }[];
  /** Null for someone who can't change settings: the row is just its values. */
  actions: RowActions | null;
  /** Told when this row's editor opens and closes. */
  onEditing?: (key: string, open: boolean) => void;
}) {
  const [editing, setEditing] = useState<Scope | null>(null);
  const open = editing !== null;
  useEffect(() => {
    if (!open || !onEditing) return;
    onEditing(setting.key, true);
    return () => onEditing(setting.key, false);
  }, [open, onEditing, setting.key]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const view = rowView(setting, viewBot);
  const shared = allBotsValue(setting);
  const fmt = (v: unknown) => formatValue(v, setting.kind);
  const botsDiffer = !viewBot && view.source === "default" && setting.overrides.length > 0;
  const edge = botsDiffer ? EDGE.own : EDGE[view.source];
  const pill: { tone: keyof typeof PILL; text: string } =
    view.source === "own"
      ? { tone: "own", text: `${botName(viewBot!)}'s own` }
      : view.source === "changed"
        ? { tone: "changed", text: "Changed" }
        : view.source === "inherited"
          ? { tone: "changed", text: "From all bots" }
          : botsDiffer
            ? { tone: "own", text: `Default · ${setting.overrides.length} bot${setting.overrides.length === 1 ? "" : "s"} differ` }
            : { tone: "default", text: "Default" };
  const ownScope: Scope = viewBot ? { type: "bot", bot: viewBot } : { type: "global" };

  async function run(id: string, fn: () => Promise<void>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed.");
    } finally {
      setBusy(null);
    }
  }

  async function save(scope: Scope, value: unknown) {
    await actions?.save(setting, scope, value);
    setEditing(null);
  }

  const editorFor = (scope: Scope) => {
    const initial = scope.type === "global" ? shared : setting.overrides.find((o) => o.bot === scope.bot)?.value ?? shared;
    return (
      <InlineEditor
        key={scopeId(scope)}
        kind={setting.kind}
        initial={initial}
        label={scope.type === "global" ? "Value for all bots" : `${botName(scope.bot)}'s own value`}
        onSave={(v) => save(scope, v)}
        onCancel={() => setEditing(null)}
      />
    );
  };

  const otherBots = bots.filter((b) => !setting.overrides.some((o) => o.bot === b.slug));

  return (
    <li className="border-b border-[var(--border-default)]/40 py-3 pl-3 pr-1" style={{ borderLeft: `4px solid ${edge}` }}>
      <div className="@container flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{setting.label}</div>
          {setting.help ? <p className="line-clamp-3 text-caption text-[var(--text-secondary)] sm:line-clamp-1" title={setting.help}>{setting.help}</p> : null}
          <code className="font-mono text-caption text-[var(--text-muted)] [overflow-wrap:anywhere]">
            {setting.key.split("_").map((part, i) => (i === 0 ? part : <span key={i}>_<wbr />{part}</span>))}
          </code>
        </div>
        <div className="flex max-w-[45%] shrink-0 flex-col items-end gap-1">
          <div className="flex max-w-full items-start gap-1">
          {!actions ? <span className="line-clamp-5 @md:line-clamp-2 min-w-0 [overflow-wrap:anywhere] text-right font-mono text-caption text-[var(--text-primary)]" title={fmt(view.value)}>{fmt(view.value)}</span> : <>
          <button
            type="button"
            onClick={() => setEditing(editing ? null : ownScope)}
            className="line-clamp-5 @md:line-clamp-2 min-w-0 rounded [overflow-wrap:anywhere] px-1.5 py-0.5 text-right font-mono text-caption text-[var(--text-primary)] hover:bg-[var(--surface-3)]"
            title={fmt(view.value)}
          >
            {fmt(view.value)}
          </button>
          <Button variant="icon" size="sm" className="shrink-0" aria-label={`Edit ${setting.key}`} onClick={() => setEditing(editing ? null : ownScope)}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          </>}
          </div>
          <SourcePill tone={pill.tone}>{pill.text}</SourcePill>
        </div>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-caption text-[var(--text-secondary)]">
        {viewBot ? (
          view.source === "own" ? (
            <>
              <span>All bots use {fmt(shared)}{actions && " ·"}</span>
              {actions && <LinkButton disabled={busy !== null} onClick={() => void run("own", () => actions.remove(setting, { type: "bot", bot: viewBot }))}>Remove</LinkButton>}
            </>
          ) : actions && (
            <LinkButton onClick={() => setEditing({ type: "bot", bot: viewBot })}>Set for {botName(viewBot)}</LinkButton>
          )
        ) : view.source === "changed" ? (
          <>
            <span>Default {setting.defaultValue === undefined ? "not set" : fmt(setting.defaultValue)}{actions && " ·"}</span>
            {actions && <LinkButton disabled={busy !== null} onClick={() => void run("reset", () => actions.remove(setting, { type: "global" }))}>Reset</LinkButton>}
          </>
        ) : null}
        {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-label="Saving" /> : null}
      </div>

      {!viewBot && !setting.globalOnly ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-1 gap-y-1.5 text-caption">
          {setting.overrides.length > 0 ? <span className="text-[var(--text-secondary)]">Set differently for:</span> : null}
          {setting.overrides.map((o) => !actions ? (
            <span key={o.bot} className="max-w-[16rem] truncate rounded-full border border-violet-300/40 bg-violet-400/10 px-1.5 py-0.5 text-violet-100">{botIcon(o.bot)} {botName(o.bot)}: {fmt(o.value)}</span>
          ) : (
            <span key={o.bot} className="inline-flex items-center gap-0.5 rounded-full border border-violet-300/40 bg-violet-400/10 py-0.5 pl-0.5 pr-1 text-violet-100">
              <button type="button" onClick={() => setEditing({ type: "bot", bot: o.bot })} className="max-w-[16rem] truncate">
                {botIcon(o.bot)} {botName(o.bot)}: {fmt(o.value)}
              </button>
              <button
                type="button"
                aria-label={`Remove ${botName(o.bot)}'s own value`}
                disabled={busy !== null}
                className="opacity-60 hover:opacity-100"
                onClick={() => void run(o.bot, () => actions.remove(setting, { type: "bot", bot: o.bot }))}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {!actions ? null : picking ? (
            <Select
              size="sm"
              value=""
              placeholder="Choose a bot"
              options={otherBots.map((b) => ({ value: b.slug, label: b.name, icon: botIcon(b.slug) }))}
              onChange={(slug) => {
                setPicking(false);
                if (slug) setEditing({ type: "bot", bot: slug });
              }}
              menuMinWidth={180}
            />
          ) : otherBots.length > 0 ? (
            <button type="button" onClick={() => setPicking(true)} className="inline-flex items-center gap-0.5 text-[var(--text-muted)] hover:text-cyan-200">
              <Plus className="h-3 w-3" /> Set for a bot
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? <div className="mt-1 text-caption text-red-300">{error}</div> : null}
      {editing ? editorFor(editing) : null}
    </li>
  );
}
