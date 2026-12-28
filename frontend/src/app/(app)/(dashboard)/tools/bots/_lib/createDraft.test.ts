import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ModelEndpoint } from "@/app/tools/api";
import { NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import { blankBotDraft, createDraftPayload, draftIssues, draftSlug, STARTER_PROMPT } from "./createDraft";

const none: ReadonlySet<string> = new Set();
const eligible = { id: 17, model_key: "catalog-model", harness: "chat", eligibility: { eligible: true } } as ModelEndpoint;
const ready = () => ({ ...blankBotDraft(), name: "A new bot", system_prompt: "  A deliberate prompt.\n", endpoint_id: 17, default_model: "catalog-model" });

test("TASK-1889: new draft has no prompt, no endpoint and no selected bot overrides", () => {
  const draft = blankBotDraft();
  assert.equal(draft.name, "");
  assert.equal(draft.system_prompt, "");
  assert.equal(draft.endpoint_id, null);
  assert.equal(draft.agent_prompt_cache_ttl, null);
  assert.equal(draft.history_scope_override, false);
  assert.deepEqual(draft.tags, []);
});

test("TASK-1889: atomic create has top-level required profile, preserves prompt and inherits untouched settings", () => {
  const payload = createDraftPayload("  new-bot ", ready(), [eligible], none);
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
  const payload = createDraftPayload("new-bot", form, [{ ...eligible, harness: "claude-code" }], none);
  assert.deepEqual(payload.runtime_settings, {
    history_scope: "none", session_memory_continuity: false,
    prompt_cache_ttl: "1h",
  });
  assert.deepEqual(createDraftPayload("new-bot", { ...ready(), ...form, agent_backend: "default", harness: "chat" }, [eligible], none).runtime_settings,
    { history_scope: "none", session_memory_continuity: false });
  assert.equal(createDraftPayload("new-bot", { ...ready(), history_scope: "none" }, [eligible], none).runtime_settings, undefined);
  assert.throws(() => createDraftPayload("new-bot", { ...form, agent_prompt_cache_ttl: { value: null } }, [{ ...eligible, harness: "claude-code" }], none), /choose Inherit, 5 minutes or 1 hour/);
});

test("TASK-3996: a new agent's timeout is created as its setting; Chat has none", () => {
  const agent = { ...ready(), agent_backend: "claude-code", harness: "claude-code", agent_timeout: " 90 " };
  const routes = [{ ...eligible, harness: "claude-code" }];
  const payload = createDraftPayload("new-bot", agent, routes, none);
  assert.deepEqual(payload.runtime_settings, { timeout_seconds: 90 });
  assert.ok(!Object.hasOwn(payload.agent_backend_config ?? {}, "timeout_seconds"));
  assert.equal(createDraftPayload("new-bot", { ...agent, agent_timeout: "" }, routes, none).runtime_settings, undefined);
  assert.equal(createDraftPayload("new-bot", { ...ready(), agent_timeout: "90" }, [eligible], none).runtime_settings, undefined);
  for (const bad of ["0", "-5", "1.5"]) {
    assert.throws(() => createDraftPayload("new-bot", { ...agent, agent_timeout: bad }, routes, none), /whole number of seconds/);
  }
});

test("TASK-1889: draft fails closed on missing required fields or incompatible routes", () => {
  const form = ready();
  assert.throws(() => createDraftPayload("new-bot", form, undefined, none), /hasn't loaded/);
  assert.throws(() => createDraftPayload("new-bot", form, [], none), /can't be used/);
  assert.throws(() => createDraftPayload("new-bot", form, [{ ...eligible, eligibility: { eligible: false } } as ModelEndpoint], none), /can't be used/);
  assert.throws(() => createDraftPayload("new-bot", { ...form, harness: "codex" }, [eligible], none), /can't be used/);
  assert.throws(() => createDraftPayload("new-bot", { ...form, default_model: "wrong" }, [eligible], none), /can't be used/);
  assert.throws(() => createDraftPayload("new-bot", { ...form, endpoint_id: null }, [eligible], none), /Choose a model/);
  assert.throws(() => createDraftPayload("new-bot", { ...form, tags: null }, [eligible], none), /tags are unavailable/i);
  assert.throws(() => createDraftPayload("new-bot", { ...form, name: " " }, [eligible], none), /name/i);
  assert.throws(() => createDraftPayload("bad slug", form, [eligible], none), { message: NEW_BOT_SLUG_RULE });
});

test("TASK-3185: an outside-agent identity (external + inactive) is created with no model; others still need one", () => {
  const outside = { ...ready(), endpoint_id: null, default_model: "", tags: ["external", "inactive"] };
  const payload = createDraftPayload("outside", outside, [eligible], none);
  assert.equal(payload.endpoint_id, null);
  assert.deepEqual(payload.tags, ["external", "inactive"]);
  assert.throws(() => createDraftPayload("active-outside", { ...outside, tags: ["external"] }, [eligible], none), /model/);
  assert.throws(() => createDraftPayload("plain", { ...outside, tags: [] }, [eligible], none), /model/);
});

test("TASK-3861: a bot created without a prompt gets the starter prompt", () => {
  assert.equal(createDraftPayload(null, { ...ready(), system_prompt: "\n  " }, [eligible], none).system_prompt, STARTER_PROMPT);
});

test("TASK-3861: a bot created without a colour keeps the one its picture was shown in", () => {
  assert.equal(createDraftPayload(null, ready(), [eligible], none).color, "slate");
});

test("TASK-3849: every missing field is reported at once, in the order it appears", () => {
  assert.deepEqual(Object.keys(draftIssues("", blankBotDraft(), [eligible], none)), ["name", "model", "slug"]);
  assert.deepEqual(draftIssues("new-bot", { ...ready(), system_prompt: " " }, [eligible], none), {});
});

test("TASK-3849: the bot ID follows the name until the user types their own", () => {
  assert.equal(draftSlug(null, "Garden Helper", none), "garden-helper");
  // A typed ID stays put even while the name passes through a matching value.
  for (const name of ["Garden Bot", "Garden", "Garden Helper"]) assert.equal(draftSlug("garden", name, none), "garden");
});

test("TASK-3861: a followed ID steps past a bot that has it; a typed one is refused", () => {
  const used = new Set(["a-new-bot"]);
  assert.equal(createDraftPayload(null, ready(), [eligible], used).slug, "a-new-bot-2");
  assert.equal(draftIssues("A-New-Bot", ready(), [eligible], used).slug, "Another bot already has this ID.");
});

test("TASK-4471: a new agent's compact size is created as its setting, within what its model holds", () => {
  const agent = { ...ready(), agent_backend: "claude-code", harness: "claude-code", agent_compact_size: "500000" };
  const routes = [{ ...eligible, harness: "claude-code", default_context_window: 1_000_000 }];
  assert.deepEqual(createDraftPayload("new-bot", agent, routes, none).runtime_settings, { agent_compact_size: 500_000 });
  assert.equal(createDraftPayload("new-bot", { ...agent, agent_compact_size: "" }, routes, none).runtime_settings, undefined);
  assert.equal(createDraftPayload("new-bot", { ...ready(), agent_compact_size: "500000" }, [eligible], none).runtime_settings, undefined);
  assert.deepEqual(createDraftPayload("new-bot", { ...agent, agent_compact_size: "0" }, routes, none).runtime_settings, { agent_compact_size: 0 });
  assert.match(draftIssues(null, { ...agent, agent_compact_size: "99999" }, routes, none).compact ?? "", /at least 100,000 tokens/);
  assert.match(draftIssues(null, agent, [{ ...routes[0]!, context_window_override: 400_000 }], none).compact ?? "", /holds up to 400,000 tokens/);
});
