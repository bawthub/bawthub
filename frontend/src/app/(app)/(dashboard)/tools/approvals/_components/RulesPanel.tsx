import clsx from "clsx";
import { Plus, RefreshCw, Sprout, Terminal, Zap } from "lucide-react";

import { missesCodex, scopeOf, type RuleScope } from "../_lib/ruleDraft";
import { ACTION_COLOR, SEV_COLOR, type Policy } from "@/lib/opsApi";

const GROUPS: { key: RuleScope; label: string; blurb: string; icon: typeof Terminal }[] = [
  {
    key: "shell",
    label: "Shell commands",
    blurb: "Matched against the command text a bot wants to run.",
    icon: Terminal,
  },
  {
    key: "operation",
    label: "Operations",
    blurb: "Matched against operation=<slug> args=… from the catalog.",
    icon: Zap,
  },
];

/**
 * TASK-859 — every rule in one list, grouped by what it protects.
 *
 * Shell regexes and operation gates were previously on different pages, which
 * made them look like different features. They are one table, evaluated by one
 * function, in one order — so they are shown as one ordered list, and each row
 * says what it currently covers rather than making the operator simulate it.
 */
export default function RulesPanel({
  policies,
  loading,
  onNew,
  onEdit,
  onToggle,
  onReload,
  onSeed,
}: {
  policies: Policy[];
  loading: boolean;
  onNew: (scope: RuleScope) => void;
  onEdit: (policy: Policy) => void;
  onToggle: (policy: Policy) => void;
  onReload: () => void;
  onSeed: () => void;
}) {
  const grouped = GROUPS.map((g) => ({
    ...g,
    rules: policies
      .filter((p) => scopeOf(p.tool_name) === g.key)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
  }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {GROUPS.map((g) => {
          const Icon = g.icon;
          return (
            <button
              key={g.key}
              type="button"
              onClick={() => onNew(g.key)}
              className="flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-caption font-medium text-white hover:bg-white/15"
            >
              <Plus className="h-3 w-3" />
              <Icon className="h-3 w-3 opacity-70" />
              {g.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onReload}
          disabled={loading}
          className="ml-auto rounded-lg border border-white/10 p-1.5 text-white/50 hover:text-white disabled:opacity-40"
          title="Reload"
        >
          <RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />
        </button>
        <button
          type="button"
          onClick={onSeed}
          className="flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-caption text-white/60 hover:text-white"
          title="Insert any canonical default rules that are missing. Never overwrites your edits."
        >
          <Sprout className="h-3.5 w-3.5" /> Seed defaults
        </button>
      </div>

      {policies.some((p) => missesCodex(p.backend_scope)) && (
        <p className="px-1 text-caption text-white/60">
          These rules don&apos;t apply to bots that run on Codex.
        </p>
      )}

      {grouped.map((g) => (
        <div key={g.key} className="rounded-2xl border border-white/10 bg-black/20 p-3">
          <div className="mb-2 flex items-center gap-2">
            <g.icon className="h-3.5 w-3.5 text-white/40" />
            <h3 className="text-caption font-semibold text-white/85">{g.label}</h3>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-caption text-white/50">
              {g.rules.length}
            </span>
            <span className="truncate text-caption text-white/30">{g.blurb}</span>
          </div>
          {g.rules.length === 0 ? (
            <div className="px-1 py-3 text-caption text-white/30">
              No rules in this group. Wildcard rules in another group or server defaults may still apply.
            </div>
          ) : (
            <div className="space-y-1.5">
              {g.rules.map((p) => (
                <RuleRow
                  key={p.id}
                  policy={p}
                  onEdit={() => onEdit(p)}
                  onToggle={() => onToggle(p)}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function RuleRow({
  policy,
  onEdit,
  onToggle,
}: {
  policy: Policy;
  onEdit: () => void;
  onToggle: () => void;
}) {
  const isOps = scopeOf(policy.tool_name) === "operation";
  return (
    <div
      className={clsx(
        "flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2",
        policy.enabled
          ? "border-white/10 bg-white/[0.03]"
          : "border-white/[0.06] bg-black/20 opacity-60",
      )}
    >
      <span className="w-9 shrink-0 text-right text-caption tabular-nums text-white/30">
        #{policy.order}
      </span>
      <span
        className={clsx(
          "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
          ACTION_COLOR[policy.action],
        )}
      >
        {policy.action === "require_approval" ? "asks" : policy.action}
      </span>
      <span
        className={clsx(
          "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
          SEV_COLOR[policy.severity],
        )}
      >
        {policy.severity}
      </span>
      <button
        type="button"
        onClick={onEdit}
        className="min-w-0 flex-1 truncate text-left font-mono text-caption text-white/75 hover:text-white"
        title={policy.pattern || "(matches everything)"}
      >
        {policy.matcher_type === "always" ? "everything" : policy.pattern}
      </button>
      {policy.backend_scope && policy.backend_scope !== "*" && (
        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-caption text-white/45">
          {policy.backend_scope}
        </span>
      )}
      {isOps && <span className="text-caption text-white/60">Use Edit to preview server matching</span>}
      <label className="flex shrink-0 items-center gap-1 text-caption text-white/40">
        <input type="checkbox" checked={policy.enabled} onChange={onToggle} />
        on
      </label>
    </div>
  );
}
