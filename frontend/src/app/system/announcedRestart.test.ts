import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { notify } from "../notifications/notify";
import { enterServerOutage, isServerOutage, resetServerOutage } from "../notifications/serverOutage";
import { announcedRestart, announcedRestartOf, resetAnnouncedRestart, restartService, updateAnnouncedRestart } from "./announcedRestart";
import { opsStripRow, opsStripRows, restartBannerRows } from "./opsStrip";

function job(state: string, extra: Partial<OpsJob> = {}): OpsJob {
  return {
    id: "j1", operation: "llm-bawt.restart-app", state, terminal: ["succeeded", "failed"].includes(state),
    args: { task_id: "TASK-12" }, caller: { bot_id: "sample-bot" }, submitted_at: "2026-01-01T00:00:00Z",
    ...extra,
  } as unknown as OpsJob;
}

afterEach(() => {
  resetAnnouncedRestart();
  resetServerOutage();
  mock.restoreAll();
});

describe("announced restart (TASK-3250)", () => {
  it("gives the restart its own banner row, not an ops-strip item, and names a generic op's service", () => {
    const tests = job("running", { id: "t", operation: "bawthub.test-run", submitted_at: "2025-01-01T00:00:00Z" });
    const aux = job("running", { id: "a", operation: "llm-bawt.restart-aux", args: { service: "crawl4ai" } });
    assert.deepEqual(opsStripRows([tests, aux], null).map((row) => row.job.id), ["t"]);
    assert.deepEqual(restartBannerRows([tests, aux]).map((row) => [row.job.id, row.target]), [["a", "crawl4ai"]]);
    assert.equal(announcedRestartOf([aux])?.service, "crawl4ai");
  });

  it("a restart takes its card from the submitting turn when its args name none", () => {
    const fromTurn = job("running", { args: {}, caller: { bot_id: "sample-bot", task: "task-34" } });
    assert.equal(restartBannerRows([fromTurn])[0].card, "TASK-34");
    assert.equal(announcedRestartOf([fromTurn])?.card, "TASK-34");
    assert.equal(restartBannerRows([job("running", { args: {} })])[0].card, null);
  });

  it("the restart row names who asked, the card, and clocks from the restart's start, not its submission", () => {
    const waiting = job("dispatching");
    const [row] = restartBannerRows([waiting]);
    assert.equal(row.requester, "sample-bot");
    assert.equal(row.card, "TASK-12");
    assert.equal(row.startedAt, null);
    const running = job("running", { dispatched_at: "2026-01-01T00:01:40Z", started_at: "2026-01-01T00:01:45Z" });
    assert.equal(restartBannerRows([running])[0].startedAt, "2026-01-01T00:01:45Z");
    const dispatchedOnly = job("running", { dispatched_at: "2026-01-01T00:01:40Z" });
    assert.equal(restartBannerRows([dispatchedOnly])[0].startedAt, "2026-01-01T00:01:40Z");
  });

  it("a restart that finished well leaves no outcome item (the back-up toast says it); a failed one does", () => {
    const done = job("succeeded", { terminal: true, finished_at: "2026-01-01T00:01:00Z" } as Partial<OpsJob>);
    assert.equal(opsStripRows([done], done).length, 0);
    const failed = job("failed", { terminal: true, finished_at: "2026-01-01T00:01:00Z" } as Partial<OpsJob>);
    assert.equal(opsStripRows([failed], failed).length, 1);
  });

  it("names the service from the op slug", () => {
    assert.equal(restartService("llm-bawt.restart-claude-code-bridge"), "claude code bridge");
    assert.equal(restartService("bawthub.restart-frontend"), "frontend");
    assert.equal(restartService("llm-bawt.test-run"), null);
  });

  it("announces only once the job is past its queue", () => {
    assert.equal(announcedRestartOf([job("queued")]), null);
    assert.equal(announcedRestartOf([job("quiescing")]), null);
    assert.deepEqual(announcedRestartOf([job("dispatching")]), { jobId: "j1", service: "app", actor: "sample-bot", card: "TASK-12" });
  });

  it("keeps outage quiet while announced and says back up when it finishes", () => {
    const success = mock.method(notify, "success", () => "n");
    const warning = mock.method(notify, "warning", () => "n");
    updateAnnouncedRestart([job("running")]);
    assert.equal(isServerOutage(), true);
    enterServerOutage();
    assert.equal(warning.mock.callCount(), 0);
    updateAnnouncedRestart([job("succeeded", { finished_at: "2026-01-01T00:01:00Z" } as Partial<OpsJob>)]);
    assert.equal(announcedRestart(), null);
    assert.equal(success.mock.callCount(), 1);
    assert.equal(success.mock.calls[0].arguments[0], "app is back up.");
  });

  it("says back up for each overlapping restart as it finishes", () => {
    const success = mock.method(notify, "success", () => "n");
    const front = (state: string) => job(state, { id: "j2", operation: "bawthub.restart-frontend" } as Partial<OpsJob>);
    updateAnnouncedRestart([job("running"), front("running")]);
    updateAnnouncedRestart([job("succeeded"), front("running")]);
    assert.equal(isServerOutage(), true);
    updateAnnouncedRestart([job("succeeded"), front("succeeded")]);
    assert.deepEqual(success.mock.calls.map((call) => call.arguments[0]), ["app is back up.", "frontend is back up."]);
    assert.equal(isServerOutage(), false);
  });

  it("labels the strip row in plain words", () => {
    const row = opsStripRow(job("running"));
    assert.equal(row.label, "Server restarting: app");
    assert.equal(row.card, "TASK-12");
    assert.equal(row.requester, "sample-bot");
  });
});
