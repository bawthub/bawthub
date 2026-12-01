import assert from "node:assert/strict";
import test from "node:test";

import { startPendingTurnRecovery } from "./startPendingTurnRecovery";
import type { ResumeController } from "./useResumeController";

test("registers pending turns before starting exact-turn recovery", () => {
  const order: string[] = [];
  const startCalls: Parameters<ResumeController["start"]>[] = [];
  const mappings: Array<[string, string, string]> = [];
  const botPending = new Map<string, string>();
  const controller = {
    start: (args: Parameters<ResumeController["start"]>[0]) => {
      order.push("start");
      startCalls.push([args]);
    },
  } as unknown as ResumeController;

  const result = startPendingTurnRecovery({
    resumeController: controller,
    bot: "snark",
    user: "operator",
    pendingTurns: [
      { id: "turn-one", trigger_message_id: "user-one" },
      { id: "turn-two" },
    ],
    botPending,
    setTurnMessageMapping: (bot, turnId, messageId) => {
      order.push(`map:${turnId}`);
      mappings.push([bot, turnId, messageId]);
    },
    bumpPendingTurns: () => order.push("bump"),
  });

  assert.deepEqual(Array.from(botPending.entries()), [
    ["turn-one", "user-one"],
    ["turn-two", "turn-two"],
  ]);
  assert.deepEqual(mappings, [
    ["snark", "turn-one", "user-one"],
    ["snark", "turn-two", "turn-two"],
  ]);
  assert.deepEqual(order, ["map:turn-one", "map:turn-two", "bump", "start"]);
  assert.deepEqual(result, {
    latestMessageId: "turn-two",
    reKeyMap: { "turn-one": "user-one" },
  });
  assert.deepEqual(
    Array.from(startCalls[0]?.[0].additionalTurnIds ?? []),
    ["turn-one", "turn-two"],
  );
});

test("preserves an existing pending mapping while still polling its turn", () => {
  const startCalls: Parameters<ResumeController["start"]>[] = [];
  const botPending = new Map([["turn-existing", "user-existing"]]);
  const controller = {
    start: (args: Parameters<ResumeController["start"]>[0]) => startCalls.push([args]),
  } as unknown as ResumeController;

  const result = startPendingTurnRecovery({
    resumeController: controller,
    bot: "snark",
    user: null,
    pendingTurns: [{ id: "turn-existing", trigger_message_id: "wrong-user" }],
    botPending,
    setTurnMessageMapping: () => assert.fail("existing mapping must not be replaced"),
    bumpPendingTurns: () => {},
  });

  assert.equal(botPending.get("turn-existing"), "user-existing");
  assert.deepEqual(result, { latestMessageId: null, reKeyMap: {} });
  assert.deepEqual(
    Array.from(startCalls[0]?.[0].additionalTurnIds ?? []),
    ["turn-existing"],
  );
});
