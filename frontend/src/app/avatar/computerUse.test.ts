import assert from "node:assert/strict";
import { test } from "node:test";
import { computerReady, parseComputerUse, runComputerUse, type ComputerReply, type ComputerUseEvent } from "./computerUse";
import type { TauriInvoke } from "@/lib/desktopMode";

const NOW = 1_000_000;
const event = (over: Partial<ComputerUseEvent> = {}): ComputerUseEvent => ({
  _type: "computer_use", request_id: "a".repeat(32), bot_id: "example", action: { kind: "click", x: 1, y: 2 },
  computer: null, ts: NOW / 1000, expires_in: 15, ...over,
});

async function run(e: ComputerUseEvent, { on = true, accept = true, act = async () => ({ status: "done", computer: "DESK" }) as unknown } = {}) {
  const calls: string[] = [];
  const replies: ComputerReply[] = [];
  const invoke: TauriInvoke = async (cmd) => {
    calls.push(cmd);
    return cmd === "control_ready" ? { computer: "DESK", on } : act();
  };
  await runComputerUse(e, invoke, async (r) => { replies.push(r); return accept; }, NOW);
  return { acted: calls.includes("control_act"), replies: replies.map((r) => r.status), last: replies.at(-1) };
}

test("claims, acts, then answers", async () => {
  const r = await run(event());
  assert.equal(r.acted, true);
  assert.deepEqual(r.replies, ["claimed", "done"]);
});

test("does nothing when another window has the request", async () => {
  const r = await run(event(), { accept: false });
  assert.equal(r.acted, false);
  assert.deepEqual(r.replies, ["claimed"]);
});

test("says it is off, and never acts", async () => {
  const r = await run(event(), { on: false });
  assert.equal(r.acted, false);
  assert.deepEqual(r.replies, ["off"]);
});

test("ignores an old request and one for another computer", async () => {
  assert.deepEqual((await run(event({ ts: NOW / 1000 - 60 }))).replies, []);
  assert.deepEqual((await run(event({ computer: "LAPTOP" }))).replies, []);
  assert.deepEqual((await run(event({ computer: "desk" }))).replies, ["claimed", "done"]);
});

test("reports an app failure instead of leaving the bot waiting", async () => {
  const r = await run(event(), { act: async () => { throw new Error("gone"); } });
  assert.equal(r.last?.status, "refused");
  assert.match(String(r.last?.message), /gone/);
});

test("a refusal says whether the user switched control off", async () => {
  for (const on of [true, false]) {
    const replies: ComputerReply[] = [];
    let acted = false;
    await runComputerUse(event(), async (cmd) => {
      if (cmd === "control_ready") return { computer: "DESK", on: !acted || on };
      acted = true;
      return { status: "refused", computer: "DESK", message: "no" };
    }, async (r) => { replies.push(r); return true; }, NOW);
    assert.deepEqual(replies.at(-1), { status: "refused", computer: "DESK", message: "no", on });
  }
});

test("an app from before bot control has none", async () => {
  assert.equal(await computerReady(async () => { throw new Error("Command control_ready not found"); }), null);
  assert.equal(await computerReady(null), null);
});

test("only a whole request is read", () => {
  assert.ok(parseComputerUse(event()));
  assert.equal(parseComputerUse({ _type: "computer_use", request_id: "x" }), null);
  assert.equal(parseComputerUse(null), null);
});
