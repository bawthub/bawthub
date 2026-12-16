import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarVoiceOwner } from "./pinnedVoice";

// One listener per bot: either the avatar's engine or the pinned pane's.
function listeners(o: ReturnType<typeof avatarVoiceOwner>, pinnedBot: string | null) {
  const out: string[] = [];
  if (!o.paneOwnsVoice) out.push(o.activeBot);
  if (pinnedBot) out.push(pinnedBot);
  return out;
}

test("pinned pane owns the voice of its own bot", () => {
  const o = avatarVoiceOwner({ callBot: null, pinnedBot: "alpha", pinnedChat: true, selectedBot: "beta" });
  assert.deepEqual(o, { activeBot: "alpha", paneOwnsVoice: true });
  assert.deepEqual(listeners(o, "alpha"), ["alpha"]);
});

test("call with A, pin switched to B: the avatar keeps one engine for A", () => {
  const o = avatarVoiceOwner({ callBot: "alpha", pinnedBot: "beta", pinnedChat: true, selectedBot: "beta" });
  assert.deepEqual(o, { activeBot: "alpha", paneOwnsVoice: false });
  assert.deepEqual(listeners(o, "beta").filter((b) => b === "alpha"), ["alpha"]);
});

test("pin back to the call bot: only the pane listens, once", () => {
  const o = avatarVoiceOwner({ callBot: "alpha", pinnedBot: "alpha", pinnedChat: true, selectedBot: "alpha" });
  assert.equal(o.paneOwnsVoice, true);
  assert.deepEqual(listeners(o, "alpha"), ["alpha"]);
});

test("no pinned chat: the avatar owns the active bot's voice", () => {
  const o = avatarVoiceOwner({ callBot: null, pinnedBot: null, pinnedChat: false, selectedBot: "beta" });
  assert.deepEqual(o, { activeBot: "beta", paneOwnsVoice: false });
});
