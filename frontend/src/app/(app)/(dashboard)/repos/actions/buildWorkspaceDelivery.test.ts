import assert from "node:assert/strict";
import test from "node:test";
import { appendWorkspaceMessage, buildWorkspaceDelivery } from "./buildWorkspaceDelivery";

test("UI repository requests are authored by the selected user", () => {
  const delivery = buildWorkspaceDelivery({
    userId: " Operator ",
    targetBotId: " Snark ",
    message: "Commit TASK-792",
    taskId: "TASK-792",
    idempotencyKey: "repos:fp:task:commit",
    metadata: { source: "repos-workspace" },
  });

  assert.equal("sender_bot_id" in delivery, false); // TASK-5005
  assert.equal(delivery.author_entity_type, "user");
  assert.equal(delivery.author_entity_id, "operator");
  assert.equal(delivery.target_bot_id, "snark");
  assert.equal(delivery.task_id, "TASK-792");
  assert.equal(delivery.prefer_steer, true);
  assert.equal(delivery.session_policy, "continue");
});

test("additional messages are clearly separated from the generated request", () => {
  assert.equal(
    appendWorkspaceMessage("Commit these files. ", " Check the tests first. "),
    "Commit these files.\n\nAdditional message from the user:\nCheck the tests first.",
  );
  assert.equal(appendWorkspaceMessage("Commit these files.", "  "), "Commit these files.");
});

test("reset context uses the delivery's ordered fresh-session policy", () => {
  const delivery = buildWorkspaceDelivery({
    userId: "operator",
    targetBotId: "snark",
    message: "Commit",
    resetContext: true,
    idempotencyKey: "repos:fp:commit:reset",
    metadata: {},
  });

  assert.equal(delivery.prefer_steer, false);
  assert.equal(delivery.session_policy, "reset_retain_history");
  assert.match(delivery.reset_reason ?? "", /fresh context/i);
});

test("UI repository requests reject a missing user or target identity", () => {
  assert.throws(() => buildWorkspaceDelivery({
    userId: "   ",
    targetBotId: "snark",
    message: "Commit",
    idempotencyKey: "repos:fp:commit",
    metadata: {},
  }), /user is required/i);

  assert.throws(() => buildWorkspaceDelivery({
    userId: "operator",
    targetBotId: "   ",
    message: "Commit",
    idempotencyKey: "repos:fp:commit",
    metadata: {},
  }), /target bot is required/i);
});
