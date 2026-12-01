import { strict as assert } from "node:assert";
import { test } from "node:test";
import { STALE_REPORT_LIMIT, STALE_REPORT_WINDOW_MS, createStaleApprovalReporter } from "./staleApprovalReport";

const one = { botId: "al", requestId: "mcp-appr-1", heldMs: 95_000, trigger: "connect" as const };

test("TASK-1672: reports request id, hold time and trigger; no other payload", () => {
  const sent: string[] = [];
  createStaleApprovalReporter({ send: (b) => sent.push(b), now: () => 1_000 })([one]);
  assert.equal(sent.length, 1);
  const entry = JSON.parse(sent[0]).entries[0];
  assert.equal(entry.level, "warn");
  assert.match(entry.text, /via connect: al\/mcp-appr-1 held=95s$/);
});

test("TASK-1672: rate-limited per window, suppressed count carried into the next report", () => {
  const sent: string[] = [];
  let t = 0;
  const report = createStaleApprovalReporter({ send: (b) => sent.push(b), now: () => t });
  for (let i = 0; i < STALE_REPORT_LIMIT + 3; i += 1) report([one]);
  assert.equal(sent.length, STALE_REPORT_LIMIT);
  t = STALE_REPORT_WINDOW_MS;
  report([one]);
  assert.equal(sent.length, STALE_REPORT_LIMIT + 1);
  assert.match(JSON.parse(sent.at(-1)!).entries[0].text, /\(\+3 suppressed earlier\)/);
});
