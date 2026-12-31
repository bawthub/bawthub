import assert from "node:assert/strict";
import { test } from "node:test";
import type { BotPresetRow, BotPresetsResult } from "./api";
import { addLineup, lineupNeedsAttention, planIssue, planWithNames, PENDING_LINEUP_STORAGE_KEY, readPendingLineup, selectionAfterLoad, serialSaver, writePendingLineup } from "./presetLineup";

const result = (rows: unknown[], over: Partial<BotPresetsResult> = {}): BotPresetsResult =>
  ({ rows: rows as BotPresetRow[], openBot: null, coordinatorMissing: false, ...over });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const FIRST_JOB = { topic: null, local_time: "07:00", timezone: "America/Chicago" };

test("saves run one at a time and the newest choice is the one stored", async () => {
  const sent: string[][] = [];
  const pending: Array<ReturnType<typeof deferred<string[]>>> = [];
  const saved: string[][] = [];
  const saver = serialSaver<string[], string[]>((value) => {
    sent.push(value);
    const d = deferred<string[]>();
    pending.push(d);
    return d.promise;
  }, (result) => saved.push(result), () => assert.fail("no error expected"));

  saver.request(["a"]);
  saver.request(["a", "b"]);
  saver.request(["a", "b", "c"]);
  assert.deepEqual(sent, [["a"]]); // the later choices wait for the first write
  pending[0].resolve(["a"]);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, [["a"], ["a", "b", "c"]]); // the superseded middle choice is never sent
  assert.deepEqual(saved, []); // the first result was superseded, so the screen isn't reset to it
  pending[1].resolve(["a", "b", "c"]);
  await saver.flush();
  assert.deepEqual(saved, [["a", "b", "c"]]);
});

test("flush reports a failed newest save, and a later success clears it", async () => {
  let fail = true;
  const errors: unknown[] = [];
  const saver = serialSaver<string, string>(
    async (value) => { if (fail) throw new Error("offline"); return value; },
    () => undefined, (error) => errors.push(error));
  saver.request("x");
  await assert.rejects(saver.flush(), /offline/);
  assert.equal(errors.length, 1);
  fail = false;
  saver.request("y");
  await saver.flush();
});

test("blocked or failed rows keep the lineup open for a retry", () => {
  const row = { ref: "p/a", slug: "a", name: "A" };
  assert.equal(lineupNeedsAttention([{ ...row, action: "created" }, { ...row, action: "skip" }]), false);
  assert.equal(lineupNeedsAttention([{ ...row, action: "failed", reason: "Not created" }]), true);
  assert.equal(lineupNeedsAttention([{ ...row, action: "blocked" }]), true);
});

test("a pending lineup round-trips through storage and bad entries are ignored", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(readPendingLineup(storage), null);
  writePendingLineup(storage, { slug: "ally", selection: ["starter/critic"] });
  assert.deepEqual(readPendingLineup(storage), { slug: "ally", selection: ["starter/critic"] });
  const submitted = { mode: "presets", slug: null, selection: ["starter/snark", "starter/caid"],
    firstJob: { topic: "space", local_time: "06:30", timezone: "America/Chicago" } } as const;
  writePendingLineup(storage, { ...submitted, selection: [...submitted.selection] });
  assert.deepEqual(readPendingLineup(storage), submitted);
  for (const bad of ["{", "{\"slug\":\"\",\"selection\":[\"a\"]}", "{\"slug\":\"a\",\"selection\":[1]}", "{\"slug\":\"a\",\"selection\":[]}"]) {
    data.set(PENDING_LINEUP_STORAGE_KEY, bad);
    assert.equal(readPendingLineup(storage), null, bad);
  }
});

test("after a reload, the lineup GET doesn't replace the pending snapshot and Retry posts it", async () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  writePendingLineup(storage, { slug: "ally", selection: ["starter/critic", "starter/scout"] });
  // Hydration, then the GET: the tenant now stores a different (empty) choice.
  const pending = readPendingLineup(storage);
  const shown = selectionAfterLoad(pending, { stored: true, selection: [] });
  assert.deepEqual(shown, ["starter/critic", "starter/scout"]);
  // Retry: the POST carries the snapshot even if the screen state drifted.
  const posted: string[][] = [];
  const row = { ref: "starter/critic", slug: "critic", name: "Critic" };
  const failed = await addLineup(storage, [], async (selection) => {
    posted.push(selection);
    return result([{ ...row, action: "failed", reason: "Not created" }], { coordinatorMissing: true });
  });
  assert.equal(failed.open, true);
  assert.deepEqual([failed.openBot, failed.coordinatorMissing], [null, true]);
  assert.notEqual(readPendingLineup(storage), null); // still pending after a failed row
  const done = await addLineup(storage, [], async (selection) => {
    posted.push(selection);
    return result([{ ...row, action: "created" }, { ...row, ref: "starter/scout", action: "skip" }], { openBot: "scout" });
  });
  assert.equal(done.open, false);
  assert.equal(done.openBot, "scout", "the server names the bot to open, not the first created one");
  assert.deepEqual(posted, [["starter/critic", "starter/scout"], ["starter/critic", "starter/scout"]]);
  assert.equal(readPendingLineup(storage), null); // cleared once nothing needs attention
});

test("without a pending lineup, only a stored choice starts checked and the current one is posted", async () => {
  assert.deepEqual(selectionAfterLoad(null, { stored: false, selection: ["starter/critic"] }), []);
  assert.deepEqual(selectionAfterLoad(null, { stored: true, selection: ["starter/critic"] }), ["starter/critic"]);
  const posted: string[][] = [];
  const storage = { getItem: () => null, removeItem: () => undefined };
  await addLineup(storage, ["starter/scout"], async (selection) => { posted.push(selection); return result([]); });
  assert.deepEqual(posted, [["starter/scout"]]);
});

test("custom names and icons are kept only for selected presets (TASK-2971)", async () => {
  const { cleanIdentities } = await import("./presetLineup");
  const identities = cleanIdentities({ "stock/a": { name: " Sunny ", avatar: "🌞" }, "stock/b": { name: "Other" }, "stock/c": { name: "" }, "x/gone": { name: "Gone" } },
    ["stock/a", "stock/b", "stock/c"]);
  assert.deepEqual(identities, { "stock/a": { name: "Sunny", avatar: "🌞" }, "stock/b": { name: "Other" } });
});

test("custom names and icons travel with the create request, so the name sets the bot ID (TASK-3025)", async () => {
  const { applyBotPresets } = await import("./api");
  let sent: unknown = null;
  const fetcher = (async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;
  await applyBotPresets(["stock/a"], fetcher, FIRST_JOB, { "stock/a": { name: "Cool Guy" } });
  assert.deepEqual(sent, { selection: ["stock/a"], first_job: FIRST_JOB, identities: { "stock/a": { name: "Cool Guy" } } });
});

test("the create reply says which bot to open, and when the coordinator is missing (TASK-4069)", async () => {
  const { applyBotPresets } = await import("./api");
  const reply = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;
  const rows = [{ ref: "stock/a", slug: "a", name: "A", action: "created" }];
  assert.deepEqual(await applyBotPresets(["stock/a"], reply({ results: rows, open_bot: "a", coordinator_missing: false })),
    { rows, openBot: "a", coordinatorMissing: false });
  assert.deepEqual(await applyBotPresets(["stock/a"], reply({ results: [], open_bot: null, coordinator_missing: true })),
    { rows: [], openBot: null, coordinatorMissing: true });
});

test("the pending lineup keeps identities for selected presets only", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  writePendingLineup(storage, { slug: null, mode: "presets", selection: ["stock/a"],
    identities: { "stock/a": { avatar: "🌞" }, "stock/z": { name: "Z" } } });
  assert.deepEqual(readPendingLineup(storage)?.identities, { "stock/a": { avatar: "🌞" } });
});

test("a taken name stops the lineup until the bot gets a different one (TASK-5054)", () => {
  const taken: BotPresetRow = { ref: "stock/ada", slug: "ada", name: "Ada", action: "blocked", code: "name_taken", reason: "Its data is still here." };
  const ready: BotPresetRow = { ref: "stock/bea", slug: "bea", name: "Bea", action: "create" };
  const preset = { ref: "stock/ada", slug: "ada", name: "Ada", role: "", summary: "", icon: "", color: null, pick_if: "", differs: "",
    recommended: true, provider_preference: [], coordinates: true };
  const issue = (names: Record<string, { name?: string }>, required: boolean, selection = ["stock/ada"]) => planIssue({
    packs: [{ pack: "stock", title: "", description: "", builtin: true, presets: [preset] }], selection, stored: true,
    coordinator_required: required, plan: planWithNames([taken, ready], names) }, selection);
  for (const required of [true, false]) {
    assert.equal(issue({}, required), "Give Ada a different name to continue.");
    // The same ID with other punctuation is still taken.
    assert.equal(issue({ "stock/ada": { name: "A-da!" } }, required), "Give Ada a different name to continue.");
    assert.equal(issue({ "stock/ada": { name: "Max" } }, required), null);
  }
  // Without a needed coordinator the other bots can still be added; its row keeps the reason.
  assert.equal(issue({}, false, ["stock/ada", "stock/bea"]), null);
  assert.equal(issue({}, true, ["stock/ada", "stock/bea"]), "Give Ada a different name to continue.");
  assert.equal(planWithNames([taken], { "stock/ada": { name: "Max" } })[0].reason, undefined);
});
