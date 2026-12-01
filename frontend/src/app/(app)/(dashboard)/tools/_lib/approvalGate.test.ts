import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  appliesTo,
  applicablePolicies,
  deriveSubject,
  evaluateGate,
  governedSlugs,
  matchableSubject,
  matchesSubject,
  opsRunSubject,
  stripInertHeredocBodies,
  relatedPolicies,
  resolveGate,
  resolveShellGate,
  type GatePolicy,
} from "./approvalGate";

const policy = (over: Partial<GatePolicy>): GatePolicy => ({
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
});

// The subject format is a contract with the server — a drift here silently
// breaks every prefix policy, so pin the exact bytes.
test("opsRunSubject matches the server's canonical shape", () => {
  assert.equal(opsRunSubject("llm-bawt.restart-aux"), "operation=llm-bawt.restart-aux args={}");
  assert.equal(
    opsRunSubject("llm-bawt.restart-aux", { service: "crawl4ai" }),
    'operation=llm-bawt.restart-aux args={"service":"crawl4ai"}',
  );
});

test("opsRunSubject sorts arg keys so the subject is stable", () => {
  assert.equal(opsRunSubject("x", { b: 2, a: 1 }), 'operation=x args={"a":1,"b":2}');
});

test("matchesSubject implements each matcher type", () => {
  const s = "operation=llm-bawt.restart-bridge args={}";
  assert.equal(matchesSubject(policy({ matcher_type: "always" }), s), true);
  assert.equal(matchesSubject(policy({ matcher_type: "exact", pattern: s }), s), true);
  assert.equal(
    matchesSubject(policy({ matcher_type: "prefix", pattern: "operation=llm-bawt.restart-bridge" }), s),
    true,
  );
  assert.equal(matchesSubject(policy({ matcher_type: "contains", pattern: "restart-bridge" }), s), true);
  assert.equal(matchesSubject(policy({ matcher_type: "glob", pattern: "*restart-bridge*" }), s), true);
  assert.equal(matchesSubject(policy({ matcher_type: "regex", pattern: "restart-(bridge|redis)" }), s), true);
  assert.equal(matchesSubject(policy({ matcher_type: "prefix", pattern: "operation=other" }), s), false);
});

test("a malformed regex never matches instead of throwing", () => {
  const p = policy({ matcher_type: "regex", pattern: "(unclosed" });
  assert.doesNotThrow(() => matchesSubject(p, "anything"));
  assert.equal(matchesSubject(p, "anything"), false);
});

test("an unknown matcher type degrades to exact, mirroring MatcherType.coerce", () => {
  const s = "operation=a args={}";
  assert.equal(matchesSubject(policy({ matcher_type: "wat", pattern: s }), s), true);
  assert.equal(matchesSubject(policy({ matcher_type: "wat", pattern: "nope" }), s), false);
});

// ---------------------------------------------------------------------------
// derive_subject — the per-tool default field is what lets one evaluator answer
// for both shell commands and catalogued operations.
// ---------------------------------------------------------------------------

test("deriveSubject uses the command field for shell tools", () => {
  assert.equal(deriveSubject("Bash", { command: "shred -f /tmp/x", description: "nope" }, ""), "shred -f /tmp/x");
  assert.equal(deriveSubject("mcp__x__Bash", { command: "ls" }, ""), "ls");
});

test("deriveSubject serializes the whole input for an unknown tool", () => {
  // Python's json.dumps default separators are ", " / ": " — not compact.
  assert.equal(deriveSubject("Write", { b: 2, a: "x" }, ""), '{"a": "x", "b": 2}');
});

test("deriveSubject honours an explicit field, and blanks a missing one", () => {
  assert.equal(deriveSubject("Bash", { command: "ls", description: "list" }, "description"), "list");
  assert.equal(deriveSubject("Bash", { command: "ls" }, "nonexistent"), "");
});

test("deriveSubject builds the ops_run subject from operation + args", () => {
  assert.equal(
    deriveSubject("mcp__bawthub__ops_run", { operation: "a.b", args: { z: 1, a: 2 } }, ""),
    'operation=a.b args={"a":2,"z":1}',
  );
});

// ---------------------------------------------------------------------------
// applies_to
// ---------------------------------------------------------------------------

test("appliesTo matches on the tool tail and respects backend scope", () => {
  const p = policy({ tool_name: "Bash", backend_scope: "codex" });
  assert.equal(appliesTo(p, "codex", "mcp__srv__Bash"), true);
  assert.equal(appliesTo(p, "claude-code", "Bash"), false);
  assert.equal(appliesTo(policy({ tool_name: "*" }), "anything", "Whatever"), true);
  assert.equal(appliesTo(policy({ enabled: false, tool_name: "*" }), "x", "Bash"), false);
});

// ---------------------------------------------------------------------------
// evaluate — ordering and the two very different fall-throughs
// ---------------------------------------------------------------------------

test("resolveGate picks the lowest order among several matches", () => {
  const policies = [
    policy({ id: "catchall", matcher_type: "always", severity: "medium", order: 100 }),
    policy({
      id: "bridge",
      matcher_type: "prefix",
      pattern: "operation=llm-bawt.restart-bridge",
      severity: "high",
      order: 5,
    }),
  ];
  const v = resolveGate(policies, "llm-bawt.restart-bridge");
  assert.equal(v.policy?.id, "bridge");
  assert.equal(v.severity, "high");
  assert.equal(v.source, "policy");
});

test("resolveGate falls through to the catch-all for an unnamed operation", () => {
  const policies = [
    policy({ id: "catchall", matcher_type: "always", severity: "medium", order: 100 }),
    policy({ id: "bridge", matcher_type: "prefix", pattern: "operation=llm-bawt.restart-bridge", order: 5 }),
  ];
  assert.equal(resolveGate(policies, "bawthub.restart-frontend").policy?.id, "catchall");
});

// TASK-859 — the correction. ops_run is in the server's _FAIL_CLOSED_TOOLS, so
// "no policy matched" means it STILL asks. The previous UI called this ungated
// and was telling the operator the exact opposite of the truth.
test("an unmatched ops_run call fails closed, not open", () => {
  const v = resolveGate([policy({ matcher_type: "prefix", pattern: "operation=other", order: 1 })], "mine");
  assert.equal(v.action, "require_approval");
  assert.equal(v.severity, "high");
  assert.equal(v.policy, null);
  assert.equal(v.source, "fail_closed");
});

test("an unmatched shell command is genuinely ungated", () => {
  const v = resolveShellGate(
    [policy({ tool_name: "Bash", matcher_type: "contains", pattern: "shred" })],
    "ls -la",
  );
  assert.equal(v.action, "ungated");
  assert.equal(v.source, "default_allow");
  assert.equal(v.subject, "ls -la");
});

test("a shell rule gates the command it names", () => {
  const policies = [
    policy({
      id: "svc",
      tool_name: "Bash",
      matcher_type: "regex",
      pattern: "\\bsystemctl\\b",
      severity: "high",
      order: 70,
    }),
    policy({ id: "catchall", tool_name: "ops_run", matcher_type: "always", order: 100 }),
  ];
  const v = resolveShellGate(policies, "systemctl restart nginx");
  assert.equal(v.policy?.id, "svc");
  assert.equal(v.action, "require_approval");
  // …and the ops_run catch-all does not leak onto shell calls.
  assert.equal(resolveShellGate(policies, "echo hi").action, "ungated");
});

test("a disabled or wrong-tool policy is not consulted", () => {
  const policies = [
    policy({ id: "off", enabled: false, matcher_type: "always", order: 1 }),
    policy({ id: "bash", tool_name: "Bash", matcher_type: "always", order: 2 }),
  ];
  assert.equal(resolveGate(policies, "anything").source, "fail_closed");
});

// The server derives the subject per-policy from that policy's own field, so a
// field-retargeted rule is evaluated, not skipped.
test("a field-retargeted policy is evaluated against that field", () => {
  const policies = [
    policy({ id: "f", field: "operation", matcher_type: "exact", pattern: "llm-bawt.restart-app", order: 1 }),
  ];
  assert.equal(resolveGate(policies, "llm-bawt.restart-app").policy?.id, "f");
  assert.equal(resolveGate(policies, "other.op").source, "fail_closed");
});

test("relatedPolicies surfaces narrower args-specific rules", () => {
  const policies = [
    policy({ id: "catchall", matcher_type: "always", order: 100 }),
    policy({
      id: "aux-redis",
      matcher_type: "contains",
      pattern: 'llm-bawt.restart-aux args={"service":"local-model-bridge"}',
      order: 4,
    }),
  ];
  const related = relatedPolicies(policies, "llm-bawt.restart-aux");
  assert.deepEqual(
    related.map((p) => p.id),
    ["aux-redis"],
  );
  // …and it is genuinely not what a bare invocation resolves to.
  assert.equal(resolveGate(policies, "llm-bawt.restart-aux").policy?.id, "catchall");
});

test("evaluateGate matches an args-specific rule when the args are supplied", () => {
  const policies = [
    policy({ id: "catchall", matcher_type: "always", order: 100 }),
    policy({
      id: "aux-lmb",
      matcher_type: "contains",
      pattern: 'llm-bawt.restart-aux args={"service":"local-model-bridge"}',
      severity: "critical",
      order: 4,
    }),
  ];
  const v = evaluateGate(policies, "*", "ops_run", {
    operation: "llm-bawt.restart-aux",
    args: { service: "local-model-bridge" },
  });
  assert.equal(v.policy?.id, "aux-lmb");
  assert.equal(v.severity, "critical");
});

test("governedSlugs reverse-maps a policy onto the catalog", () => {
  const slugs = ["llm-bawt.restart-bridge", "llm-bawt.restart-redis", "bawthub.restart-frontend"];
  const p = policy({ matcher_type: "prefix", pattern: "operation=llm-bawt.restart-" });
  assert.deepEqual(governedSlugs(p, slugs), ["llm-bawt.restart-bridge", "llm-bawt.restart-redis"]);
});

test("governedSlugs returns every slug for an always matcher", () => {
  assert.deepEqual(governedSlugs(policy({ matcher_type: "always" }), ["a", "b"]), ["a", "b"]);
});

// A policy naming a slug that no longer exists is dead weight the UI must flag.
test("governedSlugs returns nothing for a pattern with no live operation", () => {
  const p = policy({ matcher_type: "prefix", pattern: "operation=llm-bawt.deleted-op" });
  assert.deepEqual(governedSlugs(p, ["llm-bawt.restart-app"]), []);
});

test("applicablePolicies returns only the rules a tool would consult, in order", () => {
  const policies = [
    policy({ id: "b2", tool_name: "Bash", order: 70 }),
    policy({ id: "ops", tool_name: "ops_run", order: 5 }),
    policy({ id: "b1", tool_name: "Bash", order: 35 }),
    policy({ id: "any", tool_name: "*", order: 100 }),
  ];
  assert.deepEqual(
    applicablePolicies(policies, "*", "Bash").map((p) => p.id),
    ["b1", "b2", "any"],
  );
});

// ---- heredoc false positives (TASK-860) -----------------------------------
// The two live Bash rules, verbatim from tool_approval_policies.
const GIT_RULE =
  "\\bgit\\s+(checkout\\s+-b|switch\\s+-c|(checkout|switch)\\s+(?!-)(?!main\\b)(?!master\\b)\\S+)";
const DOCKER_RULE =
  "(\\bdocker(-compose|\\s+compose)?\\b(?!\\s+exec\\b)[^|&;]*?" +
  "\\b(up|down|restart|stop|start|kill|rm|pause|unpause)\\b)" +
  "|(\\bmake\\s+(?:up|down|restart|rebuild|build|run|stop|start|prod-mode|" +
  "dev-mode|snapshot|recreate|docker-dev)\\b)";

const liveBashRules = (): GatePolicy[] => [
  policy({ id: "git", tool_name: "Bash", order: 35, matcher_type: "regex", pattern: GIT_RULE }),
  policy({ id: "docker", tool_name: "Bash", order: 70, matcher_type: "regex", pattern: DOCKER_RULE }),
];

const heredoc = (sink: string, body: string, tag = "'EOF'") => `${sink} <<${tag}\n${body}\nEOF`;

test("stripInertHeredocBodies leaves plain commands alone", () => {
  const cmd = "docker compose restart app && echo done";
  assert.equal(stripInertHeredocBodies(cmd), cmd);
});

test("stripInertHeredocBodies drops a cat body but keeps the frame", () => {
  const cmd = heredoc('cat > "/tmp/x.ts"', "const a = 'docker compose restart app';");
  assert.equal(stripInertHeredocBodies(cmd), "cat > \"/tmp/x.ts\" <<'EOF'\nEOF");
});

test("stripInertHeredocBodies keeps an executed body", () => {
  for (const sink of ["bash", "sh -s", "python3", "ssh operator@host bash", "/bin/bash"]) {
    assert.ok(stripInertHeredocBodies(heredoc(sink, "docker compose down")).includes("docker compose down"), sink);
  }
});

test("stripInertHeredocBodies handles sudo/tee prefixes and unquoted tags", () => {
  const out = stripInertHeredocBodies(heredoc("sudo tee -a /etc/hosts", "make rebuild", "EOF"));
  assert.ok(!out.includes("make rebuild"));
});

test("stripInertHeredocBodies keeps an unterminated body and ignores here-strings", () => {
  assert.ok(stripInertHeredocBodies("cat > /tmp/x <<'EOF'\ndocker compose down").includes("docker compose down"));
  const hereString = "cat <<<'docker compose restart app'";
  assert.equal(stripInertHeredocBodies(hereString), hereString);
});

test("writing a fixture that merely mentions docker/git no longer gates", () => {
  const write = heredoc('cat > "/home/example/dev/bawthub/x.test.ts"', 'const cmd = "docker compose restart app";');
  assert.equal(resolveShellGate(liveBashRules(), write).action, "ungated");
  const notes = heredoc("cat > /tmp/notes.md", "we ran git checkout feature/x");
  assert.equal(resolveShellGate(liveBashRules(), notes).action, "ungated");
});

test("a real restart, and a heredoc piped into a shell, still gate", () => {
  const real = resolveShellGate(liveBashRules(), "ssh operator@gate.example.test 'cd ~/dev/llm-bawt && docker compose restart app'");
  assert.equal(real.action, "require_approval");
  assert.equal(real.policy?.id, "docker");
  assert.equal(resolveShellGate(liveBashRules(), heredoc("bash", "docker compose down")).action, "require_approval");
});

test("the reported subject stays raw even when matching used the trimmed text", () => {
  const body = 'const cmd = "docker compose restart app";';
  const cmd = heredoc("cat > /tmp/x.ts", body);
  const verdict = resolveShellGate([policy({ tool_name: "Bash", matcher_type: "always" })], cmd);
  assert.equal(verdict.subject, cmd);
  assert.ok(verdict.subject.includes(body));
});

test("matchableSubject is a no-op for non-shell tools", () => {
  const blob = '{"content": "cat <<\'EOF\'\\ndocker compose down\\nEOF"}';
  assert.equal(matchableSubject("Write", blob), blob);
  assert.equal(matchableSubject("Bash", ""), "");
});

// TASK-2228: the JS port drifts from Python fnmatch, so it stays test-only.
test("no production module imports the approvalGate approximation", () => {
  const src = fileURLToPath(new URL("../../../../..", import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]);
  const offenders = walk(src)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter((f) => /from\s+["'][^"']*\/approvalGate["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});
