import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import CredentialErrorCard, {
  CLAUDE_CREDENTIAL_ERROR_MARKER,
  CODEX_CREDENTIAL_ERROR_MARKER,
  detectCredentialError,
  credentialErrorProvider,
} from "./CredentialErrorCard";


test("detects the structured marker after prior retry text", () => {
  const text = [
    "⏳ Upstream unavailable (authentication_failed), retrying…",
    `${CLAUDE_CREDENTIAL_ERROR_MARKER} HTTP 401: OAuth access token has been revoked`,
  ].join("\n\n");

  assert.equal(detectCredentialError(text), true);
  assert.equal(credentialErrorProvider(text), "claude");
});

test("keeps legacy error-shaped credential failures compatible", () => {
  assert.equal(
    detectCredentialError("⚠️ Claude bridge error: OAuth access token has been revoked"),
    true,
  );
});

test("does not classify generic upstream exhaustion as credential failure", () => {
  assert.equal(
    detectCredentialError("❌ Upstream error after 10 retries: HTTP 529 overloaded_error"),
    false,
  );
});

test("does not fire when a bot merely discusses OAuth", () => {
  assert.equal(
    detectCredentialError("The OAuth access token may be revoked during rotation."),
    false,
  );
});

test("detects the codex credential expired marker", () => {
  const text = `${CODEX_CREDENTIAL_ERROR_MARKER} Codex OAuth failed — re-run codex login on echo`;
  assert.equal(detectCredentialError(text), true);
  assert.equal(credentialErrorProvider(text), "codex");
});

test("detects codex OAuth failed in error-shaped messages", () => {
  assert.equal(
    detectCredentialError("⚠️ bridge error: Codex OAuth failed — re-run codex login"),
    true,
  );
  assert.equal(
    credentialErrorProvider("⚠️ bridge error: Codex OAuth failed — re-run codex login"),
    "codex",
  );
});

test("does not fire when a bot writes the literal marker in prose", () => {
  // Live false positive (2026-08-26): Snark described the bridge fix in chat
  // and the card rendered under his ordinary reply.
  const prose = [
    "**What changed:**",
    "- `send_errors.py` — proxy credential failures now map provider→marker;",
    "  `openai_chatgpt` emits `[credential_expired:codex]` (the frontend's",
    "  existing \"Reconnect ChatGPT\" contract). The direct path still uses",
    "  `[credential_expired:claude]`.",
  ].join("\n");
  assert.equal(detectCredentialError(prose), false);
});

test("detects the marker in the TASK-790 partial + turn-failed shape", () => {
  const text = [
    "Here's the first half of a normal streamed reply that died mid-turn.",
    `⚠️ Turn failed — claude-code error: ${CODEX_CREDENTIAL_ERROR_MARKER} HTTP 401: token expired. If the bot doesn't start again by itself, say "continue".`,
  ].join("\n\n");
  assert.equal(detectCredentialError(text), true);
  assert.equal(credentialErrorProvider(text), "codex");
});

test("credentialErrorProvider returns null for unknown providers", () => {
  assert.equal(
    credentialErrorProvider("⚠️ Claude bridge error: OAuth access token has been revoked"),
    null,
  );
});

test("ChatGPT credential card offers an inline reconnect, not a dead link", () => {
  const html = renderToStaticMarkup(
    React.createElement(CredentialErrorCard, { provider: "codex" }),
  );
  assert.match(html, /<button[^>]*>Reconnect ChatGPT<\/button>/);
  assert.doesNotMatch(html, /href="\/tools\/settings\/quotas"/);
});

test("a later Claude account's marker points recovery at that account", () => {
  const text = "[credential_expired:claude-2] OAuth token has expired";
  assert.equal(detectCredentialError(text), true);
  assert.equal(credentialErrorProvider(text), "claude-2");
});
