/** TASK-2942: which `secret_request` calls open a secret form. */
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { isSecretRequestName, keyRefusedMessage, keySavedMessage, savedSecretMessage, secretRequest } from "./secretRequest";
import { describeExpiry, expiryChoice } from "@/lib/botSecrets";

const call = (over: Partial<ToolActivityCall>): ToolActivityCall => ({
  name: "mcp__bawthub__secret_request",
  status: "completed",
  arguments: { name: "api-key", purpose: "Fixture service login", expires: "1d" },
  result: JSON.stringify({ status: "requested", name: "api-key", already_stored: false, read_with: "bawt-secret api-key" }),
  ...over,
} as ToolActivityCall);

test("recognizes the tool on any MCP server", () => {
  assert.equal(isSecretRequestName("mcp__bawthub__secret_request"), true);
  assert.equal(isSecretRequestName("mcp__other__secret_request"), true);
  assert.equal(isSecretRequestName("secret_requests"), false);
});

test("a completed request opens the form with its purpose and expiry", () => {
  assert.deepEqual(secretRequest(call({})), {
    name: "api-key", purpose: "Fixture service login", expiry: "1d", alreadyStored: false, providerKey: null, email: null,
  });
});

test("pending, failed, refused or malformed calls open nothing", () => {
  assert.equal(secretRequest(call({ status: "pending" })), null);
  assert.equal(secretRequest(call({ error: true })), null);
  assert.equal(secretRequest(call({ result: JSON.stringify({ status: "unauthorized", name: "api-key" }) })), null);
  assert.equal(secretRequest(call({ result: JSON.stringify({ status: "requested", name: "Bad Name" }) })), null);
});

test("an unknown expiry falls back to never", () => {
  assert.equal(expiryChoice("2w"), "never");
  assert.equal(secretRequest(call({ arguments: { name: "api-key", purpose: "x", expires: "2w" } }))?.expiry, "never");
});

test("the wake message names the secret and nothing else", () => {
  assert.equal(savedSecretMessage("api-key"), "Saved secret `api-key`.");
});

test("expiry text", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  assert.equal(describeExpiry(null, now), "never expires");
  assert.equal(describeExpiry("2026-01-01T12:30:00Z", now), "expires in 30 min");
  assert.equal(describeExpiry("2026-01-01T15:00:00Z", now), "expires in 3 h");
  assert.equal(describeExpiry("2026-01-01T11:00:00Z", now), "expired");
});

test("a provider's key names where it goes and what it replaces", () => {
  const asked = (more: object) => secretRequest(call({ result: JSON.stringify({
    status: "requested", name: "api-key", provider_id: "sample-api", provider: "Sample API", key_name: "Account 1", ...more }) }))?.providerKey;
  assert.deepEqual(asked({}), { providerId: "sample-api", provider: "Sample API", keyName: "Account 1", replaces: null });
  assert.deepEqual(asked({ replaces_last4: "2222", replaces_since: "2026-01-01" })?.replaces, { last4: "2222", since: "2026-01-01" });
});

test("what the bot is told keeps names and the provider's words in backticks", () => {
  const key = { providerId: "sample-api", provider: "Sample API", keyName: "use `my` key", replaces: null };
  assert.equal(keySavedMessage(key, "1111"), "The Sample API key `use my key` is connected. It ends in 1111.");
  assert.equal(keyRefusedMessage({ ...key, keyName: "Sample API" }, "No `such`\nkey"),
    "The Sample API key is not connected: `No such key`");
});
