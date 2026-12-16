import assert from "node:assert/strict";
import test from "node:test";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { heldMessageCount, heldMessagesDetail } from "./heldMessages";
import { opsStripRows, restartBannerRows } from "./opsStrip";

const job = (id: string, operation: string) => ({
  id, operation, args: {}, state: "running", submitted_at: "2026-01-01T00:00:00Z",
} as unknown as OpsJob);

test("counts messages the server holds, not ones behind a busy bot or being cancelled", () => {
  const hold = { kind: "system_hold", gate: "quiesce" } as const;
  assert.equal(heldMessageCount({
    a: { botId: "b", deliveryId: "1", state: "queued", waitReason: hold },
    b: { botId: "b", deliveryId: "2", state: "cancelling", waitReason: hold },
    c: { botId: "b", deliveryId: "3", state: "queued", waitReason: null },
  }), 1);
});

test("singular and plural wording", () => {
  assert.equal(heldMessagesDetail(0), null);
  assert.equal(heldMessagesDetail(1), "1 of your messages waits, sent first when it's back");
  assert.equal(heldMessagesDetail(3), "3 of your messages wait, sent first when it's back");
});

test("only the restart banner row carries the held line", () => {
  const jobs = [job("r", "llm-bawt.restart-app"), job("t", "bawthub.test-run")];
  assert.deepEqual(restartBannerRows(jobs, 2).map((row) => row.held), ["2 of your messages wait, sent first when it's back"]);
  assert.ok(!opsStripRows(jobs, null).some((row) => row.detail.some((part) => part.includes("your messages"))));
  assert.equal(restartBannerRows(jobs, 0)[0].held, null);
});
