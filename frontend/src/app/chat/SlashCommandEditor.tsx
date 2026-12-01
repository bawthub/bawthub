import React, { useState } from "react";
import { Check, Trash2, X } from "lucide-react";
import {
  COLOR_CHOICES,
  ICON_NAMES,
  iconFor,
  type SlashCommand,
} from "@/lib/slashCommands";
import { APP_ACTIONS, type AppActionId } from "@/lib/appActions";
import type { SlashCommandInput } from "./useSlashCommands";

export interface SlashCommandEditorProps {
  /** Command being edited, or null to create a new one. */
  initial: SlashCommand | null;
  busy?: boolean;
  error?: string | null;
  onSave: (input: SlashCommandInput) => void;
  onDelete?: () => void;
  onCancel: () => void;
}

/**
 * Compact inline editor for a slash command, shown in place of the menu list.
 * Lets the user add/edit trigger, title, prompt or app action, icon, and color without ever
 * leaving the chat composer. Arg descriptors (e.g. /fwd's <bot> <N>) are
 * preserved untouched — not editable here to keep the form small.
 */
function SlashCommandEditor({
  initial,
  busy,
  error,
  onSave,
  onDelete,
  onCancel,
}: SlashCommandEditorProps): React.ReactElement {
  const [trigger, setTrigger] = useState(initial?.trigger ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [template, setTemplate] = useState(initial?.template ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [icon, setIcon] = useState(initial?.iconName ?? "Sparkles");
  const [color, setColor] = useState(initial?.color ?? COLOR_CHOICES[0]);
  const [actionId, setActionId] = useState<AppActionId | null>(initial?.actionId ?? null);

  const runsAction = actionId !== null;
  const canSave = trigger.trim().length > 0 && (runsAction || template.trim().length > 0) && !busy;

  const chooseKind = (kind: "prompt" | "action") => {
    if (kind === "prompt") { setActionId(null); return; }
    const first = APP_ACTIONS[0];
    setActionId(first.id);
    if (!initial) { setIcon(first.slashIcon); if (!title.trim()) setTitle(first.label); }
  };

  const submit = () => {
    if (!canSave) return;
    onSave({
      trigger: trigger.trim().replace(/^\/+/, ""),
      title: title.trim() || trigger.trim(),
      description: description.trim(),
      template: runsAction ? "" : template,
      actionId,
      icon,
      color,
    });
  };

  const field =
    "w-full rounded-lg bg-white/5 border border-white/10 px-2.5 py-1.5 text-body text-white/90 placeholder:text-white/25 focus:outline-none focus:border-cyan-300/50";
  const label = "block text-caption uppercase tracking-wide text-white/40 mb-1";

  return (
    <div
      className="absolute bottom-full left-0 mb-2 z-40 w-[22rem] max-w-[calc(100vw-1.5rem)] max-h-[24rem] overflow-y-auto rounded-2xl border border-white/15 bg-slate-900/95 backdrop-blur-md shadow-xl p-3 space-y-2.5"
      role="dialog"
      aria-label={initial ? "Edit slash command" : "New slash command"}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-body font-medium text-white/85">
          {initial ? "Edit command" : "New command"}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="p-1 rounded-md text-white/50 hover:text-white/90 hover:bg-white/10"
          aria-label="Cancel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex gap-2">
        <div className="w-24">
          <span className={label}>Trigger</span>
          <div className="flex items-center gap-1">
            <span className="font-mono text-body text-white/40">/</span>
            <input
              className={`${field} font-mono`}
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder="tail"
              autoFocus
            />
          </div>
        </div>
        <div className="flex-1">
          <span className={label}>Title</span>
          <input
            className={field}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Tail recent"
          />
        </div>
      </div>

      <div role="radiogroup" aria-label="Command type" className="flex gap-1.5">
        {(["prompt", "action"] as const).map((kind) => {
          const on = (kind === "action") === runsAction;
          return (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => chooseKind(kind)}
              className={`flex-1 rounded-lg border px-2.5 py-1.5 text-body ${
                on ? "border-cyan-300/50 bg-cyan-400/15 text-cyan-100" : "border-white/10 text-white/60 hover:bg-white/5"
              }`}
            >
              {kind === "prompt" ? "Prompt" : "Action"}
            </button>
          );
        })}
      </div>

      {runsAction ? (
        <div>
          <span className={label}>Action (words after the trigger prefill it)</span>
          <select
            className={field}
            value={actionId ?? ""}
            onChange={(e) => setActionId(APP_ACTIONS.find((a) => a.id === e.target.value)?.id ?? null)}
          >
            {APP_ACTIONS.map((action) => (
              <option key={action.id} value={action.id}>{action.label}</option>
            ))}
          </select>
        </div>
      ) : (
        <div>
          <span className={label}>Prompt (inserted / sent)</span>
          <input
            className={`${field} font-mono`}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            placeholder="self tail"
          />
        </div>
      )}

      <div>
        <span className={label}>Description</span>
        <input
          className={field}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What this command does"
        />
      </div>

      <div>
        <span className={label}>Icon</span>
        <div className="flex flex-wrap gap-1.5">
          {ICON_NAMES.map((name) => {
            const Ico = iconFor(name);
            const on = name === icon;
            return (
              <button
                key={name}
                type="button"
                onClick={() => setIcon(name)}
                className={`flex items-center justify-center w-7 h-7 rounded-lg border transition-colors ${
                  on ? `bg-current/10 border-current ${color}` : "border-white/10 text-white/60 hover:bg-white/5"
                }`}
                aria-label={name}
              >
                <Ico className="w-4 h-4" />
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <span className={label}>Color</span>
        <div className="flex flex-wrap gap-1.5">
          {COLOR_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              className={`w-6 h-6 rounded-full border flex items-center justify-center ${c} ${
                c === color ? "border-white/80" : "border-white/15"
              }`}
              aria-label={c}
            >
              <span className="w-3 h-3 rounded-full bg-current" />
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-caption text-rose-300">{error}</p>}

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={submit}
          disabled={!canSave}
          className="flex items-center gap-1.5 rounded-lg bg-cyan-400/15 border border-cyan-300/30 px-3 py-1.5 text-body text-cyan-200 hover:bg-cyan-400/25 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Check className="w-4 h-4" /> {initial ? "Save" : "Create"}
        </button>
        {initial && onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-body text-rose-300 hover:bg-rose-500/10 disabled:opacity-40"
          >
            <Trash2 className="w-4 h-4" /> Delete
          </button>
        )}
      </div>
    </div>
  );
}

export default React.memo(SlashCommandEditor);
