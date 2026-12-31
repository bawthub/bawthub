import assert from "node:assert/strict";
import test from "node:test";
import {
  NOT_SENT, buildFanoutRequest, deliveryChangeWaiter, deliveryOutcome, fanoutErrorMessage, hasRefusals, outcomeHeadline,
  parseFanoutResult, resolveTargets, settleOutcomes, type FanoutDelivery,
} from "./messageBots";

const base = { userId: " Alice ", message: " hi all ", mode: "steer_or_idle" as const, composeId: "c1" };

test("explicit bots are trimmed, lowercased, deduped and sorted", () => {
  const body = buildFanoutRequest({ ...base, targets: { kind: "bots", bots: ["Zed", "amy", " zed ", ""] } });
  assert.deepEqual(body.targets, { bots: ["amy", "zed"] });
  assert.equal(body.author_entity_type, "user");
  assert.equal(body.author_entity_id, "alice");
  assert.equal(body.message, "hi all");
  assert.equal(body.session_policy, "continue");
});

test("the body carries only fields the batch route declares", () => {
  const body = buildFanoutRequest({ ...base, mode: "steer_only", targets: { kind: "all_agents" } });
  assert.deepEqual(body.targets, { all_agents: true });
  assert.deepEqual(Object.keys(body).sort(), [
    "author_entity_id", "author_entity_type", "idempotency_key", "message", "metadata", "mode",
    "session_policy", "targets",
  ]);
  // TASK-5005: a placeholder sender is refused as a hidden bot for anyone who isn't an admin.
  assert.equal("sender_bot_id" in body, false);
  for (const forbidden of ["lane", "target_run", "control", "target_bot_id", "prefer_steer", "reply_mode"]) {
    assert.equal(forbidden in body, false, forbidden);
  }
});

test("missing user, message or bots is refused before any request", () => {
  assert.throws(() => buildFanoutRequest({ ...base, userId: " ", targets: { kind: "all_agents" } }), /user/);
  assert.throws(() => buildFanoutRequest({ ...base, message: " ", targets: { kind: "all_agents" } }), /message/);
  assert.throws(() => buildFanoutRequest({ ...base, targets: { kind: "bots", bots: [] } }), /at least one/);
});

test("parseFanoutResult reads receipts and keeps every refusal with its reason", () => {
  const result = parseFanoutResult({
    batch_id: "b1", mode: "steer_or_idle", dispatched: true,
    deliveries: [
      { delivery_id: "d1", target_bot_id: "amy", status: "QUEUED", success: true, duplicate: false },
      { delivery_id: "d2", target_bot_id: "zed", status: "FAILED", success: false, duplicate: true },
      { status: "QUEUED" }, 7,
    ],
    refused: [
      { target: "ghost", error: "unknown_target", detail: "No such bot" },
      { target: "held", error: "refused", detail: { error: "gated", detail: "Held by a gate" } },
      { error: "no target" },
    ],
  });
  assert.equal(result.batchId, "b1");
  assert.equal(result.dispatched, true);
  assert.deepEqual(result.deliveries, [
    { target: "amy", id: "d1", status: "QUEUED", accepted: true, duplicate: false },
    { target: "zed", id: "d2", status: "FAILED", accepted: false, duplicate: true },
  ]);
  assert.deepEqual(result.refused, [
    { target: "ghost", error: "unknown_target", detail: "No such bot" },
    { target: "held", error: "refused", detail: "Held by a gate" },
  ]);
});

test("an all-refused 422 body still parses its refusals", () => {
  const payload = { batch_id: "b2", dispatched: false, deliveries: [], refused: [{ target: "a", error: "inactive", detail: "x" }] };
  assert.equal(hasRefusals(payload), true);
  assert.equal(hasRefusals({ detail: "nope" }), false);
  assert.equal(parseFanoutResult(payload).refused.length, 1);
  assert.equal(parseFanoutResult(null).deliveries.length, 0);
});

test("whole-request errors are worded, and a refusal gives the server's reason", () => {
  assert.equal(fanoutErrorMessage(404, { detail: "Bot 'amy' not found" }), "Send failed (404): Bot 'amy' not found");
  assert.match(fanoutErrorMessage(429, { detail: { error: "fanout_busy" } }), /still going out/);
  assert.match(fanoutErrorMessage(429, { detail: { error: "fanout_rate_limited" } }), /Too many/);
  assert.equal(fanoutErrorMessage(422, { detail: { error: "no_targets", detail: "Matched none" } }), "Send failed (422): Matched none");
  assert.equal(fanoutErrorMessage(500, null), "Send failed (500).");
});

test("the key is stable for a retry and changes with message, targets or mode", () => {
  const key = (over: Partial<Parameters<typeof buildFanoutRequest>[0]>) =>
    buildFanoutRequest({ ...base, targets: { kind: "bots", bots: ["amy", "zed"] }, ...over }).idempotency_key;
  const first = key({});
  assert.match(first, /^message-bots:c1:[0-9a-f]{8}$/);
  assert.equal(key({}), first);
  assert.equal(key({ targets: { kind: "bots", bots: ["ZED", "amy"] }, message: "hi all  " }), first);
  const variants = [
    key({ message: "hi all, edited" }),
    key({ targets: { kind: "bots", bots: ["amy"] } }),
    key({ targets: { kind: "all_agents" } }),
    key({ mode: "when_idle" }),
    key({ composeId: "c2" }),
  ];
  for (const variant of variants) assert.notEqual(variant, first);
  assert.equal(new Set(variants).size, variants.length);
});

// ── Outcomes read back from stored rows (the user's review of S5) ───────────────

const SLUGS = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "b1"];
const delivery = (slug: string): FanoutDelivery =>
  ({ target: slug, id: `d-${slug}`, status: "QUEUED", accepted: true, duplicate: false });

// steer_only to all 10, only b1 mid-turn: the insert snapshot says QUEUED for
// all ten; the stored rows say 1 steered, 9 skipped.
const stored = (slug: string) => slug === "b1"
  ? { status: "DELIVERED", delivery_mode: "steer", last_error: null }
  : { status: "CANCELLED", delivery_mode: "skipped", last_error: "not_needed:no_active_run" };

function fakeFetch(read: (slug: string, round: number) => unknown) {
  const rounds = new Map<string, number>();
  return async (url: string) => {
    const slug = decodeURIComponent(url.split("/").pop()!).replace(/^d-/, "");
    const round = (rounds.get(slug) ?? 0) + 1;
    rounds.set(slug, round);
    return { ok: true, json: async () => read(slug, round) };
  };
}

test("steer_only to all bots, one running: outcomes come from the stored rows, not QUEUED", async () => {
  const outcomes = await settleOutcomes(SLUGS.map(delivery), "steer_only", () => {}, {
    fetcher: fakeFetch((slug, round) => (round === 1 ? { status: "QUEUED" } : stored(slug))),
    wait: async () => {},
  });
  assert.equal(outcomeHeadline(Object.values(outcomes), 0), "Steered 1 · Skipped 9 (not running)");
  assert.equal(outcomes["d-b1"].label, "steered into running turn");
  assert.equal(outcomes["d-a1"].label, "skipped: not running");
});

test("rows still unsettled at the cap stay pending and say so", async () => {
  let t = 0;
  const outcomes = await settleOutcomes([delivery("a1")], "steer_or_idle", () => {}, {
    fetcher: fakeFetch(() => ({ status: "DISPATCHING" })),
    wait: async () => { t += 1_000; },
    now: () => t,
    capMs: 3_000,
  });
  assert.equal(outcomes["d-a1"].kind, "pending");
  assert.equal(outcomeHeadline(Object.values(outcomes), 0), "1 still pending");
});

test("outcome labels: started, waiting until idle, failed with reason", () => {
  assert.equal(deliveryOutcome({ status: "DELIVERED", delivery_mode: "turn" }, "steer_or_idle").label, "started a turn");
  assert.equal(deliveryOutcome({ status: "QUEUED" }, "when_idle").label, "waiting until idle");
  assert.equal(deliveryOutcome({ status: "QUEUED" }, "steer_only").label, "pending");
  assert.equal(deliveryOutcome({ status: "FAILED", last_error: "bridge_down" }, "steer_or_idle").label, "failed: bridge_down");
  assert.equal(outcomeHeadline([], 2), "Refused 2");
});

test("Interrupt now says who was interrupted, who started and who can't be", () => {
  const read = (row: Record<string, unknown>) => deliveryOutcome(row, "interrupt");
  const steer = { delivery_mode: "steer", metadata: { steer_interrupts: true } };
  const codex = { delivery_mode: "steer", metadata: { steer_interrupts: false } };
  const outcomes = [
    read({ ...steer, status: "DELIVERED" }),
    read({ status: "DELIVERED", delivery_mode: "turn" }),
    read({ ...codex, status: "STEERING" }),
    read({ status: "QUEUED", last_error: "Waiting for the target's running turn to end" }),
  ];
  assert.deepEqual(outcomes.map((o) => o.kind), ["interrupted", "started", "uninterruptible", "uninterruptible"]);
  assert.ok(outcomes.every((o) => o.settled));
  assert.equal(outcomeHeadline(outcomes, 0), "Interrupted 1 · Started 1 turn · 2 can't be interrupted");
  assert.equal(read({ ...steer, status: "STEERING" }).kind, "pending", "not interrupted until the bot took it");
});

test("unsteerable bots and client omissions are counted apart from 'not running'", () => {
  const unsteerable = deliveryOutcome({ status: "CANCELLED", last_error: "not_needed:unsupported_backend" }, "steer_only");
  const notRunning = deliveryOutcome(stored("a1"), "steer_only");
  assert.equal(
    outcomeHeadline([notRunning, unsteerable, NOT_SENT, NOT_SENT], 0),
    "Skipped 1 (not running) · Skipped 1 (can't be steered) · Not sent to 2 (not in a turn)",
  );
});

test("Running only + all bots targets only bots in a turn; the rest are left out", () => {
  const plan = resolveTargets({ allAgents: true, picked: [], agentSlugs: SLUGS, mode: "steer_only", inTurn: new Set(["b1"]) });
  assert.deepEqual(plan.targets, { kind: "bots", bots: ["b1"] });
  assert.equal(plan.skipped.length, 9);
});

test("Running only with nobody in a turn sends nothing; other modes keep the selector", () => {
  assert.equal(resolveTargets({ allAgents: false, picked: ["a1"], agentSlugs: SLUGS, mode: "steer_only", inTurn: new Set() }).targets, null);
  assert.deepEqual(resolveTargets({ allAgents: true, picked: [], agentSlugs: SLUGS, mode: "when_idle", inTurn: new Set() }).targets, { kind: "all_agents" });
});

test("TASK-2109: the delivery waiter wakes on a deliveries frame, remembers one between waits, else times out", async () => {
  const win = new EventTarget();
  const frame = (topics: string[]) => win.dispatchEvent(new CustomEvent("app:state-changed", { detail: { topics } }));
  const waiter = deliveryChangeWaiter(win);
  const started = Date.now();
  const woken = waiter.wait(5_000);
  frame(["media"]);
  frame(["deliveries"]);
  await woken;
  assert.ok(Date.now() - started < 1_000, "woken by the frame, not the timeout");
  frame(["deliveries"]);
  await waiter.wait(5_000);
  assert.ok(Date.now() - started < 1_000, "a frame between waits is remembered");
  const t0 = Date.now();
  await waiter.wait(20);
  assert.ok(Date.now() - t0 >= 15, "no frame: the timeout ends the wait");
  waiter.dispose();
});
