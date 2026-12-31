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

test("TASK-5047: a message typed in another window doesn't take the caller's words off the screen", () => {
  const typed = { ...queued, id: "typed" };
  const step = (s: ReturnType<typeof nextLiveSlot>, phase: string, rows: typeof before[], id: string) =>
    nextLiveSlot(s, { ...call, live: "uh is the back door locked", phase, lastUser: newestUserMessage(rows, "viewer"), sentMessage: { id, landed: rows.some((row) => row.id === id) } });
  let s = step(null, "listening", [before], "u1");
  s = step(s, "listening", [before, typed], "u1");
  assert.equal(s?.kind, "speaking");
  s = step(s, "waiting_llm", [before, typed], "u3");
  assert.equal(s?.kind, "sent");
  s = step(s, "waiting_llm", [before, typed], "u3");
  assert.equal(s?.kind, "sent", "still shown: the newest row is the typed one");
  assert.equal(step(s, "waiting_llm", [before, typed, sent], "u3")?.kind, "done", "its own row replaces it, though the server cleaned the words");
  assert.equal(step(s, "waiting_llm", [before, sent, typed], "u3")?.kind, "done", "even when the typed one lands after it");
});

test("TASK-5047: words said over a reply don't leave with the message before them", () => {
  const now = (live: string, id: string, landed: boolean) => ({ ...call, live, phase: "streaming_text", lastUser: newestUserMessage([before], "viewer"), sentMessage: { id, landed } });
  let s = nextLiveSlot(null, now("", "u1", true));
  s = nextLiveSlot(s, now("and the windows", "u1", true));
  s = nextLiveSlot(s, now("", "u1", true));
  assert.equal(nextLiveSlot(s, now("", "u1", true))?.kind, "sent");
  assert.equal(nextLiveSlot(s, now("", "u2", true))?.kind, "done");
});
