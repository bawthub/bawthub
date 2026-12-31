import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { RequestError } from "@/lib/requestError";
import { approvalOf, approveArtifact, approverName, keyOf, setComment, useApprovals } from "./approveArtifact";

const art = { id: "pg_01EXAMPLE", title: "Menu mockup", revision: 3, task_id: "TASK-3614" };
const step = (artifact: Parameters<typeof approvalOf>[0] = art) => approvalOf(artifact, useApprovals.getState().steps);

function deps({ failSend = false, failRecord = false } = {}) {
  const sent: string[] = [];
  const recorded: Array<[string, number]> = [];
  return {
    sent, recorded, failSend, failRecord,
    current: { can_approve: true } as { can_approve?: boolean } | null,
    refusal: new Error("503"),
    async send(body: string) {
      if (this.failSend) return { ok: false as const, message: "Couldn't send to Bot A" };
      sent.push(body);
      return { ok: true as const };
    },
    async record(id: string, revision: number) {
      if (this.failRecord) throw this.refusal;
      recorded.push([id, revision]);
    },
  };
}
const run = (d: ReturnType<typeof deps>, artifact: Parameters<typeof approveArtifact>[0] = art) =>
  approveArtifact(artifact, { look: async () => d.current, send: (body) => d.send(body), record: (id, revision) => d.record(id, revision) });
const comment = (artifact = art) => useApprovals.getState().comments[keyOf(artifact)];

beforeEach(() => useApprovals.setState({ steps: {}, comments: {} }));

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

test("a comment goes in the same message, in the user's words (TASK-4112)", async () => {
  const d = deps();
  setComment(keyOf(art), "  Option B\nbut keep the icons  ");
  await run(d);
  assert.deepEqual(d.sent, ['Approved: "Menu mockup" (TASK-3614 · Playground pg_01EXAMPLE v3). Build this version.\n\nOption B\nbut keep the icons']);
  const blank = deps();
  const next = { ...art, revision: 4 };
  setComment(keyOf(next), " \n ");
  await run(blank, next);
  assert.deepEqual(blank.sent, ['Approved: "Menu mockup" (TASK-3614 · Playground pg_01EXAMPLE v4). Build this version.']);
});

test("an unsent comment stays with its revision until it is delivered (TASK-4112)", async () => {
  setComment(keyOf(art), "Option B");
  const next = { ...art, revision: 4 };
  assert.equal(comment(next), undefined);
  const other = deps();
  await run(other, next);
  assert.ok(!other.sent[0].includes("Option B"));
  const d = deps({ failSend: true, failRecord: true });
  await run(d);
  assert.equal(comment(), "Option B");
  d.failSend = false;
  await run(d);
  assert.equal(step(), "sent");
  assert.equal(comment(), undefined);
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

test("an account that may not approve sends nothing and is told so (TASK-4189)", async () => {
  const d = deps();
  setComment(keyOf(art), "Option B");
  d.current = { can_approve: false };
  assert.match((await run(d)) ?? "", /can't approve/);
  d.current = null;
  assert.match((await run(d)) ?? "", /nothing was sent\. Try again/);
  assert.deepEqual([d.sent, d.recorded, step(), comment()], [[], [], undefined, "Option B"]);
});

test("only a failure a retry can fix says to tap again (TASK-4189)", async () => {
  for (const [status, again] of [[403, false], [404, false], [401, true], [429, true], [503, true]] as const) {
    useApprovals.setState({ steps: {}, comments: {} });
    const d = deps({ failRecord: true });
    d.refusal = new RequestError("refused", status);
    assert.equal(/Tap again/.test((await run(d)) ?? ""), again, String(status));
    await run(d);
    assert.equal(d.sent.length, 1, String(status));
  }
});

test("the server's record shows after a reload, and a new revision can be approved", async () => {
  assert.equal(step({ ...art, approved_revisions: [3] }), "approved");
  const next = { ...art, revision: 4, approved_revisions: [3] };
  assert.equal(step(next), undefined);
  const d = deps();
  await run(d, next);
  assert.deepEqual(d.recorded, [["pg_01EXAMPLE", 4]]);
});

test("an approval says whose it was, and an older one without a name says nothing", () => {
  const nameOf = (slug: string) => slug.toUpperCase();
  const at = "2026-12-30T21:34:00Z";
  const item = { ...art, revision: 3, approved_revisions: [1, 2, 3], approvals: [{ revision: 2, by: "user", at }, { revision: 3, by: "scout", at }] };
  assert.equal(approverName(item, nameOf), "SCOUT");
  assert.equal(approverName({ ...item, revision: 2 }, nameOf), "you");
  assert.equal(approverName({ ...item, revision: 1 }, nameOf), null);
  const pressed = { ...art, id: "pg_01PRESSED", revision: 1 };
  assert.equal(approverName(pressed, nameOf), null);
  useApprovals.setState({ steps: { [keyOf(pressed)]: "approved" } });
  assert.equal(approverName(pressed, nameOf), "you", "just approved here, not saved in the list yet");
});
