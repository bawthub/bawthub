import assert from "node:assert/strict";
import test from "node:test";

import { matchesProjectedTurn } from "./matchesProjectedTurn";

const state = {
  turnToMessageId: { "finished-turn": "message-a", "new-turn": "message-b" },
  activeStreamMessageId: "message-a",
  lastStreamUserMsgId: "message-a",
};

test("completion still matches its projected turn after the HTTP stream is retired", () => {
  assert.equal(matchesProjectedTurn("finished-turn", state), true);
});

test("unmapped and sibling completions do not claim the current projection", () => {
  assert.equal(matchesProjectedTurn("unknown-turn", state), false);
  assert.equal(matchesProjectedTurn("new-turn", state), false);
});

test("last streamed message recovers a completion after the active marker is cleared", () => {
  assert.equal(matchesProjectedTurn("finished-turn", { ...state, activeStreamMessageId: null }), true);
  assert.equal(matchesProjectedTurn("finished-turn", { ...state, activeStreamMessageId: null, lastStreamUserMsgId: null }), false);
});
