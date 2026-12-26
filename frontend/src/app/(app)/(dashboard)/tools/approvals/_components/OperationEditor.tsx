import clsx from "clsx";
import { Loader2, Save, X } from "lucide-react";
import { useState } from "react";

import { EditorDialog, Select, Textarea } from "@/lib/ui";

import { parseNumberInput } from "../../_lib/numberInput";
import type { Operation } from "@/lib/opsApi";
import QuiesceSettings from "./QuiesceSettings";
import RevisionsPanel from "./RevisionsPanel";

export type Draft = Partial<Operation> & { slug: string };

const EXECUTORS = ["docker"];
const RISKS = ["low", "medium", "high", "critical"];

/**
 * TASK-639 — full CRUD form for a catalog operation.
 *
 * The command script lives in the DB and is authored here, by the operator.
 * Agents never supply shell — they name a slug and pass schema-validated args —
 * so this form is the only place the executable text can change.
 */
export default function OperationEditor({
  draft,
  saveError,
  isNew,
  saving,
  onChange,
  onCancel,
  onSave,
}: {
  draft: Draft;
  saveError?: string | null;
  isNew: boolean;
  saving: boolean;
  onChange: (next: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...draft, [k]: v });

  // The server rejects malformed catalog JSON at save; checking it here just
  // shows the error inline while typing instead of after the round trip.
  const validateJson = (key: "args_schema_json" | "args_defaults_json", value: string) => {
    set(key, value);
    if (!value.trim()) {
      setJsonError(null);
      return;
    }
    try {
      JSON.parse(value);
      setJsonError(null);
    } catch (e) {
      setJsonError(`${key}: ${e instanceof Error ? e.message : "invalid JSON"}`);
    }
  };

  const canSave = !!draft.slug?.trim() && (draft.executor_kind || "docker") === "docker" && !jsonError && !scopeError && !saving;

  return (
    <EditorDialog
      label={isNew ? "New operation" : `Edit ${draft.slug}`}
      onClose={onCancel}
      closeDisabled={saving}
      bodyClassName="px-4 pb-5 sm:px-6"
      header={
        <>
          <h3 className="text-reading font-semibold text-white">{isNew ? "New operation" : `Edit ${draft.slug}`}</h3>
          <button type="button" onClick={onCancel} disabled={saving} aria-label="Close without saving" className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center text-white/50 hover:text-white disabled:opacity-40">
            <X className="h-4 w-4" />
          </button>
        </>
      }
      footer={
        <>
          {saveError && <p role="alert" className="w-full text-caption text-red-300">Not saved: {saveError}</p>}
          {(jsonError || scopeError) && (
            <span className="mr-auto truncate text-caption text-red-400">{jsonError || scopeError}</span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="min-h-11 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/60 hover:text-white disabled:opacity-40 sm:min-h-0"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={onSave}
              className={clsx(
                "flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-medium text-white sm:min-h-0",
                canSave ? "bg-sky-600/85 hover:bg-sky-600" : "cursor-not-allowed bg-white/10 text-white/35",
              )}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {isNew ? "Create" : "Save"}
            </button>
          </div>
        </>
      }
    >
        {!isNew && <RevisionsPanel kind="operation" id={draft.slug} />}
        <Section title="Identity">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="slug" hint="stable id agents call — cannot be changed later">
              <input
                value={draft.slug || ""}
                disabled={!isNew}
                onChange={(e) => set("slug", e.target.value)}
                placeholder="namespace.action — e.g. myapp.restart"
                className={clsx(inputCls, !isNew && "cursor-not-allowed opacity-50")}
              />
            </Field>
            <Field label="title">
              <input value={draft.title || ""} onChange={(e) => set("title", e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="description" hint="shown to agents in ops_list_operations">
            <Textarea
              value={draft.description || ""}
              onChange={(e) => set("description", e.target.value)}
              rows={4}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="risk_level">
              <Select
                value={draft.risk_level || "low"}
                onChange={(v) => set("risk_level", v)}
                options={RISKS.map((r) => ({ value: r, label: r }))}
              />
            </Field>
            <Field label="category">
              <input
                value={draft.category || ""}
                onChange={(e) => set("category", e.target.value)}
                placeholder="restart"
                className={inputCls}
              />
            </Field>
          </div>
        </Section>

        <Section title="Invocation approval">
          <label className="flex min-h-11 items-center gap-3 text-reading text-white/85">
            <input
              type="checkbox"
              checked={draft.approval_required !== false}
              onChange={(e) => set("approval_required", e.target.checked)}
              className="accent-sky-500"
            />
            Require approval when invoked
          </label>
          <p className="text-caption text-white/60">
            This catalog setting controls approval, independently of risk level. Target safety checks still apply when approval is off.
          </p>
          <label className="block text-caption text-white/70">
            <span className="mb-1 block">Approval prompt</span>
            <Textarea
              value={draft.approval_prompt_prefix || ""}
              onChange={(e) => set("approval_prompt_prefix", e.target.value)}
              rows={4}
              placeholder="Run this operator-configured operation?"
            />
          </label>
          <p className="text-caption text-white/60">
            Blank uses the default question. Ops adds the frozen target and execution details to the card.
          </p>
        </Section>

        <Section title="Execution">
          <p className="text-caption text-amber-300">Only Docker execution is supported. Host, user and working-directory metadata below are retained for history but are not applied by this executor. Scripts must use the supported Docker command grammar.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="executor_kind">
              <Select
                value={draft.executor_kind || "docker"}
                onChange={(v) => set("executor_kind", v)}
                options={[...EXECUTORS, ...(draft.executor_kind && draft.executor_kind !== "docker" ? [draft.executor_kind] : [])].map((r) => ({ value: r, label: r === "docker" ? r : `${r} (unsupported)` }))}
              />
            </Field>
            <Field label="target_host" hint="unsupported metadata (not applied)">
              <input value={draft.target_host || ""} disabled readOnly className={inputCls} />
            </Field>
            <Field label="run_as_user">
              <input value={draft.run_as_user || ""} disabled readOnly className={inputCls} />
            </Field>
            <Field label="working_directory">
              <input value={draft.working_directory || ""} disabled readOnly className={inputCls} />
            </Field>
          </div>
          <Field label="command_script" hint={'a JSON action, for example {"action": "restart", "service": "app"}'}>
            <Textarea
              value={draft.command_script || ""}
              onChange={(e) => set("command_script", e.target.value)}
              rows={12}
              className="font-mono text-caption"
            />
          </Field>
        </Section>

        <Section title="Arguments">
          <div className="grid gap-3 lg:grid-cols-2">
            <Field label="args_schema_json" hint="JSON Schema — unknown args are rejected before the script runs">
              <Textarea
                value={draft.args_schema_json || ""}
                onChange={(e) => validateJson("args_schema_json", e.target.value)}
                rows={10}
                className="font-mono text-caption"
              />
            </Field>
            <Field label="args_defaults_json">
              <Textarea
                value={draft.args_defaults_json || ""}
                onChange={(e) => validateJson("args_defaults_json", e.target.value)}
                rows={10}
                className="font-mono text-caption"
              />
            </Field>
          </div>
        </Section>

        <Section title="Limits">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Field label="timeout_seconds">
              <NumberInput value={draft.timeout_seconds} onChange={(v) => set("timeout_seconds", v)} />
            </Field>
            <Field label="start_delay_seconds" hint="grace period so a reply can finish streaming">
              <NumberInput value={draft.start_delay_seconds} onChange={(v) => set("start_delay_seconds", v)} />
            </Field>
            <Field label="max_output_bytes">
              <NumberInput value={draft.max_output_bytes} onChange={(v) => set("max_output_bytes", v)} />
            </Field>
            <Field label="max_concurrent">
              <NumberInput value={draft.max_concurrent ?? undefined} onChange={(v) => set("max_concurrent", v ?? null)} />
            </Field>
          </div>
        </Section>

        <Section title="Notifications">
          <label className="flex min-h-11 items-start gap-2 text-caption text-white/70 sm:min-h-0">
            <input
              type="checkbox"
              checked={!!draft.notify_bell}
              onChange={(e) => set("notify_bell", e.target.checked)}
              className="mt-0.5 accent-sky-500"
            />
            <span>
              <span className="font-mono text-caption text-white/80">notify_bell</span>
              <span className="ml-2 text-white/40">
                put a bell entry when each job starts and when it finishes (applies to jobs submitted after saving)
              </span>
            </span>
          </label>
        </Section>

        <Section title="Quiesce">
          <QuiesceSettings
            draft={draft}
            inputCls={inputCls}
            onChange={(patch) => onChange({ ...draft, ...patch })}
            onScopeError={setScopeError}
          />
        </Section>
    </EditorDialog>
  );
}

const inputCls =
  "w-full rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 font-mono text-caption text-white/85 outline-none focus:border-white/25";

function NumberInput({ value, onChange }: { value: number | undefined; onChange: (v: number | undefined) => void }) {
  return (
    <input
      type="number"
      value={value ?? ""}
      onChange={(e) => onChange(parseNumberInput(e.target.value))}
      className={inputCls}
    />
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="mb-2 text-caption uppercase tracking-wide text-white/35">{title}</div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1 block text-caption font-medium text-white/60">
        {label}
        {hint && <span className="ml-2 font-normal text-white/30">{hint}</span>}
      </label>
      {children}
    </div>
  );
}
