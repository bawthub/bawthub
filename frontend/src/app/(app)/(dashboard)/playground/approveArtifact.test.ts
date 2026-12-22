import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { approvalOf, approveArtifact, useApprovals } from "./approveArtifact";

const art = { id: "pg_01EXAMPLE", title: "Menu mockup", revision: 3, task_id: "TASK-3614" };
const step = (artifact: Parameters<typeof approvalOf>[0] = art) => approvalOf(artifact, useApprovals.getState().steps);

function deps({ failSend = false, failRecord = false } = {}) {
  const sent: string[] = [];
  const recorded: Array<[string, number]> = [];
  return {
    sent, recorded, failSend, failRecord,
    async send(body: string) {
      if (this.failSend) return { ok: false as const, message: "Couldn't send to Bot A" };
      sent.push(body);
      return { ok: true as const };
    },
    async record(id: string, revision: number) {
      if (this.failRecord) throw new Error("503");
      recorded.push([id, revision]);
    },
  };
}
const run = (d: ReturnType<typeof deps>, artifact: Parameters<typeof approveArtifact>[0] = art) =>
  approveArtifact(artifact, { send: (body) => d.send(body), record: (id, revision) => d.record(id, revision) });

beforeEach(() => useApprovals.setState({ steps: {} }));

test("a double tap sends one message naming the revision, then shows Approved", async () => {
  const d = deps();
  const first = run(d);
  assert.equal(step(), "busy");
  assert.deepEqual(await Promise.all([first, run(d)]), [null, null]);
  await run(d);
  assert.deepEqual(d.sent, ['Approved: "Menu mockup" (TASK-3614 · Playground pg_01EXAMPLE v3). Build this version.']);
  assert.deepEqual(d.recorded, [["pg_01EXAMPLE", 3]]);
  assert.equal(step(), "approved");
});

test("a failed send says so, never shows Approved and can be tapped again", async () => {
  const d = deps({ failSend: true });
  assert.equal(await run(d), "Couldn't send to Bot A");
  assert.equal(step(), undefined);
  assert.deepEqual(d.recorded, []);
  d.failSend = false;
  assert.equal(await run(d), null);
  assert.equal(d.sent.length, 1);
});

test("a send that worked but couldn't be saved is never sent twice", async () => {
  const d = deps({ failRecord: true });
  assert.match((await run(d)) ?? "", /was sent/);
  assert.equal(step(), "sent");
  d.failRecord = false;
  assert.equal(await run(d), null);
  assert.equal(d.sent.length, 1);
  assert.equal(step(), "approved");
});

test("the server's record shows after a reload, and a new revision can be approved", async () => {
  assert.equal(step({ ...art, approved_revisions: [3] }), "approved");
  const next = { ...art, revision: 4, approved_revisions: [3] };
  assert.equal(step(next), undefined);
  const d = deps();
  await run(d, next);
  assert.deepEqual(d.recorded, [["pg_01EXAMPLE", 4]]);
});
