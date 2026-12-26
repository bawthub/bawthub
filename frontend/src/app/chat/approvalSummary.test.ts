import assert from "node:assert/strict";
import test from "node:test";

import {
  approvalConversationHref, classifyValue, factOpensPopup, parseApprovalPrompt, splitTaskRefs, summarizeApproval,
} from "./approvalSummary";

test("ops_run headlines the operation and lifts its args to facts", () => {
  const summary = summarizeApproval({
    toolName: "mcp__bawthub__ops_run",
    arguments: {
      operation: "bawthub.deploy-prod-image",
      args: {
        version: "0.1.58",
        digest: "sha256:609ac8032833bf8e085f2437a3f33d61426dbb3c099a7b1a27049e8fe7101f93",
        workflow_run_id: "37079842420",
      },
      idempotency_key: "task997-deploy-v0.1.58",
    },
    label: "",
    subject: "operation=bawthub.deploy-prod-image args={...}",
  });
  assert.equal(summary.title, "bawthub.deploy-prod-image");
  assert.equal(summary.titleKind, "operation");
  assert.deepEqual(summary.facts.map((f) => f.key), ["version", "digest", "workflow_run_id"]);
  const digest = summary.facts.find((f) => f.key === "digest")!;
  assert.equal(digest.kind, "hash");
  assert.equal(digest.display, "sha256:609ac80328…");
  assert.ok(factOpensPopup(digest));
});

test("ops_run with empty args has no metadata-only fact panel", () => {
  const summary = summarizeApproval({
    toolName: "ops_run",
    arguments: { operation: "llm-bawt.restart-app", args: {}, idempotency_key: "TASK-971:restart-app:1" },
    label: "",
    subject: "",
  });
  assert.deepEqual(summary.facts, []);
});

test("transport keys are hidden without hiding explicit task context or mutating arguments", () => {
  const args = { idempotency_key: "TASK-1111:retry:1", task_id: "TASK-1111", target: "app" };
  const original = JSON.stringify(args);
  const summary = summarizeApproval({ toolName: "retry", arguments: args, label: "", subject: "" });
  assert.deepEqual(summary.facts.map((f) => f.key), ["task_id", "target"]);
  assert.equal(JSON.stringify(args), original);
});

test("Bash uses label, then description, then first command line", () => {
  const base = { toolName: "Bash", subject: "ls -la\npwd" };
  assert.equal(summarizeApproval({ ...base, label: "repo › ls", arguments: { command: "ls -la", description: "List" } }).title, "repo › ls");
  const described = summarizeApproval({ ...base, label: "", arguments: { command: "ls -la", description: "List files" } });
  assert.equal(described.title, "List files");
  assert.equal(described.intent, "");
  assert.equal(summarizeApproval({ ...base, label: "", arguments: { command: "ls -la\npwd" } }).title, "ls -la");
});

test("values classify into popup kinds", () => {
  assert.equal(classifyValue("t", "task-12")?.kind, "task");
  assert.equal(classifyValue("t", "task-12")?.value, "TASK-12");
  assert.equal(classifyValue("u", "https://github.com/a/b/actions/runs/1")?.kind, "url");
  assert.equal(classifyValue("o", { a: 1 })?.kind, "json");
  assert.equal(classifyValue("e", {}), null);
  assert.equal(classifyValue("e", ""), null);
  const short = classifyValue("container", "NginxProxyManager")!;
  assert.equal(short.kind, "text");
  assert.equal(factOpensPopup(short), false);
  assert.equal(factOpensPopup(classifyValue("long", "x".repeat(80))!), true);
});

test("splitTaskRefs isolates inline task references", () => {
  assert.deepEqual(splitTaskRefs("TASK-971:restart-app"), [
    { text: "TASK-971", task: true },
    { text: ":restart-app", task: false },
  ]);
  assert.deepEqual(splitTaskRefs("caid-task997-x"), [{ text: "caid-task997-x", task: false }]);
});

test("bot chip links to the triggering message, else the bot's chat", () => {
  assert.equal(approvalConversationHref("caid", "2721086c-727d"), "/chat/caid?message=2721086c-727d");
  assert.equal(approvalConversationHref("caid", null), "/chat/caid");
  assert.equal(approvalConversationHref("a b", "x/y"), "/chat/a%20b?message=x%2Fy");
});

test("a one-line prompt stays a plain policy reason", () => {
  assert.deepEqual(parseApprovalPrompt("Matched rule: restart needs a human"), [
    { kind: "text", text: "Matched rule: restart needs a human" },
  ]);
  assert.deepEqual(parseApprovalPrompt("  \n"), []);
});

test("a multi-line card body flags ALL-CAPS leads and keeps every list value whole", () => {
  const lines = parseApprovalPrompt([
    "Authorize the reconcile?",
    "NEWLY TRUSTED since the last successful run: opaque env NEW_NAME",
    "FIRST RUN: every mount and environment name below is newly trusted.",
    "Data mounts (unchecked, writable): /srv/a:/a, /srv/b:/b",
    "Opaque env (2 names, values never shown or checked): NEW_NAME, OTHER_NAME",
    "Source: https://example.test/repo main @ abc123",
    "See https://example.test for details",
    "OK go",
  ].join("\n"));
  assert.deepEqual(lines, [
    { kind: "text", text: "Authorize the reconcile?" },
    { kind: "alert", text: "NEWLY TRUSTED since the last successful run: opaque env NEW_NAME" },
    { kind: "alert", text: "FIRST RUN: every mount and environment name below is newly trusted." },
    { kind: "field", label: "Data mounts (unchecked, writable)", value: "/srv/a:/a, /srv/b:/b" },
    { kind: "field", label: "Opaque env (2 names, values never shown or checked)", value: "NEW_NAME, OTHER_NAME" },
    { kind: "field", label: "Source", value: "https://example.test/repo main @ abc123" },
    { kind: "text", text: "See https://example.test for details" },
    { kind: "text", text: "OK go" },
  ]);
});
