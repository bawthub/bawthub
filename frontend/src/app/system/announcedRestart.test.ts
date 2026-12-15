import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { notify } from "../notifications/notify";
import { enterServerOutage, isServerOutage, resetServerOutage } from "../notifications/serverOutage";
import { announcedRestart, announcedRestartOf, resetAnnouncedRestart, restartService, updateAnnouncedRestart } from "./announcedRestart";
import { opsStripRow } from "./opsStrip";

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
