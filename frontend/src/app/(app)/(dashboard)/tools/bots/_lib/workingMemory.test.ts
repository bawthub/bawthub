import assert from "node:assert/strict";
import test from "node:test";

import {
  WORKING_MEMORY_DELETE_COPY,
  changedFields,
  compareItems,
  draftChanges,
  groupByView,
  mergeItem,
  rebaseDraft,
  toDraft,
  viewOf,
  type WorkingMemoryItem,
} from "./workingMemory";
import { savedItem, workingMemoryApi } from "./workingMemoryApi";

function item(overrides: Partial<WorkingMemoryItem> = {}): WorkingMemoryItem {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    kind: "personal",
    initiative_task_id: null,
    objective: "Ship slice 3",
    status: "active",
    next_action: "Write the UI",
    blockers: [],
    checkpoint: null,
    priority: 1,
    refs: [],
    revision: 3,
    created_at: "2026-10-23T22:00:00Z",
    updated_at: "2026-10-23T22:10:00Z",
    archived_at: null,
    removed_at: null,
    ...overrides,
  };
}

test("viewOf: removed beats archived, blocked splits from open items", () => {
  assert.equal(viewOf(item({ status: "planned" })), "active");
  assert.equal(viewOf(item({ status: "active" })), "active");
  assert.equal(viewOf(item({ status: "blocked" })), "blocked");
  assert.equal(viewOf(item({ status: "done", archived_at: "2026-10-23T23:00:00Z" })), "archived");
  assert.equal(
    viewOf(item({ status: "done", archived_at: "2026-10-23T23:00:00Z", removed_at: "2026-10-23T23:30:00Z" })),
    "removed",
  );
  assert.equal(viewOf(item({ status: "blocked", removed_at: "2026-10-23T23:30:00Z" })), "removed");
});

test("groupByView keeps the server's order: priority, null last, then newest, then id", () => {
  const a = item({ id: "a", priority: 2 });
  const b = item({ id: "b", priority: null, updated_at: "2026-10-23T23:59:00Z" });
  const c = item({ id: "c", priority: 1 });
  const d = item({ id: "d", priority: 2, updated_at: "2026-10-23T23:00:00Z" });
  const e = item({ id: "e", priority: 2, updated_at: "2026-10-23T23:00:00Z" });
  const groups = groupByView([a, b, c, e, d]);
  assert.deepEqual(groups.active.map((it) => it.id), ["c", "d", "e", "a", "b"]);
  assert.equal(compareItems(a, a), 0);
});

test("groupByView follows the server's status group first: active before planned, done before cancelled", () => {
  const planned = item({ id: "p", status: "planned", priority: 1 });
  const active = item({ id: "a", status: "active", priority: 2 });
  const cancelled = item({ id: "c", status: "cancelled", priority: 1, archived_at: "2026-10-23T23:00:00Z" });
  const done = item({ id: "d", status: "done", priority: 2, archived_at: "2026-10-23T23:00:00Z" });
  const groups = groupByView([planned, active, cancelled, done]);
  assert.deepEqual(groups.active.map((it) => it.id), ["a", "p"]);
  assert.deepEqual(groups.archived.map((it) => it.id), ["d", "c"]);
});

test("rebaseDraft keeps only Operator's edits and takes the concurrent value everywhere else", () => {
  const startedFrom = item({ objective: "Original objective", next_action: "Original next action", revision: 1 });
  const draft = { ...toDraft(startedFrom), objective: "My objective edit" };
  const current = item({ objective: "Original objective", next_action: "Concurrent next action", revision: 2 });
  const rebased = rebaseDraft(startedFrom, draft, current);
  assert.equal(rebased.objective, "My objective edit");
  assert.equal(rebased.next_action, "Concurrent next action");
  // The retry sends only the user's field, so the concurrent next_action survives.
  assert.deepEqual(draftChanges(current, rebased), { ok: true, changes: { objective: "My objective edit" } });
});

test("draftChanges sends only changed fields", () => {
  const original = item();
  assert.deepEqual(draftChanges(original, toDraft(original)), { ok: true, changes: {} });
  const draft = { ...toDraft(original), status: "blocked" as const, blockers: " waiting on Al \n\n second " };
  assert.deepEqual(draftChanges(original, draft), {
    ok: true,
    changes: { status: "blocked", blockers: ["waiting on Al", "second"] },
  });
});

test("draftChanges clears optional fields with an explicit null and validates", () => {
  const original = item({ checkpoint: "halfway" });
  const cleared = { ...toDraft(original), next_action: "  ", checkpoint: "", priority: "" };
  assert.deepEqual(draftChanges(original, cleared), {
    ok: true,
    changes: { priority: null, checkpoint: null, next_action: null },
  });
  assert.deepEqual(draftChanges(original, { ...toDraft(original), objective: "   " }), {
    ok: false,
    error: "Objective is required.",
  });
  assert.equal(draftChanges(original, { ...toDraft(original), priority: "1.5" }).ok, false);
  assert.deepEqual(draftChanges(original, { ...toDraft(original), priority: " 7 " }), {
    ok: true,
    changes: { priority: 7 },
  });
});

test("draftChanges sends next_action and blockers for a task-linked item, and clears them", () => {
  const link = item({ kind: "initiative_link", initiative_task_id: "TASK-1281", next_action: null });
  const draft = { ...toDraft(link), next_action: "Check the build", blockers: "waiting on review" };
  assert.deepEqual(draftChanges(link, draft), {
    ok: true,
    changes: { next_action: "Check the build", blockers: ["waiting on review"] },
  });
  const filled = item({ ...link, next_action: "Check the build", blockers: ["waiting on review"] });
  assert.deepEqual(draftChanges(filled, { ...toDraft(filled), next_action: "", blockers: "" }), {
    ok: true,
    changes: { next_action: null, blockers: [] },
  });
});

test("changedFields names what moved between revisions", () => {
  const before = item();
  const after = item({ revision: 4, status: "blocked", blockers: ["x"] });
  assert.deepEqual(changedFields(before, after), ["status", "blockers"]);
});

test("the delete copy is Operator's N3 wording", () => {
  assert.equal(
    WORKING_MEMORY_DELETE_COPY,
    "Removed from working memory. The bot's current session may still show it until its next /new, " +
      "or the turn after its next manual /compact. Earlier prompts recorded in turn logs, and transcripts " +
      "already on disk, still contain it.",
  );
});

async function withFetch(
  respond: (url: string, init?: RequestInit) => Response,
  run: (calls: Array<{ url: string; init?: RequestInit }>) => Promise<void>,
) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return respond(String(input), init);
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test("a 409 never regroups the list; only a saved item is merged, and never over a newer revision", () => {
  const editing = item({ revision: 1, status: "active" });
  const list = { version: 10, items: [editing], purged: [] };
  const conflict = { ok: false as const, refusal: { status: 409, code: "revision_conflict", message: "changed" },
    item: item({ revision: 2, status: "blocked" }) };
  assert.equal(savedItem(conflict), null);
  // The editing card stays in Active while the user decides.
  assert.deepEqual(groupByView(list.items).active.map((it) => it.revision), [1]);
  const saved = item({ revision: 3, objective: "saved" });
  assert.equal(savedItem({ ok: true, data: { item: saved, version: 11, changed: true } }), saved);
  assert.equal(mergeItem(list, saved).items[0].revision, 3);
  assert.equal(mergeItem({ ...list, items: [saved] }, editing).items[0].revision, 3);
});

test("update PATCHes the proxy path with expected_revision and only the changes", async () => {
  await withFetch(
    () => new Response(JSON.stringify({ item: item({ revision: 4 }), version: 11, changed: true }), { status: 200 }),
    async (calls) => {
      const result = await workingMemoryApi.update("snark", "operator", "id/1", 3, { status: "blocked" });
      assert.equal(result.ok, true);
      assert.equal(calls[0].url, "/api/chat/proxy/v1/working-memory/snark/operator/id%2F1");
      assert.equal(calls[0].init?.method, "PATCH");
      assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { expected_revision: 3, status: "blocked" });
    },
  );
});

test("a revision conflict comes back as a refusal carrying the current item", async () => {
  const current = item({ revision: 5, status: "blocked" });
  await withFetch(
    () => new Response(JSON.stringify({ error: "revision_conflict", message: "the item changed", item: current }), {
      status: 409,
    }),
    async () => {
      const result = await workingMemoryApi.update("snark", "operator", current.id, 3, { status: "done" });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.deepEqual(result.refusal, { status: 409, code: "revision_conflict", message: "the item changed" });
      assert.deepEqual(result.item, current);
    },
  );
});

test("a protected bot's refusal is a value, and delete targets soft or hard", async () => {
  await withFetch(
    (url) => url.includes("/protected-fixture/")
      ? new Response(JSON.stringify({ error: "protected_bot", message: "not available" }), { status: 403 })
      : new Response(JSON.stringify({ item_id: "x", state: "purged", version: 12, changed: true }), { status: 200 }),
    async (calls) => {
      const refused = await workingMemoryApi.list("protected-fixture", "operator");
      assert.deepEqual(refused, { ok: false, refusal: { status: 403, code: "protected_bot", message: "not available" } });
      await workingMemoryApi.remove("snark", "operator", "x");
      await workingMemoryApi.remove("snark", "operator", "x", true);
      assert.equal(calls[1].url, "/api/chat/proxy/v1/working-memory/snark/operator/x");
      assert.equal(calls[2].url, "/api/chat/proxy/v1/working-memory/snark/operator/x?hard=true");
      assert.equal(calls[2].init?.method, "DELETE");
    },
  );
});
