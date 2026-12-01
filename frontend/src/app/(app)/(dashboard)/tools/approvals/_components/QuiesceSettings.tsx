import { Textarea } from "@/lib/ui";

import { parseNumberInput } from "../../_lib/numberInput";
import type { Draft } from "./OperationEditor";

/**
 * TASK-1233 — the operation's quiesce settings, edited with the rest of the
 * row (one PATCH, one revision). The server validates them together:
 * docker-only, the timeout range, and every scope form.
 *
 * Scope is a JSON object or empty (= every agent bot):
 * {"all_agents": true} · {"backends": [...]} · {"bots": [...]} ·
 * {"backend_from_arg": "<required string enum arg>", "map": {<value>: <backend>}}
 */
export default function QuiesceSettings({
  draft,
  inputCls,
  onChange,
  onScopeError,
}: {
  draft: Draft;
  inputCls: string;
  onChange: (patch: Partial<Draft>) => void;
  onScopeError: (error: string | null) => void;
}) {
  const scope = draft.quiesce_scope_json ?? "";

  const setScope = (value: string) => {
    onChange({ quiesce_scope_json: value.trim() ? value : null });
    if (!value.trim()) return onScopeError(null);
    try {
      const parsed = JSON.parse(value);
      onScopeError(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? null : "quiesce_scope_json: must be a JSON object");
    } catch (e) {
      onScopeError(`quiesce_scope_json: ${e instanceof Error ? e.message : "invalid JSON"}`);
    }
  };

  return (
    <>
      <label className="flex items-start gap-2 text-caption text-white/70">
        <input
          type="checkbox"
          checked={!!draft.quiesce_enabled}
          onChange={(e) => onChange({ quiesce_enabled: e.target.checked })}
          className="mt-0.5 accent-amber-500"
        />
        <span>
          <span className="font-mono text-caption text-white/80">quiesce_enabled</span>
          <span className="ml-2 text-white/40">
            hold the scope&apos;s agent turns and wait for them to drain before the action runs (docker only)
          </span>
        </span>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="mb-1 block text-caption font-medium text-white/60">
            quiesce_timeout_seconds
            <span className="ml-2 font-normal text-white/30">fail if not drained in time</span>
          </label>
          <input
            type="number"
            min={1}
            value={draft.quiesce_timeout_seconds ?? ""}
            onChange={(e) => onChange({ quiesce_timeout_seconds: parseNumberInput(e.target.value) })}
            className={inputCls}
          />
        </div>
      </div>
      <div>
        <label className="mb-1 block text-caption font-medium text-white/60">
          quiesce_scope_json
          <span className="ml-2 font-normal text-white/30">empty = every agent bot</span>
        </label>
        <Textarea
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          rows={3}
          placeholder='{"backend_from_arg": "bridge", "map": {"claude-code-bridge": "claude-code"}}'
          className="font-mono text-caption"
        />
      </div>
    </>
  );
}
