import assert from "node:assert/strict";
import test from "node:test";
import { acknowledgeRemote, applyRefresh, keysChangedSince, mergeOutstanding, mergePreferences, shouldApplyRemote, subjectView } from "./preferences";

test("an outstanding local set wins over a server snapshot until the write settles", () => {
  const outstanding = new Map([["enabled", { operation: "set" as const, key: "enabled", value: false, mutationId: "a" }]]);
  assert.deepEqual(mergePreferences({ enabled: true, other: 1 }, outstanding), { enabled: false, other: 1 });
  assert.equal(shouldApplyRemote("enabled", outstanding), false);
  assert.equal(shouldApplyRemote("other", outstanding), true);
});

test("an outstanding local remove is not resurrected by a refresh", () => {
  const outstanding = new Map([["enabled", { operation: "remove" as const, key: "enabled", mutationId: "b" }]]);
  assert.deepEqual(mergePreferences({ enabled: true, other: 1 }, outstanding), { other: 1 });
  assert.equal(shouldApplyRemote("enabled", outstanding), false);
});

test("remote optimistic edits survive focus refreshes before their source tab confirms", () => {
  const remote = new Map([["enabled", { operation: "set" as const, key: "enabled", value: false, mutationId: "remote", sourceId: "tab-a" }]]);
  const local = new Map([["other", { operation: "remove" as const, key: "other", mutationId: "local" }]]);
  assert.deepEqual(mergeOutstanding({ enabled: true, other: 1 }, remote, local), { enabled: false });
});

test("an old settlement acknowledgment cannot clear a newer remote edit", () => {
  const remote = new Map([["enabled", { operation: "set" as const, key: "enabled", value: false, mutationId: "new", sourceId: "tab-a" }]]);
  assert.equal(acknowledgeRemote(remote, { key: "enabled", mutationId: "old", sourceId: "tab-a" }), false);
  assert.equal(acknowledgeRemote(remote, { key: "enabled", mutationId: "new", sourceId: "tab-b" }), false);
  assert.equal(remote.has("enabled"), true);
  assert.equal(acknowledgeRemote(remote, { key: "enabled", mutationId: "new", sourceId: "tab-a" }), true);
  assert.equal(remote.has("enabled"), false);
});

test("a GET started before a local edit or cross-tab message cannot roll it back", () => {
  const keyRevisions = new Map([["old", 2], ["edited", 3], ["removed", 4]]);
  const changed = keysChangedSince(keyRevisions, 2);
  assert.deepEqual([...changed].sort(), ["edited", "removed"]);
  assert.deepEqual(
    applyRefresh({ old: "server", edited: "stale", removed: "stale", other: 1 }, { old: "local", edited: "new" }, changed),
    { old: "server", edited: "new", other: 1 },
  );
});

test("a mount-time write racing the initial load does not discard the server snapshot", () => {
  // Initial store is empty; auth resolution writes the selected user while
  // the first GET is in flight. Every other saved preference must still load.
  const changed = keysChangedSince(new Map([["bawthub-selected-user", 1]]), 0);
  const server = {
    "bawthub-bot-order": ["snark", "loopy", "al"],
    "chat-tool-card-density": "minimal",
    "bawthub-selected-user": "stale",
  };
  assert.deepEqual(applyRefresh(server, { "bawthub-selected-user": "operator" }, changed), {
    "bawthub-bot-order": ["snark", "loopy", "al"],
    "chat-tool-card-density": "minimal",
    "bawthub-selected-user": "operator",
  });
});

test("a user switch hides the previous subject's preferences until the new snapshot loads", () => {
  const nickStore = { "chat.voice": "operator-voice" };
  // First load, and refreshes for the same subject, pass through.
  assert.deepEqual(subjectView(nickStore, null, "operator", true), { store: nickStore, loading: true });
  assert.deepEqual(subjectView(nickStore, "operator", "operator", false), { store: nickStore, loading: false });
  // Switched to another user while the store still holds operator's snapshot.
  assert.deepEqual(subjectView(nickStore, "operator", "guest", false), { store: {}, loading: true });
});
