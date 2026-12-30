import assert from "node:assert/strict";
import test from "node:test";
import { runAppAction, useAppActionStore } from "./appActionStore";

test("message-bots opens with a trimmed prefill and reopens with a fresh id", () => {
  useAppActionStore.setState({ messageBots: null });
  runAppAction("message-bots");
  const first = useAppActionStore.getState().messageBots;
  assert.deepEqual(first && { prefill: first.prefill }, { prefill: "" });

  runAppAction("message-bots", { text: "  fix your tree  " });
  const second = useAppActionStore.getState().messageBots;
  assert.equal(second?.prefill, "fix your tree");
  assert.notEqual(second?.openId, first?.openId);

  useAppActionStore.getState().closeMessageBots();
  assert.equal(useAppActionStore.getState().messageBots, null);
});

test("feedback opens with a trimmed prefill, and run ids never repeat after a close", () => {
  useAppActionStore.setState({ feedback: null });
  runAppAction("feedback", { text: "  broken  " });
  const first = useAppActionStore.getState().feedback;
  assert.equal(first?.prefill, "broken");
  useAppActionStore.getState().closeFeedback();
  assert.equal(useAppActionStore.getState().feedback, null);
  runAppAction("feedback");
  const second = useAppActionStore.getState().feedback;
  assert.equal(second?.prefill, "");
  assert.ok(second && first && second.openId > first.openId);
});

test("limits opens, and running it again closes it", () => {
  const open = () => useAppActionStore.getState().limitsOpen;
  runAppAction("limits");
  assert.equal(open(), true);
  runAppAction("limits");
  assert.equal(open(), false);
  runAppAction("limits");
  useAppActionStore.getState().closeLimits();
  assert.equal(open(), false);
});
