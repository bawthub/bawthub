import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { BotProfileDetail } from "@/app/tools/api";
import { toForm } from "./botForm";
import { profilePayload } from "./botPayload";
import { runtimeFields, withRemoteRuntime } from "./runtimeSwitch";

const chat: BotProfileDetail = {
  slug: "sample", name: "Sample", system_prompt: "Hi", endpoint_id: 1, default_model: "chat-model", harness: "chat", tags: [],
};
const agent: BotProfileDetail = {
  ...chat, endpoint_id: 2, default_model: "agent-model", harness: "codex", agent_backend: "codex", secondary_endpoint_id: 9,
};
const remote = runtimeFields(toForm(agent));

test("a clean editor follows a runtime change made elsewhere and stays clean", () => {
  const form = toForm(chat);
  const next = withRemoteRuntime(form, form, remote);
  assert.deepEqual(next.form, toForm(agent));
  assert.equal(next.form, next.baseline);
});

test("an unrelated unsaved edit survives a runtime change made elsewhere", () => {
  const baseline = toForm(chat);
  const next = withRemoteRuntime({ ...baseline, system_prompt: "Edited" }, baseline, remote);
  assert.equal(next.form.endpoint_id, 2);
  assert.deepEqual(profilePayload(next.form, agent, next.baseline, null), { system_prompt: "Edited" });
});

test("an unsaved model pick is kept over one made elsewhere", () => {
  const baseline = toForm(chat);
  const next = withRemoteRuntime({ ...baseline, endpoint_id: 5, default_model: "mine" }, baseline, remote);
  assert.equal(next.form.endpoint_id, 5);
  assert.equal(next.baseline.endpoint_id, 2);
});

test("a runtime switch always names the fallback, since the API drops an omitted one", () => {
  const baseline = toForm(agent);
  const form = { ...baseline, agent_backend: "claude-code", harness: "claude-code", endpoint_id: 3, default_model: "other" };
  assert.equal(profilePayload(form, agent, baseline, null).secondary_endpoint_id, 9);
  assert.ok(!Object.hasOwn(profilePayload({ ...baseline, system_prompt: "x" }, agent, baseline, null), "secondary_endpoint_id"));
});
