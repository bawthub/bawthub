import assert from "node:assert/strict";
import test from "node:test";
import { resetContextBeforeDispatch } from "./dispatchContextReset";

test("clear-context reset targets the dispatching user, not the backend default", async () => {
  const calls: unknown[] = [];
  await resetContextBeforeDispatch({ botId: "nova", userId: "operator" }, async (input) => {
    calls.push(input);
    return true;
  });
  assert.deepEqual(calls, [{ botId: "nova", userId: "operator", content: "/new" }]);
});

test("a reset that is not admitted surfaces as an error", async () => {
  await assert.rejects(
    resetContextBeforeDispatch({ botId: "nova", userId: "operator" }, async () => false),
    /clear the bot's context/,
  );
});
