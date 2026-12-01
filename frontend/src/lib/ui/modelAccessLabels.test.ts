import assert from "node:assert/strict";
import { test } from "node:test";

import { accessUseLabel, connectionLabel } from "./modelAccessLabels";

const cases = [
  ["anthropic-messages", "api-key", "Claude agents · API key"],
  ["anthropic-messages", "oauth", "Claude agents · Subscription"],
  ["responses", "api-key", "Agents · API key"],
  ["responses", "oauth", "Agents · ChatGPT subscription"],
  ["chat-completions", "api-key", "Chat bots"],
] as const;

test("subscription connections have distinct credential labels, not duplicate use labels", () => {
  const connection = { provider_id: "chatgpt-app", label: "ChatGPT app", state: "ok", detail: null, connected: true };
  assert.equal(connectionLabel({ key: "openai-chatgpt-app", connection }), "ChatGPT app");
  assert.equal(connectionLabel({ key: "openai-oauth", connection: { ...connection, provider_id: "codex", label: "Codex (ChatGPT)" } }), "Codex (ChatGPT)");
});

for (const [protocol, auth_mechanism, expected] of cases) {
  test(`${protocol} / ${auth_mechanism} has the expected access label`, () => {
    assert.equal(accessUseLabel({ protocol, auth_mechanism }), expected);
  });
}

test("Anthropic API and subscription routes have distinct labels", () => {
  assert.notEqual(
    accessUseLabel({ protocol: "anthropic-messages", auth_mechanism: "api-key" }),
    accessUseLabel({ protocol: "anthropic-messages", auth_mechanism: "oauth" }),
  );
});
