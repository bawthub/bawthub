import assert from "node:assert/strict";
import { test } from "node:test";
import { newestUserMessage, nextLiveSlot } from "./CallLiveMessage";
import { normalizeMessageAuthor } from "./messageAuthor";

const author = normalizeMessageAuthor({ entityType: "user", entityId: "viewer", status: "canonical", displayName: "Viewer", color: "#38bdf8" });
const call = { here: true, live: "is the back door locked", pending: null };
const before = { id: "u1", role: "user", content: "Good morning.", author };
const queued = { id: "u2", role: "user", content: "The porch light is on.", author };
const sent = { id: "u3", role: "user", content: "Is the back door locked?", author };

test("TASK-5020: a message the caller queues while speaking doesn't take their words off the screen", () => {
  let s = nextLiveSlot(null, { ...call, phase: "listening", lastUser: newestUserMessage([before], "viewer") });
  s = nextLiveSlot(s, { ...call, phase: "waiting_llm", lastUser: newestUserMessage([before, queued], "viewer", [queued]) });
  assert.equal(s?.kind, "sent", "still shown while only the queued message is newer");
  s = nextLiveSlot(s, { ...call, phase: "waiting_llm", lastUser: newestUserMessage([before, queued, sent], "viewer", [queued]) });
  assert.equal(s?.kind, "done", "its own row replaces it");
});

test("TASK-5020: spoken words that wait for the next turn themselves show once, in the queue", () => {
  const s = nextLiveSlot({ kind: "sent", text: call.live, after: before }, { ...call, phase: "waiting_llm", lastUser: newestUserMessage([before, sent], "viewer", [sent]) });
  assert.equal(s?.kind, "done");
});
