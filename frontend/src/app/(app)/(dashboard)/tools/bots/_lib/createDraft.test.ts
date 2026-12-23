import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ModelEndpoint } from "@/app/tools/api";
import { blankBotDraft, botSlugFromName, createDraftPayload, draftIssues, draftSlug, STARTER_PROMPT } from "./createDraft";

const eligible = { id: 17, model_key: "catalog-model", harness: "chat", eligibility: { eligible: true } } as ModelEndpoint;
const ready = () => ({ ...blankBotDraft(), name: "A new bot", system_prompt: "  A deliberate prompt.\n", endpoint_id: 17, default_model: "catalog-model" });

test("TASK-1889: new draft has only the starter prompt, has no endpoint and no selected bot overrides", () => {
  const draft = blankBotDraft();
  assert.equal(draft.name, "");
  assert.equal(draft.system_prompt, STARTER_PROMPT);
  assert.equal(draft.endpoint_id, null);
  assert.equal(draft.agent_prompt_cache_ttl, null);
  assert.equal(draft.history_scope_override, false);
  assert.deepEqual(draft.tags, []);
});

test("TASK-1889: atomic create has top-level required profile, preserves prompt and inherits untouched settings", () => {
  const payload = createDraftPayload("  new-bot ", ready(), [eligible]);
  assert.equal(payload.slug, "new-bot");
  assert.equal(payload.endpoint_id, 17);
  assert.deepEqual(payload.tags, []);
  assert.equal(payload.name, "A new bot");
  assert.equal(payload.system_prompt, "  A deliberate prompt.\n");
  assert.equal("profile" in payload, false);
  assert.equal("expected_tags" in payload, false);
  assert.equal("updated_by" in payload, false);
  assert.equal(payload.runtime_settings, undefined);
});

test("TASK-1889: only explicit applicable runtime overrides are sent, with the registry TTL key", () => {
  const form = { ...ready(), agent_backend: "claude-code", harness: "claude-code",
    agent_prompt_cache_ttl: { value: "1h" }, history_scope_override: true, history_scope: "none" };
  const payload = createDraftPayload("new-bot", form, [{ ...eligible, harness: "claude-code" }]);
  assert.deepEqual(payload.runtime_settings, {
    history_scope: "none", session_memory_continuity: false,
    prompt_cache_ttl: "1h",
  });
  assert.deepEqual(createDraftPayload("new-bot", { ...ready(), ...form, agent_backend: "default", harness: "chat" }, [eligible]).runtime_settings,
    { history_scope: "none", session_memory_continuity: false });
  assert.equal(createDraftPayload("new-bot", { ...ready(), history_scope: "none" }, [eligible]).runtime_settings, undefined);
  assert.throws(() => createDraftPayload("new-bot", { ...form, agent_prompt_cache_ttl: { value: null } }, [{ ...eligible, harness: "claude-code" }]), /choose Inherit, 5m or 1h/);
});

test("TASK-1889: draft fails closed on missing required fields or incompatible routes", () => {
  const form = ready();
  assert.throws(() => createDraftPayload("new-bot", form, undefined), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", form, []), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", form, [{ ...eligible, eligibility: { eligible: false } } as ModelEndpoint]), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, harness: "codex" }, [eligible]), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, default_model: "wrong" }, [eligible]), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, endpoint_id: null }, [eligible]), /compatible model/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, tags: null }, [eligible]), /tags are unavailable/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, name: " " }, [eligible]), /name/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, system_prompt: "\n  " }, [eligible]), /system prompt/i);
  assert.throws(() => createDraftPayload("bad slug", form, [eligible]), /Enter an ID/);
});

test("TASK-3185: an outside-agent identity (external + inactive) is created with no model; others still need one", () => {
  const outside = { ...ready(), endpoint_id: null, default_model: "", tags: ["external", "inactive"] };
  const payload = createDraftPayload("outside", outside, [eligible]);
  assert.equal(payload.endpoint_id, null);
  assert.deepEqual(payload.tags, ["external", "inactive"]);
  assert.throws(() => createDraftPayload("active-outside", { ...outside, tags: ["external"] }, [eligible]), /model/);
  assert.throws(() => createDraftPayload("plain", { ...outside, tags: [] }, [eligible]), /model/);
});

test("TASK-3849: every missing required field is reported at once", () => {
  assert.deepEqual(Object.keys(draftIssues("", blankBotDraft(), [eligible])), ["name", "slug", "model"]);
  assert.deepEqual(Object.keys(draftIssues("new-bot", { ...ready(), system_prompt: " " }, [eligible])), ["prompt"]);
  assert.deepEqual(draftIssues("new-bot", ready(), [eligible]), {});
});

test("TASK-3849: the bot ID follows the name until the user types their own", () => {
  assert.equal(botSlugFromName("  José's 2nd Garden Helper! "), "joses-2nd-garden-helper");
  assert.equal(botSlugFromName("42 Things"), "things");
  assert.equal(botSlugFromName("花"), "");
  assert.equal(draftSlug(null, "Garden"), "garden");
  assert.equal(draftSlug(null, "Garden Helper"), "garden-helper");
  // A typed ID stays put even while the name passes through a matching value.
  for (const name of ["Garden Bot", "Garden", "Garden Helper"]) assert.equal(draftSlug("garden", name), "garden");
});
