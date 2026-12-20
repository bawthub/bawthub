import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { createAvatarMotionRoutes, DECISION_BATCH_MAX, parseDecision, upsertClipTuning } from "./avatar-motion";

/** An in-memory stand-in for the two tables, recording the calls the routes make. */
function fakeDb() {
  const tuning: { modelPath: string; clipId: string; vetoedSlots: string[]; speed: number }[] = [];
  const decisions: Record<string, unknown>[] = [];
  const calls = { createMany: [] as { skipDuplicates?: boolean }[], deleteMany: 0 };
  const db = {
    avatarClipTuning: {
      findMany: async ({ where }: { where: { modelPath: string } }) => tuning.filter(r => r.modelPath === where.modelPath),
      upsert: async ({ where, create, update }: { where: { modelPath_clipId: { modelPath: string; clipId: string } }; create: typeof tuning[number]; update: Partial<typeof tuning[number]> }) => {
        const key = where.modelPath_clipId;
        const row = tuning.find(r => r.modelPath === key.modelPath && r.clipId === key.clipId);
        if (row) return Object.assign(row, update);
        tuning.push({ ...create });
        return create;
      },
    },
    avatarMotionDecision: {
      createMany: async (args: { data: Record<string, unknown>[]; skipDuplicates?: boolean }) => {
        calls.createMany.push(args);
        decisions.push(...args.data);
        return { count: args.data.length };
      },
      deleteMany: async () => { calls.deleteMany++; return { count: 0 }; },
    },
  };
  return { db, tuning, decisions, calls };
}

function setup(random = () => 1) {
  const fake = fakeDb();
  const app = new Hono();
  app.route("/", createAvatarMotionRoutes(() => fake.db as never, random));
  return { app, ...fake };
}

const decision = (over: Record<string, unknown> = {}) => ({
  id: "lq3x-abc123-1", at: 1_800_000_000_000, kind: "clip", slot: "idle", choice: "pidle-07", speed: 0.9,
  why: "calm +2.1", p: 0.42, top: [{ id: "pidle-07", score: 2.1 }, { id: "pidle-12", score: 1.4 }], signals: { state: "idle" }, ...over,
});

const post = (app: Hono, body: unknown) => app.request("/api/avatar/motion-decisions", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("tuning is written through upsertClipTuning and read back per model", async () => {
  const { app, db } = setup();
  await upsertClipTuning(db as never, "/models/Sample.vrm", "pidle-07", { vetoedSlots: ["talking", "idle"], speed: 0.8 });
  await upsertClipTuning(db as never, "/models/Sample.vrm", "pidle-07", { vetoedSlots: ["idle"], speed: 0.7 });
  await upsertClipTuning(db as never, "/models/Other.vrm", "Idle_4", { vetoedSlots: [], speed: 1.2 });
  const res = await app.request(`/api/avatar/clip-tuning?model=${encodeURIComponent("/models/Sample.vrm")}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rows: [{ modelPath: "/models/Sample.vrm", clipId: "pidle-07", vetoedSlots: ["idle"], speed: 0.7 }] });
  assert.equal((await app.request("/api/avatar/clip-tuning?model=..%2Fetc")).status, 400);
});

test("decisions are stored with their id and probability; bad ones are dropped", async () => {
  const { app, decisions, calls } = setup();
  const res = await post(app, {
    modelPath: "/models/Sample.vrm",
    decisions: [decision(), decision({ id: "x y" }), decision({ p: 2 }), decision({ slot: "dancing" }), decision({ choice: "a\nb" }), decision({ id: "far", at: 1e20 })],
  });
  assert.deepEqual(await res.json(), { stored: 1, dropped: 5 });
  assert.equal(calls.createMany[0].skipDuplicates, true); // a retried batch doesn't fail on ids already stored
  assert.equal(decisions[0].decisionId, "lq3x-abc123-1");
  assert.equal(decisions[0].p, 0.42);
  assert.equal(decisions[0].modelPath, "/models/Sample.vrm");
  assert.deepEqual(decisions[0].at, new Date(1_800_000_000_000));
  assert.equal(calls.deleteMany, 0);
});

test("batches are bounded, and old rows are pruned now and then", async () => {
  const { app, calls } = setup(() => 0);
  const many = Array.from({ length: DECISION_BATCH_MAX + 1 }, (_, i) => decision({ id: `d-${i}` }));
  assert.equal((await post(app, { modelPath: "/models/Sample.vrm", decisions: many })).status, 400);
  assert.equal((await post(app, { decisions: [decision()] })).status, 400);
  await post(app, { modelPath: "/models/Sample.vrm", decisions: [decision()] });
  assert.equal(calls.deleteMany, 1);
});

test("parseDecision keeps every candidate score it is sent, up to the cap", () => {
  const top = Array.from({ length: 80 }, (_, i) => ({ id: `c${i}`, score: i }));
  assert.equal(parseDecision(decision({ top }))!.top.length, 64);
  assert.equal(parseDecision(decision({ top: [{ id: 3, score: 1 }, { id: "ok", score: 1 }] }))!.top.length, 1);
  assert.equal(parseDecision(decision({ kind: "mixin", choice: "look-away" }))!.kind, "mixin");
});
