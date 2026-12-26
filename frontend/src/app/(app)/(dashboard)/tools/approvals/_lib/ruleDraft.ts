/**
 * TASK-859 — the shape behind guided rule creation.
 *
 * A rule is one row in one table, but an operator is thinking about one of two
 * concrete things: "protect this kind of shell command" or "make this
 * catalogued operation ask me first." Those need different inputs — a regex vs
 * a checklist of slugs — so the editor picks a scope and generates the stored
 * pattern from it. Everything here is pure so the generated pattern can be
 * round-tripped through the real evaluator in tests.
 */

import type { GatePolicy } from "../../_lib/gatePolicy";

// Operation scope is retained only to inspect/delete legacy policy rows.
export type RuleScope = "shell" | "operation";

export type RuleDraft = {
  id?: string;
  scope: RuleScope;
  enabled: boolean;
  backend_scope: string;
  tool_name: string;
  matcher_type: string;
  pattern: string;
  field: string;
  action: string;
  severity: string;
  category: string;
  approval_prompt: string;
  order: number;
  /** Operation scope only: the slugs the operator ticked. */
  slugs: string[];
  /** Operation scope only: hand-edit the pattern instead of using the picker. */
  rawPattern: boolean;
};

export const EMPTY_RULE: RuleDraft = {
  scope: "shell",
  enabled: true,
  backend_scope: "*",
  tool_name: "Bash",
  matcher_type: "regex",
  pattern: "",
  field: "",
  action: "require_approval",
  severity: "high",
  category: "",
  approval_prompt: "",
  order: 100,
  slugs: [],
  rawPattern: false,
};

const SHELL_TOOLS = new Set(["Bash", "BashOutput", "Shell"]);

/** Which editor shape fits an existing row? Derived, never stored. */
export function scopeOf(toolName: string): RuleScope {
  const tail = (toolName || "").split("__").pop() || "";
  if (tail === "ops_run") return "operation";
  // Shell names and the "*" wildcard (which covers shell tools) list with
  // shell rules; the row opens raw, so "*" is preserved verbatim.
  return "shell";
}

/** Codex bots never ask the approval gate, so a rule reaching for them does nothing there. */
export function missesCodex(backendScope: string): boolean {
  return ["*", "codex"].includes((backendScope || "*").trim().toLowerCase());
}

/** Escape a slug for literal use inside a generated regex. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Turn a set of ticked slugs into the stored matcher + pattern.
 *
 * - nothing ticked, or every slug ticked → `always` (and it keeps covering
 *   operations added later, which is the point of a catch-all);
 * - otherwise an anchored alternation, even for a single slug.
 *
 * The closing `[ ]` is load-bearing, not decoration. The subject is
 * `operation=<slug> args=…`, so without it a rule for `foo.restart` would also
 * gate a future `foo.restart-hard` — a plain prefix cannot tell them apart. It
 * is written as a character class rather than a literal space so the boundary
 * is visible in the pattern the operator reads back.
 */
export function patternForSlugs(
  slugs: string[],
  allSlugs: string[],
): { matcher_type: string; pattern: string } {
  const picked = slugs.filter((s) => !!s);
  if (picked.length === 0 || (allSlugs.length > 0 && picked.length === allSlugs.length)) {
    return { matcher_type: "always", pattern: "" };
  }
  const alt = [...picked].sort().map(escapeRegex).join("|");
  return { matcher_type: "regex", pattern: `^operation=(?:${alt})[ ]` };
}

/** A draft, projected into the row shape the evaluator understands. */
export function draftToPolicy(draft: RuleDraft, allSlugs: string[]): GatePolicy {
  const generated =
    draft.scope === "operation" && !draft.rawPattern
      ? patternForSlugs(draft.slugs, allSlugs)
      : { matcher_type: draft.matcher_type, pattern: draft.pattern };
  return {
    id: draft.id || "(unsaved)",
    enabled: draft.enabled,
    backend_scope: draft.rawPattern ? draft.backend_scope : draft.backend_scope || "*",
    tool_name: toolNameFor(draft),
    matcher_type: generated.matcher_type,
    pattern: generated.pattern,
    field: draft.field,
    action: draft.action,
    severity: draft.severity,
    order: draft.order,
  };
}

/** The tool a draft targets — fixed by scope except in the escape hatch. */
export function toolNameFor(draft: RuleDraft): string {
  // Existing rows retain even namespaced tool names until explicit conversion.
  if (draft.rawPattern) return draft.tool_name;
  if (draft.scope === "operation") return "ops_run";
  return SHELL_TOOLS.has(draft.tool_name) ? draft.tool_name : "Bash";
}

/** The POST/PATCH body for a draft. */
export function draftToBody(draft: RuleDraft, allSlugs: string[]): Record<string, unknown> {
  const p = draftToPolicy(draft, allSlugs);
  return {
    enabled: p.enabled,
    backend_scope: p.backend_scope,
    tool_name: p.tool_name,
    matcher_type: p.matcher_type,
    pattern: p.pattern,
    field: p.field,
    action: p.action,
    severity: p.severity,
    category: draft.category || null,
    approval_prompt: draft.approval_prompt || null,
    order: p.order,
  };
}

/**
 * The PATCH body for an edit: only what changed since the row was loaded, so
 * a change made in another window (the on/off switch, say) survives it. The
 * matcher and its pattern only mean something together, so they go as a pair.
 */
export function draftChanges(draft: RuleDraft, loaded: RuleDraft, allSlugs: string[]): Record<string, unknown> {
  const body = draftToBody(draft, allSlugs);
  const before = draftToBody(loaded, allSlugs);
  const changed = Object.fromEntries(Object.entries(body).filter(([key, value]) => value !== before[key]));
  if ("matcher_type" in changed || "pattern" in changed) {
    changed.matcher_type = body.matcher_type;
    changed.pattern = body.pattern;
  }
  return changed;
}

/**
 * Load a stored row into the editor.
 *
 * Every existing rule starts raw, including picker-generated rules. Finite
 * catalog coverage never establishes semantic equivalence; only an explicit
 * operator conversion may generate a new matcher.
 */
export function policyToDraft(policy: GatePolicy & { category?: string | null; approval_prompt?: string | null }): RuleDraft {
  const scope = scopeOf(policy.tool_name);
  // Current catalog coverage cannot prove equivalent semantics (future slugs,
  // args, disabled rules, Python regex and field overrides all invalidate it),
  // so this deliberately takes no catalog: never infer a conversion from it.
  const slugs: string[] = [];
  return {
    id: policy.id,
    scope,
    enabled: policy.enabled,
    backend_scope: policy.backend_scope,
    tool_name: policy.tool_name,
    matcher_type: policy.matcher_type,
    pattern: policy.pattern,
    field: policy.field || "",
    action: policy.action,
    severity: policy.severity,
    category: policy.category ?? "",
    approval_prompt: policy.approval_prompt ?? "",
    order: policy.order,
    slugs,
    rawPattern: true,
  };
}

/** Validation the API would otherwise accept and then fail on at match time. */
export function validateDraft(draft: RuleDraft, allSlugs: string[]): string | null {
  if (draft.scope === "operation" || draft.tool_name.split("__").pop() === "ops_run") {
    return "Operation approval is configured in the catalog. This legacy rule can be deleted, not saved.";
  }
  const p = draftToPolicy(draft, allSlugs);
  if (p.matcher_type !== "always" && !p.pattern.trim()) {
    return "A pattern is required unless the matcher is 'always'.";
  }
  // Python regex syntax is validated by the server on save, not by JS.
  return null;
}

/**
 * Tick/untick one slug in the operation checklist. An empty list means "all
 * operations", so unticking from that state must yield "all except slug" —
 * appending it would silently flip the rule to "only slug".
 */
export function toggleSlugIn(slugs: string[], slug: string, allSlugs: string[]): string[] {
  if (slugs.length === 0) return allSlugs.filter((s) => s !== slug);
  return slugs.includes(slug) ? slugs.filter((s) => s !== slug) : [...slugs, slug];
}
