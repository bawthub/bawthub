import assert from "node:assert/strict";
import test from "node:test";

import { governedSlugs, resolveGate, type GatePolicy } from "../../_lib/approvalGate";
import {
  EMPTY_RULE,
  draftChanges,
  draftToBody,
  draftToPolicy,
  missesCodex,
  patternForSlugs,
  policyToDraft,
  scopeOf,
  toggleSlugIn,
  validateDraft,
  type RuleDraft,
} from "./ruleDraft";

const SLUGS = [
  "llm-bawt.restart-app",
  "llm-bawt.restart-bridge",
  "llm-bawt.restart-redis",
  "bawthub.rebuild-prod",
];

const draft = (over: Partial<RuleDraft>): RuleDraft => ({ ...EMPTY_RULE, ...over });

test("scopeOf reads the editor shape off the stored tool name", () => {
  assert.equal(scopeOf("Bash"), "shell");
  assert.equal(scopeOf("mcp__bawthub__ops_run"), "operation");
  assert.equal(scopeOf("ops_run"), "operation");
  assert.equal(scopeOf("*"), "shell");
});

test("a rule for every backend, or for codex, says it misses Codex bots", () => {
  for (const scope of ["*", "", "codex", " Codex "]) assert.equal(missesCodex(scope), true, scope);
  for (const scope of ["mcp", "claude-code", "direct"]) assert.equal(missesCodex(scope), false, scope);
});

test("operation policy drafts are rejected in favor of catalog approval", () => {
  assert.match(validateDraft(draft({ scope: "operation" }), SLUGS)!, /configured in the catalog/);
  assert.match(validateDraft(draft({ rawPattern: true, tool_name: "mcp__bawthub__ops_run" }), SLUGS)!, /configured in the catalog/);
  assert.equal(validateDraft(draft({ pattern: "sudo" }), SLUGS), null);
});

// The generated pattern is only trustworthy if the real evaluator agrees it
// selects exactly the ticked slugs — so assert through governedSlugs, not
// against the pattern string.
test("a single ticked slug governs exactly that slug", () => {
  const { matcher_type, pattern } = patternForSlugs(["llm-bawt.restart-bridge"], SLUGS);
  const p = policy({ matcher_type, pattern });
  assert.deepEqual(governedSlugs(p, SLUGS), ["llm-bawt.restart-bridge"]);
});

test("several ticked slugs govern exactly those slugs", () => {
  const picked = ["llm-bawt.restart-redis", "bawthub.rebuild-prod"];
  const { matcher_type, pattern } = patternForSlugs(picked, SLUGS);
  const p = policy({ matcher_type, pattern });
  assert.deepEqual(governedSlugs(p, SLUGS).sort(), [...picked].sort());
});

test("ticking everything becomes a catch-all, not a frozen list", () => {
  const { matcher_type, pattern } = patternForSlugs(SLUGS, SLUGS);
  assert.equal(matcher_type, "always");
  assert.equal(pattern, "");
  // …and it keeps covering an operation added after the rule was written.
  assert.deepEqual(governedSlugs(policy({ matcher_type, pattern }), [...SLUGS, "new.op"]).length, 5);
});

// A generated alternation must not leak regex metacharacters from the slug, and
// must not let a prefix match a longer sibling.
test("a generated pattern is anchored and escaped", () => {
  const { matcher_type, pattern } = patternForSlugs(["a.restart", "b.restart"], SLUGS);
  const p = policy({ matcher_type, pattern });
  assert.deepEqual(governedSlugs(p, ["a.restart", "b.restart", "a.restart-hard", "axrestart"]), [
    "a.restart",
    "b.restart",
  ]);
});

test("a single-slug prefix rule does not catch a longer sibling", () => {
  const { matcher_type, pattern } = patternForSlugs(["llm-bawt.restart-app"], SLUGS);
  const p = policy({ matcher_type, pattern });
  assert.deepEqual(governedSlugs(p, ["llm-bawt.restart-app", "llm-bawt.restart-app-hard"]), [
    "llm-bawt.restart-app",
  ]);
});

test("a stored rule round-trips through the editor unchanged", () => {
  const stored = policy(patternForSlugs(["llm-bawt.restart-redis"], SLUGS));
  const back = policyToDraft(stored);
  assert.equal(back.scope, "operation");
  assert.deepEqual(back.slugs, []);
  assert.equal(back.rawPattern, true);
  const rebuilt = draftToPolicy(back, SLUGS);
  assert.equal(rebuilt.matcher_type, stored.matcher_type);
  assert.equal(rebuilt.pattern, stored.pattern);
});

// The seeded rules predate the picker and use `prefix`. They cover exactly what
// a ticked checkbox covers, so they open in the guided editor rather than being
// dumped on the operator as a raw regex.
test("a legacy prefix rule stays raw even when current coverage fits the picker", () => {
  const stored = policy({ matcher_type: "prefix", pattern: "operation=llm-bawt.restart-bridge" });
  const back = policyToDraft(stored);
  assert.equal(back.rawPattern, true);
  assert.deepEqual(draftToPolicy(back, SLUGS), stored);
});

for (const over of [
  { enabled: false }, { field: "args", pattern: '(?i)"force":true', matcher_type: "regex" },
  { backend_scope: "codex", tool_name: "mcp__bawthub__ops_run" },
  { pattern: "operation=deleted.or.future", matcher_type: "prefix" },
  { pattern: "(?P<name>restart)", matcher_type: "regex" },
  { tool_name: "mcp__remote__Bash", pattern: "sudo", matcher_type: "contains" },
]) {
  test(`arbitrary existing rule round-trips verbatim: ${JSON.stringify(over)}`, () => {
    const stored = policy(over);
    const loaded = policyToDraft(stored);
    assert.deepEqual(draftToPolicy(loaded, SLUGS), stored);
    assert.deepEqual(draftToPolicy({ ...loaded, severity: "critical" }, [...SLUGS, "future.op"]), { ...stored, severity: "critical" });
  });
}

// A hand-written pattern the picker could not have produced must be preserved
// verbatim — silently rewriting an operator's rule on open would be worse than
// refusing to guide it.
test("a hand-written operation pattern is flagged and kept verbatim", () => {
  const stored = policy({
    matcher_type: "contains",
    pattern: 'restart-aux args={"service":"local-model-bridge"}',
  });
  const back = policyToDraft(stored);
  assert.equal(back.rawPattern, true);
  const rebuilt = draftToPolicy(back, SLUGS);
  assert.equal(rebuilt.pattern, stored.pattern);
  assert.equal(rebuilt.matcher_type, "contains");
});

test("a shell draft always targets a shell tool", () => {
  const body = draftToBody(draft({ scope: "shell", tool_name: "ops_run", pattern: "x" }), SLUGS);
  assert.equal(body.tool_name, "Bash");
  const kept = draftToBody(draft({ scope: "shell", tool_name: "Shell", pattern: "x" }), SLUGS);
  assert.equal(kept.tool_name, "Shell");
});

test("an operation draft always targets ops_run", () => {
  const body = draftToBody(draft({ scope: "operation", tool_name: "Bash", slugs: [] }), SLUGS);
  assert.equal(body.tool_name, "ops_run");
  assert.equal(body.matcher_type, "always");
});

test("the ticked rule actually decides the operation once saved", () => {
  const existing = [
    policy({ id: "catchall", matcher_type: "always", severity: "medium", order: 100 }),
  ];
  const d = draft({
    scope: "operation",
    slugs: ["llm-bawt.restart-redis"],
    severity: "critical",
    order: 5,
  });
  const simulated = [...existing, draftToPolicy(d, SLUGS)];
  assert.equal(resolveGate(simulated, "llm-bawt.restart-redis").severity, "critical");
  assert.equal(resolveGate(simulated, "llm-bawt.restart-app").policy?.id, "catchall");
});

test("validateDraft rejects what the API would accept and then fail on", () => {
  assert.match(
    validateDraft(draft({ scope: "shell", matcher_type: "regex", pattern: "" }), SLUGS) || "",
    /pattern is required/i,
  );
  // Neither JS-invalid Python syntax nor malformed regex is decided locally.
  for (const pattern of ["(?i)sudo", "(?P<name>sudo)", "(unclosed"]) {
    assert.equal(validateDraft(draft({ matcher_type: "regex", pattern }), SLUGS), null);
  }
  assert.match(validateDraft(draft({ scope: "operation", slugs: [] }), SLUGS)!, /configured in the catalog/);
  assert.equal(
    validateDraft(draft({ scope: "shell", matcher_type: "contains", pattern: "sudo" }), SLUGS),
    null,
  );
});

function policy(over: Partial<GatePolicy>): GatePolicy {
  return {
    id: "p",
    enabled: true,
    backend_scope: "*",
    tool_name: "ops_run",
    matcher_type: "always",
    pattern: "",
    field: "",
    action: "require_approval",
    severity: "medium",
    order: 100,
    ...over,
  };
}

test("unticking one slug in 'All' mode keeps every other slug, not only that one", () => {
  assert.deepEqual(toggleSlugIn([], "llm-bawt.restart-redis", SLUGS), [
    "llm-bawt.restart-app",
    "llm-bawt.restart-bridge",
    "bawthub.rebuild-prod",
  ]);
  assert.deepEqual(toggleSlugIn(["llm-bawt.restart-app"], "bawthub.rebuild-prod", SLUGS), [
    "llm-bawt.restart-app",
    "bawthub.rebuild-prod",
  ]);
  assert.deepEqual(toggleSlugIn(["llm-bawt.restart-app", "bawthub.rebuild-prod"], "llm-bawt.restart-app", SLUGS), [
    "bawthub.rebuild-prod",
  ]);
});

test("an edit sends only what changed, so another window's change survives", () => {
  const loaded = draft({ id: "r1", rawPattern: true, pattern: "rm", category: "files", approval_prompt: "Sure?" });
  assert.deepEqual(draftChanges({ ...loaded }, loaded, SLUGS), {});
  assert.deepEqual(draftChanges({ ...loaded, order: 5 }, loaded, SLUGS), { order: 5 });
  // Emptied texts are cleared, not left out.
  assert.deepEqual(draftChanges({ ...loaded, category: "", approval_prompt: "" }, loaded, SLUGS), {
    category: null, approval_prompt: null,
  });
  // A pattern never lands under a matcher somebody else picked.
  assert.deepEqual(draftChanges({ ...loaded, pattern: "rm -rf" }, loaded, SLUGS), { matcher_type: "regex", pattern: "rm -rf" });
});
