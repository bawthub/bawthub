import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { BotProfileDetail } from "@/app/tools/api";
import { toForm } from "./botForm";
import { profilePayload } from "./botPayload";

const profile: BotProfileDetail = {
  slug: "sample",
  name: "Sample",
  system_prompt: "",
  endpoint_id: 12,
  harness: "chat",
  tags: ["chat"],
  agent_backend_config: {},
};

const draft = () => toForm(profile);

test("TASK-2567: bot settings PATCH never resends the editor's stale identity snapshot", () => {
  const existing = { ...profile, description: "Old description", color: "amber", avatar: "A" };
  const form = toForm(existing);
  const payload = profilePayload({ ...form, system_prompt: "New prompt" }, existing, form, "operator");
  for (const key of ["name", "description", "color", "avatar"]) assert.ok(!Object.hasOwn(payload, key), key);
  const profileEditedElsewhere = { name: "New name", description: "", color: "#173456", avatar: null };
  assert.deepEqual({ ...profileEditedElsewhere, ...payload }, { ...payload, ...profileEditedElsewhere });
  assert.equal(payload.system_prompt, "New prompt");
});

test("TASK-1889: create serializes the complete draft and an explicit empty tag set", () => {
  const form = { ...draft(), tags: [], name: "New bot", endpoint_id: 21, default_model: "catalog-alias" };
  const payload = profilePayload(form, null, null, null);
  assert.equal(payload.name, "New bot");
  assert.equal(payload.endpoint_id, 21);
  assert.equal(payload.default_model, "catalog-alias");
  assert.deepEqual(payload.tags, []);
  assert.equal(payload.expected_tags, undefined);
  assert.equal(payload.agent_backend_config, null);
});

test("TASK-1889: creation refuses unreadable tags or a missing endpoint", () => {
  assert.throws(() => profilePayload({ ...draft(), tags: null }, null, null, null), /tags are unavailable/i);
  assert.throws(() => profilePayload({ ...draft(), tags: [], endpoint_id: null }, null, null, null), /compatible model/i);
});

test("TASK-1889: edit preserves bridge-owned state and only sends changed tags", () => {
  const existing = { ...profile, agent_backend: "claude-code", agent_backend_config: { session_key: "bridge-owned", session_model: "pinned", model: "legacy" } };
  const baseline = { ...toForm(existing), endpoint_id: 12 };
  const unchanged = profilePayload(baseline, existing, baseline, "operator");
  assert.equal(unchanged.tags, undefined);
  assert.deepEqual(unchanged.agent_backend_config, { session_key: "bridge-owned", session_model: "pinned" });
  const changed = profilePayload({ ...baseline, tags: [] }, existing, baseline, "operator");
  assert.deepEqual(changed.tags, []);
  assert.deepEqual(changed.expected_tags, ["chat"]);
});

test("TASK-1889: codex session key is editable while switching runtime drops old bridge state", () => {
  const existing = { ...profile, agent_backend: "claude-code", agent_backend_config: { session_key: "sdk-session", session_model: "old" } };
  const codexForm = { ...toForm(existing), agent_backend: "codex", harness: "codex", agent_session_key: "operator-chosen" };
  const switched = profilePayload(codexForm, existing, toForm(existing), null);
  assert.deepEqual(switched.agent_backend_config, { session_key: "operator-chosen" });
  const savedCodex = { ...existing, agent_backend: "codex", agent_backend_config: { session_key: "before", session_model: "pinned" } };
  const edited = profilePayload(codexForm, savedCodex, toForm(savedCodex), null);
  assert.deepEqual(edited.agent_backend_config, { session_key: "operator-chosen", session_model: "pinned" });
});

test("TASK-2836: the fallback pick is sent only when edited, so a stale tab can't clear it", () => {
  const existing = { ...profile, harness: "codex", agent_backend: "codex", endpoint_id: 20 };
  const baseline = toForm(existing);
  const untouched = profilePayload({ ...baseline, system_prompt: "New prompt" }, existing, baseline, null);
  assert.ok(!Object.hasOwn(untouched, "secondary_endpoint_id"));
  const picked = profilePayload({ ...baseline, secondary_endpoint_id: 11 }, existing, baseline, null);
  assert.equal(picked.secondary_endpoint_id, 11);
  const cleared = profilePayload({ ...baseline, secondary_endpoint_id: null },
    existing, { ...baseline, secondary_endpoint_id: 11 }, null);
  assert.equal(cleared.secondary_endpoint_id, null);
  // Moving the primary onto the stored fallback clears it in the same save.
  const stored = { ...baseline, secondary_endpoint_id: 11 };
  const promoted = profilePayload({ ...stored, endpoint_id: 11 }, existing, stored, null);
  assert.equal(promoted.secondary_endpoint_id, null);
});
