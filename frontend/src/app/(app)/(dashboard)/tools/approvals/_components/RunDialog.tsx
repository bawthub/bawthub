import clsx from "clsx";
import { AlertTriangle, Loader2, Play, ShieldAlert, X } from "lucide-react";
import { useMemo, useState } from "react";

import { EditorDialog, Select } from "@/lib/ui";

import { parseNumberInput } from "../../_lib/numberInput";
import { BACKENDS, parseArgsSchema, RISK_COLOR, type Operation } from "../_lib/types";
import PolicyPreview from "./PolicyPreview";

/**
 * TASK-639 — operator run form, built from the operation's own args schema.
 *
 * This dialog posts to the verified-person `/api/chat/ops/run` route.
 * It does NOT raise another approval card — clicking Run IS the approval. The gate
 * shown here is what a *bot* calling `ops_run` would hit, which is exactly the
 * thing an operator needs to know while editing policy, so it stays visible.
 */
export default function RunDialog({
  operation,
  initialArgs,
  busy,
  error,
  blocked = false,
  onCancel,
  onRun,
}: {
  operation: Operation;
  /** Overrides schema defaults, e.g. a rollback prefilled from a deploy job. */
  initialArgs?: Record<string, unknown>;
  busy: boolean;
  error?: string | null;
  /** The server refused this run outright (an approval-card-only operation): no retry is offered. */
  blocked?: boolean;
  onCancel: () => void;
  onRun: (args: Record<string, unknown>) => void;
}) {
  const schema = useMemo(() => parseArgsSchema(operation.args_schema_json), [operation]);
  const props = schema.properties || {};
  const required = new Set(schema.required || []);

  const [args, setArgs] = useState<Record<string, unknown>>(() => {
    let defaults: Record<string, unknown>;
    try {
      defaults = operation.args_defaults_json ? JSON.parse(operation.args_defaults_json) : {};
    } catch {
      defaults = {};
    }
    return { ...defaults, ...initialArgs };
  });
  const [confirmText, setConfirmText] = useState("");

  const risky = operation.risk_level === "high" || operation.risk_level === "critical";
  const missing = [...required].filter((k) => {
    const v = args[k];
    return v === undefined || v === null || v === "";
  });
  // High-risk operations need the slug typed out. Muscle memory should not be
  // able to restart redis.
  const confirmed = !risky || confirmText.trim() === operation.slug;
  const canRun = missing.length === 0 && confirmed && !busy && !blocked;

  const [backend, setBackend] = useState("claude-code");

  const set = (k: string, v: unknown) => setArgs((prev) => ({ ...prev, [k]: v }));

  return (
    <EditorDialog
      label="Run operation"
      size="form"
      onClose={onCancel}
      closeDisabled={busy}
      bodyClassName="px-4 pb-5 sm:px-6"
      header={
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <Play className="mt-0.5 h-4 w-4 text-emerald-400" />
          <div className="min-w-0 flex-1">
            <div className="text-caption uppercase tracking-wide text-white/35">Run operation</div>
            <h3 className="break-words text-body font-semibold text-white">{operation.title || operation.slug}</h3>
            <p className="break-all font-mono text-caption text-white/40">{operation.slug}</p>
          </div>
          <span
            className={clsx(
              "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
              RISK_COLOR[operation.risk_level || "low"],
            )}
          >
            {operation.risk_level || "low"}
          </span>
          <button type="button" onClick={onCancel} disabled={busy} aria-label="Close run dialog" className="min-h-11 min-w-11 text-white/60 hover:text-white disabled:opacity-40">
            <X className="h-4 w-4" />
          </button>
        </div>
      }
      footer={
        <>
          {missing.length > 0 && (
            <span className="mr-auto min-w-0 max-w-full break-words text-caption text-white/40">
              missing: <span className="font-mono">{missing.join(", ")}</span>
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel} disabled={busy}
              className="min-h-11 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/60 hover:text-white disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canRun}
              onClick={() => onRun(args)}
              className={clsx(
                "flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-medium text-white",
                canRun ? "bg-emerald-600/85 hover:bg-emerald-600" : "cursor-not-allowed bg-white/10 text-white/35",
              )}
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : blocked ? <ShieldAlert className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {blocked ? "Needs an approval card" : error ? "Start a new run" : "Run now"}
            </button>
          </div>
        </>
      }
    >
        {operation.description && <p className="mt-4 whitespace-pre-wrap break-words text-body leading-relaxed text-white/75">{operation.description}</p>}

        {Object.keys(props).length > 0 && (
          <div className="mt-4 space-y-3">
            {Object.entries(props).map(([key, spec]) => (
              <div key={key}>
                <label className="mb-1 block text-caption font-medium text-white/60">
                  {key}
                  {required.has(key) && <span className="ml-1 text-amber-400">*</span>}
                  {spec.description && (
                    <span className="ml-2 font-normal text-white/35">{spec.description}</span>
                  )}
                </label>
                {spec.enum ? (
                  <Select
                    value={String(args[key] ?? "")}
                    onChange={(v) => set(key, v)}
                    options={[
                      { value: "", label: "— select —" },
                      ...spec.enum.map((v) => ({ value: v, label: v })),
                    ]}
                  />
                ) : spec.type === "boolean" ? (
                  <label className="flex items-center gap-2 text-caption text-white/70">
                    <input
                      type="checkbox"
                      checked={Boolean(args[key])}
                      onChange={(e) => set(key, e.target.checked)}
                    />
                    enabled
                  </label>
                ) : (
                  <input
                    type={spec.type === "integer" || spec.type === "number" ? "number" : "text"}
                    value={String(args[key] ?? "")}
                    onChange={(e) =>
                      set(
                        key,
                        spec.type === "integer" || spec.type === "number"
                          ? parseNumberInput(e.target.value)
                          : e.target.value,
                      )
                    }
                    className="w-full rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 font-mono text-caption text-white/85 outline-none focus:border-white/25"
                  />
                )}
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 rounded-lg border border-white/10 bg-black/25 p-2.5">
          <div className="mb-1.5 text-caption uppercase tracking-wide text-white/35">
            If a bot called this
          </div>
          <label className="mb-2 block text-caption text-white/60">Bot backend for preview
            <Select value={backend} onChange={setBackend} options={BACKENDS.filter((b) => b !== "*").map((value) => ({ value, label: value }))} />
          </label>
          <PolicyPreview input={{ backend, tool_name: "ops_run", tool_input: { operation: operation.slug, args } }} />
        </div>

        <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-2.5 text-caption text-amber-300/90">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {operation.executor_kind === "release"
              ? "Run authorizes the build and conditional production deployment of its verified image, with production identity verification, for the source and target frozen by the server at submission. A changed production baseline or scope is refused, not silently re-approved. Rollback is a separate action. No second approval is needed for this authorized scope."
              : "Run authorizes this selected job — no second approval card. Sign in as a verified person to run it."}
          </span>
        </div>

        {risky && (
          <div className="mt-3">
            <label className="mb-1 block text-caption text-white/60">
              Type <span className="font-mono text-white/80">{operation.slug}</span> to confirm
            </label>
            <input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 font-mono text-caption text-white/85 outline-none focus:border-white/25"
            />
          </div>
        )}

        {error && blocked && (
          <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/[0.08] p-2.5 text-caption text-amber-200/95">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {error && !blocked && <p role="alert" className="mt-3 break-words text-caption text-red-300">{error}</p>}
    </EditorDialog>
  );
}
