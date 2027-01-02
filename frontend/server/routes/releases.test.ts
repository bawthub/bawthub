import assert from "node:assert/strict";
import test from "node:test";
import { createReleaseRoutes, releaseEventId } from "./releases";
import { arrangeReleases, parseTaskTags, parseVersions, RELEASE_COMPONENTS, ReleaseInputError, tagTasks, type ReleaseView } from "../lib/releases";

const view = (name: string, status: "PLANNED" | "RELEASED", at: string | null): ReleaseView => ({
  id: name, name, status, targetAt: status === "PLANNED" ? at : null, pickedAt: null, releasedAt: status === "RELEASED" ? at : null,
  versions: [], tasks: [], done: 0, total: 0,
});

test("release event ids pass llm-bawt's task_changed id rule", () => {
  const rule = /^[A-Za-z0-9_-]{1,64}$/;
  for (const ref of ["cmx6ta5wd00f00mpey1c29mml", "0.1.148", "v 1/2:x", "a".repeat(100)]) assert.match(releaseEventId(ref), rule);
  assert.equal(releaseEventId("0.1.148"), "release-0-1-148");
});

test("next is the soonest planned release; history is newest first", () => {
  const r = arrangeReleases([
    view("0.1.137", "RELEASED", "2026-11-30T05:00:00Z"), view("0.1.141", "PLANNED", "2026-12-04T05:00:00Z"),
    view("0.1.138", "RELEASED", "2026-12-01T05:00:00Z"), view("0.1.140", "PLANNED", "2026-12-03T05:00:00Z"),
  ]);
  assert.equal(r.next?.name, "0.1.140");
  assert.deepEqual(r.planned.map((v) => v.name), ["0.1.141"]);
  assert.deepEqual(r.history.map((v) => v.name), ["0.1.138", "0.1.137"]);
});

test("task tags merge duplicates and reject unknown components and bad ids", () => {
  assert.deepEqual(parseTaskTags(["task-1", { task: "TASK-1", components: ["app"] }, { task: "TASK-2", components: ["frontend", "frontend"] }]),
    [{ task: "TASK-1", components: ["app"] }, { task: "TASK-2", components: ["frontend"] }]);
  assert.throws(() => parseTaskTags([{ task: "TASK-1", components: ["nope"] }]), ReleaseInputError);
  assert.throws(() => parseTaskTags(["1; drop"]), ReleaseInputError);
});

test("the component names match the ones llm-bawt lists for bots (TASK-5145)", () => {
  assert.deepEqual([...RELEASE_COMPONENTS].sort(), [
    "agent-bridge", "app", "cpu-stt", "docconv", "embed", "frontend", "installer",
    "moshi-server", "ops-worker", "pocket-tts", "voice-backend",
  ], "also change ReleaseComponent in llm-bawt's mcp_server/task_step_types.py and its test");
});

test("an unknown release name is answered with the open planned ones (TASK-5145)", async () => {
  const dbWith = (open: string[]) => {
    const release = { findFirst: async () => null, findMany: async (q: { where: unknown }) => {
      assert.deepEqual(q.where, { status: "PLANNED", pickedAt: null });
      return open.map((name) => ({ name }));
    } };
    return { $transaction: (run: (tx: unknown) => unknown) => run({ release }) } as unknown as Parameters<typeof tagTasks>[2];
  };
  const tags = [{ task: "TASK-1", components: [] }];
  await assert.rejects(tagTasks("v0.1.9", tags, dbWith(["v0.1.11", "v0.1.12"])), (e: ReleaseInputError) =>
    e.status === 404 && e.message === 'release "v0.1.9" not found; open planned: v0.1.11, v0.1.12; release="next" tags the next one');
  await assert.rejects(tagTasks("v0.1.9", tags, dbWith([])), /not found; no planned release is open$/);
});

test("versions need a known component once each", () => {
  assert.deepEqual(parseVersions([{ component: "app", version: "0.1.139" }]), [{ component: "app", version: "0.1.139" }]);
  assert.throws(() => parseVersions([{ component: "app", version: "1" }, { component: "app", version: "2" }]), ReleaseInputError);
  assert.throws(() => parseVersions([{ component: "app", version: "" }]), ReleaseInputError);
});

function appWith(calls: unknown[][], recordUpdates = false) {
  const rec = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return { ok: name } as never; };
  return createReleaseRoutes({
    listReleases: rec("list"), createRelease: rec("create"), updateRelease: rec("update"),
    deleteRelease: async (...args: unknown[]) => { calls.push(["delete", ...args]); if (args[0] === "0.1.1") throw new ReleaseInputError("shipped", 409); },
    tagTasks: rec("tag"), untagTask: rec("untag"), shipRelease: rec("ship"), pickRelease: rec("pick"), releasesForTask: async () => [],
    readRecordUpdates: async () => recordUpdates, writeRecordUpdates: async (on) => { calls.push(["recordUpdates", on]); },
  });
}

test("recording BawtHub's own versions is a setting that takes only true or false (TASK-3985)", async () => {
  const calls: unknown[][] = [];
  const app = appWith(calls);
  const put = (body: unknown) => app.request("/api/tasks/releases/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.deepEqual(await (await app.request("/api/tasks/releases/settings")).json(), { recordUpdates: false });
  assert.equal((await put({ recordUpdates: "yes" })).status, 400);
  assert.deepEqual(await (await put({ recordUpdates: true })).json(), { recordUpdates: true });
  assert.deepEqual(calls, [["recordUpdates", true]]);
});

test("a picked release still comes first, before the one taking later work (TASK-4253)", () => {
  const picked = { ...view("v0.1.999", "PLANNED", null), pickedAt: "2026-12-03T05:00:00Z" };
  assert.deepEqual(arrangeReleases([view("v0.1.1000", "PLANNED", null), picked]).next?.name, "v0.1.999");
});

test("pick takes both card lists and names the following release itself (TASK-4253)", async () => {
  const calls: unknown[][] = [];
  const app = appWith(calls);
  const pick = (ref: string, body: unknown) => app.request(`/api/tasks/releases/${ref}/pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const at = "2026-12-03T05:00:00.000Z";
  assert.equal((await pick("v0.1.139", { pickedAt: at, shipping: ["TASK-1"], later: ["task-2"] })).status, 200);
  assert.deepEqual(calls, [["pick", "v0.1.139", { pickedAt: new Date(at), shipping: ["TASK-1"], later: ["TASK-2"], next: { name: "v0.1.140", targetAt: null } }]]);
  assert.equal((await pick("v0.1.139", { shipping: ["TASK-1"] })).status, 400);
  assert.equal((await pick("Spring", { shipping: [], later: [] })).status, 400);
});

test("ship parses versions, cards and the next planned release", async () => {
  const calls: unknown[][] = [];
  const res = await appWith(calls).request("/api/tasks/releases/0.1.139/ship", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ releasedAt: "2026-12-02T05:00:00Z", versions: [{ component: "frontend", version: "0.1.139" }],
      tasks: [{ task: "TASK-2689", components: ["installer"] }], next: { name: "0.1.140", targetAt: "2026-12-03T05:00:00Z" } }) });
  assert.equal(res.status, 200);
  const [name, ref, input] = calls[0] as [string, string, { releasedAt: Date; next: { name: string } }];
  assert.equal(name, "ship"); assert.equal(ref, "0.1.139");
  assert.equal(input.releasedAt.toISOString(), "2026-12-02T05:00:00.000Z");
  assert.equal(input.next.name, "0.1.140");
});

test("bad input is a 400 before the store; store conflicts keep their status", async () => {
  const calls: unknown[][] = [];
  const app = appWith(calls);
  const post = (path: string, b: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await post("/api/tasks/releases", { name: "../x" })).status, 400);
  assert.equal((await post("/api/tasks/releases/0.1.139/tasks", { tasks: [] })).status, 400);
  assert.equal((await post("/api/tasks/releases/0.1.139/ship", { versions: [{ component: "bogus", version: "1" }] })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await app.request("/api/tasks/releases/0.1.1", { method: "DELETE" })).status, 409);
  assert.equal((await post("/api/tasks/releases", { name: "0.1.140", targetAt: "2026-12-03T05:00:00Z" })).status, 201);
});
