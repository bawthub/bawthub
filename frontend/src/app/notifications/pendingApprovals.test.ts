import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { PendingApproval } from "../chat/useChatStore";
import {
  approvalAge, approvalRowText, approvalTitlePrefix, bellAriaLabel, countPendingApprovals, listPendingApprovals,
  opsRunRowText,
} from "./pendingApprovals";

function approval(requestId: string, receivedAt: number, extra: Partial<PendingApproval> = {}): PendingApproval {
  return {
    requestId, toolName: "Bash", arguments: {}, subject: "", label: "", prompt: "",
    severity: "high", policyId: null, turnId: null, receivedAt, ...extra,
  };
}

test("counts and lists approvals across every bot bucket, newest first in a stable order", () => {
  const byBot = {
    snark: { b: approval("b", 300), a: approval("a", 100), d: approval("d", 200) },
    byte: { c: approval("c", 200) },
    empty: {},
    gone: undefined,
  };
  assert.equal(countPendingApprovals(byBot), 4);
  assert.deepEqual(listPendingApprovals(byBot).map((e) => [e.botId, e.approval.requestId]), [
    ["snark", "b"], ["byte", "c"], ["snark", "d"], ["snark", "a"],
  ]);
  assert.equal(countPendingApprovals({}), 0);
  assert.deepEqual(listPendingApprovals({}), []);
});

test("title prefix and aria label announce pending approvals only when present", () => {
  assert.equal(approvalTitlePrefix(0), "");
  assert.equal(approvalTitlePrefix(1), "(1 approval) ");
  assert.equal(approvalTitlePrefix(3), "(3 approvals) ");
  assert.equal(bellAriaLabel(0, false), "Notifications");
  assert.equal(bellAriaLabel(1, false), "Notifications, 1 approval waiting on you");
  assert.equal(bellAriaLabel(2, true), "Notifications, 2 approvals waiting on you, critical alert");
});

test("row text prefers the policy label, then subject, then tool name", () => {
  assert.equal(approvalRowText(approval("x", 0, { label: "bawthub › make up", subject: "make up" })), "bawthub › make up");
  assert.equal(approvalRowText(approval("x", 0, { subject: "rm -rf /tmp/x" })), "rm -rf /tmp/x");
  assert.equal(approvalRowText(approval("x", 0)), "Bash");
});

const RELEASE_PROMPT = [
  "Build this BawtHub release and deploy its verified image to production?",
  "Source: bawthub/bawthub@902835d1f0e2a3b4c5d6e7f8091a2b3c4d5e6f70",
  "Target: bawthub.deploy-prod-image (currently sha256:2542e8f6ebbc55e3078b207f5a6b58d3fd6e87923f8d90f1e4d0e47e5e861ca8)",
].join("\n");

function opsRun(args: Record<string, unknown>, prompt = "", toolName = "mcp__bawthub__ops_run"): PendingApproval {
  return approval("ops", 0, {
    toolName, prompt, label: "operation=… raw", subject: "operation=… raw",
    arguments: { operation: "bawthub.release-prod", args, idempotency_key: "k-1" },
  });
}

test("two release requests read as their task and pinned source SHA, not the raw subject (TASK-1390)", () => {
  const older = opsRun({ bump: "patch", release_task: "TASK-1368" },
    RELEASE_PROMPT.replace("902835d1f0e2a3b4c5d6e7f8091a2b3c4d5e6f70", "e5b97f3aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5"));
  const newer = opsRun({ bump: "patch", release_task: "TASK-1380" }, RELEASE_PROMPT);
  assert.equal(approvalRowText(newer), "release-prod · TASK-1380 · 902835d · bump=patch");
  assert.equal(approvalRowText(older), "release-prod · TASK-1368 · e5b97f3 · bump=patch");
  assert.equal(opsRunRowText(newer), approvalRowText(newer));
});

test("a release without its pinned source still shows the task, then falls back to the raw subject", () => {
  assert.equal(approvalRowText(opsRun({ release_task: "TASK-1380" })), "release-prod · TASK-1380");
  assert.equal(approvalRowText(opsRun({})), "release-prod");
  // No operation at all: the policy label/subject, as before.
  const bare = approval("x", 0, { toolName: "ops_run", arguments: { args: {} }, label: "", subject: "operation=? args={}" });
  assert.equal(approvalRowText(bare), "operation=? args={}");
  assert.equal(opsRunRowText({ toolName: "Bash", arguments: { operation: "x.y" }, prompt: "" }), "");
});

test("a generic operation lists its most specific arguments first", () => {
  const restart = approval("r", 0, {
    toolName: "ops_run",
    arguments: { operation: "llm-bawt.restart-app", args: {
      allow_dirty: false, note: "x".repeat(60), expected_runtime_sha: "54d814f07744ebaaa2ea32f78a67f959e4d2f86c",
      target: { host: "echo" }, image: "sha256:2542e8f6ebbc55e3078b207f5a6b58d3fd6e87923f8d90f1e4d0e47e5e861ca8",
      empty: "", for_task: "task-1623",
    } },
  });
  assert.equal(approvalRowText(restart), [
    "restart-app", "TASK-1623", "expected_runtime_sha=54d814f", "image=sha256:2542e8f6",
    `note=${"x".repeat(31)}…`, "allow_dirty=false", 'target={"host":"echo"}',
  ].join(" · "));
});

test("row age is relative with an exact local time, and unknown when the time is missing", () => {
  const now = Date.parse("2026-11-15T15:00:00Z");
  const age = approvalAge(now - 2 * 60 * 60_000, now);
  assert.ok(age);
  assert.equal(age.relative, "2h ago");
  assert.equal(age.iso, "2026-11-15T13:00:00.000Z");
  assert.equal(age.exact, new Date(now - 2 * 60 * 60_000).toLocaleString());
  assert.ok(age.clock.length > 0);
  const lastWeek = approvalAge(now - 3 * 86_400_000, now);
  assert.equal(lastWeek?.relative, "3d ago");
  assert.notEqual(lastWeek?.clock, new Date(now - 3 * 86_400_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  assert.equal(approvalAge(0, now), null);
  assert.equal(approvalAge(Number.NaN, now), null);
});

test("each approval row shows its age and wraps its text instead of truncating it", async () => {
  const { readFileSync } = await import("node:fs");
  const row = readFileSync(new URL("./PendingApprovalsSection.tsx", import.meta.url), "utf8");
  assert.match(row, /<time dateTime=\{age\.iso\} title=\{`Requested \$\{age\.exact\}`\}/);
  assert.match(row, /line-clamp-2 break-words font-mono[^"]*">\{text\}</);
});

test("dismissing the approval modal leaves the approval counted (TASK-1363)", async () => {
  const { useChatStore } = await import("../chat/useChatStore");
  const { useApprovalModalStore } = await import("../chat/useApprovalModalStore");
  useChatStore.getState().setPendingApproval("snark", approval("req-1", Date.now()));
  useApprovalModalStore.getState().openApproval("req-1", "snark");
  useApprovalModalStore.getState().closeApproval();
  assert.equal(useApprovalModalStore.getState().open, null);
  assert.equal(countPendingApprovals(useChatStore.getState().pendingApprovalsByBot), 1);
  useChatStore.getState().clearPendingApproval("snark", { requestId: "req-1" });
  assert.equal(countPendingApprovals(useChatStore.getState().pendingApprovalsByBot), 0);
});

test("bell indicator reads the approval store, not notification read state; ring never loops", async () => {
  const { readFileSync } = await import("node:fs");
  const bell = readFileSync(new URL("../NotificationCenterControl.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../globals.css", import.meta.url), "utf8");
  assert.match(bell, /const pendingApprovals = usePendingApprovalList\(\);/);
  assert.match(bell, /const approvalCount = pendingApprovals\.length \+ catalogBatchCount;/);
  // Read-state inputs must never feed the approval indicator.
  for (const line of bell.split("\n").filter((l) => /approvalCount|pendingApprovals/.test(l))) {
    assert.doesNotMatch(line, /readAt|unread|markRead|dismiss/i, line.trim());
  }
  const rules = [...css.matchAll(/([^{}]*bell-approval[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length > 0, "arrival ripple style exists");
  for (const [, selector, declarations] of rules) {
    assert.doesNotMatch(declarations, /infinite/, `looping animation on ${selector.trim()}`);
  }
  assert.match(css, /animation: bell-approval-arrival [^;]* 3;/);
});
