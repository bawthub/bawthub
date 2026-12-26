import { confirmAction } from "@/lib/ui/confirmAction";
import clsx from "clsx";
import { Check, ChevronDown, ChevronRight, Loader2, Terminal, Trash2, X, Zap } from "lucide-react";
import { useMemo, useState } from "react";

import { EditorDialog, Select, Textarea, Notice } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";

import type { GatePolicy } from "../../_lib/gatePolicy";
import {
  draftToPolicy,
  missesCodex,
  patternForSlugs,
  toggleSlugIn,
  validateDraft,
  type RuleDraft,
  type RuleScope,
} from "../_lib/ruleDraft";
import {
  BACKENDS,
  MATCHER_TYPES,
  SEVERITIES,
  type Operation,
} from "@/lib/opsApi";
import PolicyPreview from "./PolicyPreview";
import RevisionsPanel from "./RevisionsPanel";

const opt = <T extends string>(arr: readonly T[]): SelectOption<T>[] =>
  arr.map((v) => ({ value: v, label: v }));

const SCOPES: { key: RuleScope; label: string; blurb: string; icon: typeof Terminal }[] = [
  {
    key: "shell",
    label: "Shell commands",
    blurb: "Match the text of a command a bot wants to run.",
    icon: Terminal,
  },
  {
    key: "operation",
    label: "Operations",
    blurb: "Approval is configured on each catalog operation, not in a rule.",
    icon: Zap,
  },
];

/**
 * TASK-859 — one editor for what used to be two mental models.
 *
 * A rule is one row either way; what differs is how an operator thinks about
 * it. Shell rules are a pattern problem, so they get a live tester. Operation
 * rules are a selection problem, so they get a checklist and the pattern is
 * generated. Both show the same thing before you save: which rule actually
 * wins, evaluated by the Python server preview (not a JavaScript port).
 */
export default function RuleEditor({
  draft,
  saveError,
  isNew,
  saving,
  policies,
  operations,
  onChange,
  onCancel,
  onSave,
  onDelete,
}: {
  draft: RuleDraft;
  saveError?: string | null;
  isNew: boolean;
  saving: boolean;
  policies: GatePolicy[];
  operations: Operation[];
  onChange: (next: RuleDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  onDelete?: () => void;
}) {
  const allSlugs = useMemo(() => operations.map((o) => o.slug), [operations]);
  const [advanced, setAdvanced] = useState(false);
  const [sample, setSample] = useState("");
  const [previewBackend, setPreviewBackend] = useState(draft.backend_scope === "*" ? "claude-code" : draft.backend_scope);

  const set = <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => onChange({ ...draft, [k]: v });
  const problem = validateDraft(draft, allSlugs);
  const asPolicy = draftToPolicy(draft, allSlugs);
  const generated = patternForSlugs(draft.slugs, allSlugs);

  /**
   * The rule set as it would be AFTER saving — the draft replaces its stored
   * self (or is appended when new). Previewing against the unsaved list is the
   * only way "will this actually win?" can be answered honestly, since another
   * rule with a lower order number may still beat it.
   */
  const simulated = useMemo(() => {
    const others = policies.filter((p) => p.id !== draft.id);
    return [...others, asPolicy];
    // asPolicy is derived from draft; depending on the draft is the same thing.
  }, [policies, draft, asPolicy]);

  const toggleSlug = (slug: string) => {
    set("slugs", toggleSlugIn(draft.slugs, slug, allSlugs));
  };

  // Pinned footer: Save is always reachable without scrolling.
  const footer = (
    <>
      {saveError && <p role="alert" className="w-full text-caption text-red-300">Not saved: {saveError}</p>}
      {problem ? (
        <span className="text-caption text-red-400">{problem}</span>
      ) : (
        <span className="truncate font-mono text-caption text-white/30" title={asPolicy.pattern}>
          saves as: {asPolicy.tool_name} · {asPolicy.matcher_type} · {asPolicy.pattern || "(any)"}
        </span>
      )}
      <div className="ml-auto flex items-center gap-2">
        {!isNew && onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={saving}
            className="flex min-h-11 items-center gap-1.5 rounded-lg border border-red-500/20 px-3 py-1.5 text-caption text-red-400 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="min-h-11 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving || !!problem}
          className="flex min-h-11 items-center gap-1.5 rounded-lg bg-emerald-600/85 px-3 py-1.5 text-caption font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          Save
        </button>
      </div>
    </>
  );
  return (
    <EditorDialog
      label={isNew ? "New rule" : "Edit rule"}
      onClose={onCancel}
      closeDisabled={saving}
      bodyClassName="space-y-4 px-4 py-4 sm:px-6"
      header={
        <>
          <h2 className="text-reading font-semibold text-white">{isNew ? "New rule" : "Edit rule"}</h2>
          <label className="ml-3 flex items-center gap-1.5 text-caption text-white/60">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => set("enabled", e.target.checked)}
            />
            Enabled
          </label>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            aria-label="Close without saving"
            className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center text-white/50 hover:text-white disabled:opacity-40"
            title="Close without saving"
          >
            <X className="h-4 w-4" />
          </button>
        </>
      }
      footer={footer}
    >
          {!isNew && draft.id && <RevisionsPanel kind="policy" id={draft.id} />}
          {/* ---- step 1: what are you protecting? ---- */}
          <div>
            <div className="mb-2 text-caption uppercase tracking-wide text-white/35">
              What does this rule protect?
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {SCOPES.map((s) => {
                const Icon = s.icon;
                const active = draft.scope === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    disabled={s.key === "operation"}
                    onClick={async () => {
                      if (draft.id && !(await confirmAction({
                        title: "Convert this rule to a guided scope?",
                        description: "This replaces its tool, matcher, field and pattern.",
                        confirmLabel: "Convert rule",
                        tone: "warn",
                      }))) return;
                      onChange({ ...draft, scope: s.key, rawPattern: false, field: "", slugs: [], pattern: "", tool_name: s.key === "operation" ? "ops_run" : "Bash", matcher_type: s.key === "operation" ? "always" : "regex" });
                    }}
                    className={clsx(
                      "rounded-xl border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60",
                      active
                        ? "border-sky-400/40 bg-sky-500/10"
                        : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <Icon className={clsx("h-3.5 w-3.5", active ? "text-sky-300" : "text-white/40")} />
                      <span className={clsx("text-caption font-medium", active ? "text-white" : "text-white/70")}>
                        {s.label}
                      </span>
                    </div>
                    <p className="mt-1 text-caption leading-snug text-white/40">{s.blurb}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ---- step 2: which calls does it match? ---- */}
          {draft.scope === "operation" ? (
            <OperationPicker
              draft={draft}
              operations={operations}
              generated={generated}
              onToggle={toggleSlug}
              onSet={set}
            />
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block">
                  <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
                    Match by
                  </span>
                  <Select
                    value={draft.matcher_type}
                    onChange={(v) => set("matcher_type", v)}
                    options={opt(MATCHER_TYPES)}
                  />
                </label>
                <div className="sm:col-span-2">
                  <Field
                    label={draft.matcher_type === "always" ? "Pattern (ignored for 'always')" : "Pattern"}
                    value={draft.pattern}
                    onChange={(v) => set("pattern", v)}
                    placeholder={draft.matcher_type === "regex" ? "\\bsudo\\b" : "sudo"}
                    mono
                  />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-white/10 p-3">
            <label className="block text-caption text-white/60">Preview backend (not the rule scope)
              <Select value={previewBackend} onChange={setPreviewBackend} options={opt(BACKENDS.filter((b) => b !== "*"))} />
            </label>
            <Field label={draft.scope === "shell" ? "Sample command" : "Sample tool input (JSON object)"} value={sample} onChange={setSample} rows={2} />
            <DraftPreview sample={sample} shell={draft.scope === "shell"} backend={previewBackend} tool={asPolicy.tool_name} policies={simulated} />
          </div>

          {/* ---- step 3: what happens on a match? ---- */}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
                Then
              </span>
              <Select value={draft.action} onChange={(v) => set("action", v)} options={ACTION_OPTIONS} />
            </label>
            <label className="block">
              <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
                Severity
              </span>
              <Select value={draft.severity} onChange={(v) => set("severity", v)} options={opt(SEVERITIES)} />
            </label>
            <Field
              label="Order (lower wins)"
              value={String(draft.order)}
              onChange={(v) => set("order", parseInt(v, 10) || 0)}
              mono
            />
          </div>

          {missesCodex(draft.backend_scope) && (
            <p className="text-caption text-white/60">This rule doesn&apos;t apply to bots that run on Codex.</p>
          )}

          {/* ---- advanced ---- */}
          <div className="rounded-xl border border-white/10 bg-black/20">
            <button
              type="button"
              onClick={() => setAdvanced((v) => !v)}
              aria-expanded={advanced}
              className="flex min-h-11 w-full items-center gap-1.5 rounded-xl px-3 py-2 text-caption text-white/50 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300 sm:min-h-0"
            >
              {advanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              Advanced
            </button>
            {advanced && (
              <div className="space-y-3 border-t border-white/[0.06] px-3 py-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
                      Backend scope
                    </span>
                    <Select
                      value={draft.backend_scope}
                      onChange={(v) => set("backend_scope", v)}
                      options={opt(BACKENDS)}
                    />
                  </label>
                  <Field
                    label="Field (blank = default)"
                    value={draft.field}
                    onChange={(v) => set("field", v)}
                    placeholder={draft.scope === "shell" ? "command" : "*"}
                    mono
                  />
                  <Field
                    label="Category"
                    value={draft.category}
                    onChange={(v) => set("category", v)}
                    placeholder="filesystem"
                  />
                </div>
                <Field
                  label="Approval prompt (optional)"
                  value={draft.approval_prompt}
                  onChange={(v) => set("approval_prompt", v)}
                  placeholder="Approve running this command?"
                  rows={2}
                />
                {draft.scope === "operation" && (
                  <label className="flex items-center gap-2 text-caption text-white/55">
                    <input
                      type="checkbox"
                      checked={draft.rawPattern}
                      onChange={async (e) => {
                        const rawPattern = e.target.checked;
                        if (!rawPattern && !(await confirmAction({
                          title: "Convert to the checklist?",
                          description: "This replaces the matcher, pattern and field. An empty selection means all operations, including future ones.",
                          confirmLabel: "Convert rule",
                          tone: "warn",
                        }))) return;
                        onChange({ ...draft, rawPattern, ...(rawPattern ? {} : { field: "", slugs: [] }) });
                      }}
                    />
                    Write the pattern by hand instead of using the checklist
                  </label>
                )}
              </div>
            )}
          </div>
    </EditorDialog>
  );
}

const ACTION_OPTIONS: SelectOption<string>[] = [
  { value: "require_approval", label: "require_approval — ask me first" },
  { value: "allow", label: "allow — run without asking" },
  { value: "deny", label: "deny — block it outright" },
];

/** Checklist of catalog slugs, with the generated pattern shown, not hidden. */
function OperationPicker({
  draft,
  operations,
  generated,
  onToggle,
  onSet,
}: {
  draft: RuleDraft;
  operations: Operation[];
  generated: { matcher_type: string; pattern: string };
  onToggle: (slug: string) => void;
  onSet: <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => void;
}) {
  if (draft.rawPattern) {
    return (
      <div className="space-y-2">
        <Notice tone="warning" size="sm">
          Existing matcher, tool, field and pattern are preserved verbatim. Use Advanced to explicitly convert to a checklist; conversion changes semantics.
        </Notice>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
              Match by
            </span>
            <Select
              value={draft.matcher_type}
              onChange={(v) => onSet("matcher_type", v)}
              options={opt(MATCHER_TYPES)}
            />
          </label>
          <div className="sm:col-span-2">
            <Field
              label="Pattern"
              value={draft.pattern}
              onChange={(v) => onSet("pattern", v)}
              mono
            />
          </div>
        </div>
        <div className="font-mono text-caption text-white/30">
          subject shape: operation=&lt;slug&gt; args=&#123;…&#125;
        </div>
      </div>
    );
  }

  const all = draft.slugs.length === 0 || draft.slugs.length === operations.length;
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-caption uppercase tracking-wide text-white/35">Which operations?</span>
        <button
          type="button"
          onClick={() => onSet("slugs", [])}
          className={clsx(
            "rounded-lg px-2 py-0.5 text-caption",
            all ? "bg-sky-500/15 text-sky-300" : "border border-white/10 text-white/45 hover:text-white",
          )}
        >
          All operations
        </button>
        {!all && (
          <span className="text-caption text-white/35">{draft.slugs.length} selected</span>
        )}
      </div>
      <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-white/10 bg-black/20 p-2">
        {operations.length === 0 && (
          <div className="px-1 py-2 text-caption text-white/30">No operations in the catalog yet.</div>
        )}
        {operations.map((o) => (
          <label
            key={o.slug}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-white/[0.04]"
          >
            <input
              type="checkbox"
              checked={all || draft.slugs.includes(o.slug)}
              onChange={() => onToggle(o.slug)}
            />
            <span className="font-mono text-caption text-white/75">{o.slug}</span>
            <span className="truncate text-caption text-white/35">{o.title}</span>
            {!o.enabled && (
              <span className="ml-auto rounded bg-white/10 px-1 text-caption text-white/40">disabled</span>
            )}
          </label>
        ))}
      </div>
      <div className="mt-2 break-all font-mono text-caption text-white/30">
        stored as {generated.matcher_type}: {generated.pattern || "(matches every operation)"}
      </div>
      {all && (
        <p className="mt-1 text-caption text-white/40">
          A catch-all keeps covering operations added later. A ticked list does not.
        </p>
      )}
    </div>
  );
}

/**
 * Type a command, see what the whole rule set does with it — including which
 * rule wins, which is the part an operator cannot work out by reading a list
 * sorted by order number.
 */
function DraftPreview({ sample, shell, backend, tool, policies }: { sample: string; shell: boolean; backend: string; tool: string; policies: GatePolicy[] }) {
  let input: Record<string, unknown> = { command: sample };
  if (!shell && sample.trim()) {
    try {
      input = JSON.parse(sample);
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    } catch { return <p className="text-caption text-amber-300">Enter a JSON object to preview this tool.</p>; }
  }
  return <PolicyPreview enabled={!!sample.trim()} input={{ backend, tool_name: tool, tool_input: input, policies }} />;
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  mono,
  rows,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  rows?: number;
}) {
  const cls = clsx(
    "w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-body text-white placeholder:text-white/30 focus:border-white/25 focus:outline-none",
    mono && "font-mono text-caption",
  );
  return (
    <label className="block">
      <span className="mb-1 block text-caption font-medium uppercase tracking-wide text-white/40">
        {label}
      </span>
      {rows ? (
        <Textarea
          autoGrow
          minRows={rows}
          maxRows={rows * 2}
          className={cls}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
      ) : (
        <input
          className={cls}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
      )}
    </label>
  );
}
