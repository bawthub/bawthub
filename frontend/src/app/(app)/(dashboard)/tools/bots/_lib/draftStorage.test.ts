import { strict as assert } from "node:assert";
import { test } from "node:test";
import { blankBotDraft } from "./createDraft";
import { loadBotDraft, saveBotDraft, clearBotDraft, clearSubmittedBotDraft } from "./draftStorage";

test("TASK-1889: saved draft survives navigation without crossing users", () => {
  const rows = new Map<string, string>();
  const storage = {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => { rows.set(key, value); },
    removeItem: (key: string) => { rows.delete(key); },
  };
  saveBotDraft(storage, "user-one", { slug: "new-bot", form: { ...blankBotDraft(), name: "Unsaved", system_prompt: "Draft prompt", history_scope_override: true, history_scope: "none" } });
  assert.equal(loadBotDraft(storage, "user-one").form.name, "Unsaved");
  assert.equal(loadBotDraft(storage, "user-one").form.system_prompt, "Draft prompt");
  assert.equal(loadBotDraft(storage, "user-one").form.history_scope_override, true);
  assert.equal(loadBotDraft(storage, "user-one").form.history_scope, "none");
  assert.equal(loadBotDraft(storage, "user-two").form.name, "");
  clearBotDraft(storage, "user-one");
  assert.equal(loadBotDraft(storage, "user-one").slug, null);
});

test("TASK-1889: corrupt stored draft cannot crash editor or import unexpected profile fields", () => {
  const invalid = { getItem: () => JSON.stringify({ slug: "draft", form: { name: { corrupt: true } } }) };
  assert.equal(loadBotDraft(invalid, "user").form.name, "");
  const extra = { getItem: () => JSON.stringify({ slug: "draft", form: { name: "Draft", endpoint_id: 8, session_key: "not-owned" } }) };
  const restored = loadBotDraft(extra, "user");
  assert.equal(restored.form.name, "Draft");
  assert.equal("session_key" in restored.form, false);
  assert.equal(restored.form.endpoint_id, 8);
  const corruptCache = { getItem: () => JSON.stringify({ slug: "draft", form: { agent_prompt_cache_ttl: { value: { bad: true } } } }) };
  assert.equal(loadBotDraft(corruptCache, "user").form.agent_prompt_cache_ttl, null);
});

function memoryStorage() {
  const rows = new Map<string, string>();
  return {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => { rows.set(key, value); },
    removeItem: (key: string) => { rows.delete(key); },
  };
}

test("TASK-1889: a committed create clears the submitting user's matching draft after a user switch", () => {
  const storage = memoryStorage();
  const submitted = { slug: "new-bot", form: { ...blankBotDraft(), name: "A draft", system_prompt: "Prompt", endpoint_id: 17 } };
  const other = { slug: "other-bot", form: { ...blankBotDraft(), name: "B draft" } };
  saveBotDraft(storage, "user-a", submitted);
  saveBotDraft(storage, "user-b", other);
  // Success settles while B is selected: use captured owner A, not current B.
  assert.equal(clearSubmittedBotDraft(storage, "user-a", submitted), true);
  assert.equal(loadBotDraft(storage, "user-a").slug, null);
  assert.deepEqual(loadBotDraft(storage, "user-b"), other);
});

test("TASK-1889: late success never clears a newer owner draft or mismatched slug", () => {
  const storage = memoryStorage();
  const submitted = { slug: "new-bot", form: { ...blankBotDraft(), name: "Submitted", system_prompt: "Prompt" } };
  const newer = { ...submitted, form: { ...submitted.form, system_prompt: "Newer unsaved prompt" } };
  saveBotDraft(storage, "user-a", newer);
  assert.equal(clearSubmittedBotDraft(storage, "user-a", submitted), false);
  assert.deepEqual(loadBotDraft(storage, "user-a"), newer);
  const renamed = { ...submitted, slug: "later-draft" };
  saveBotDraft(storage, "user-a", renamed);
  assert.equal(clearSubmittedBotDraft(storage, "user-a", submitted), false);
  assert.deepEqual(loadBotDraft(storage, "user-a"), renamed);
});

test("TASK-1889: matching draft cleanup ignores field ordering and tolerates unavailable storage", () => {
  const storage = memoryStorage();
  const submitted = { slug: "new-bot", form: { ...blankBotDraft(), name: "Submitted", system_prompt: "Prompt" } };
  const reordered = { ...submitted, form: Object.fromEntries(Object.entries(submitted.form).reverse()) as typeof submitted.form };
  saveBotDraft(storage, "user-a", reordered);
  assert.equal(clearSubmittedBotDraft(storage, "user-a", submitted), true);
  assert.equal(clearSubmittedBotDraft({ getItem: () => { throw new Error("Denied"); }, removeItem: () => { assert.fail("must not clear unreadable storage"); } }, "user-a", submitted), false);
});

test("TASK-3849: a resumed draft remembers whether its ID was typed or follows the name", () => {
  const storage = memoryStorage();
  const form = { ...blankBotDraft(), name: "Garden" };
  for (const slug of ["garden", null]) {
    saveBotDraft(storage, "user-a", { slug, form });
    assert.deepEqual(loadBotDraft(storage, "user-a"), { slug, form });
  }
  // Drafts saved before the ID could follow the name used "" for an untouched one.
  saveBotDraft(storage, "user-a", { slug: "", form });
  assert.equal(loadBotDraft(storage, "user-a").slug, null);
});
