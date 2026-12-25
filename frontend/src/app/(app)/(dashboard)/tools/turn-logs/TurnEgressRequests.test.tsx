import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TurnEgressRequests from "./TurnEgressRequests";

const base = { id: "t1", created_at: "2026-11-15T19:40:00Z" };
const html = (detail: object) =>
  renderToStaticMarkup(createElement(TurnEgressRequests, { detail } as never)).replace(/&quot;/g, '"');

test("states the capture limits when nothing was captured", () => {
  const out = html(base);
  assert.match(out, /Native Anthropic bots call the provider directly/);
  assert.match(out, /hidden preamble/);
  assert.match(out, /No provider request was captured for this turn\./);
});

test("shows retained bodies and size-only calls", () => {
  const out = html({ ...base, egress_requests: [
    { seq: 1, attempt: 1, provider: "openai", transport: "lite_ws", body_bytes: 900, body_sha256: "a".repeat(64), body_state: "superseded", captured_at: "x" },
    { seq: 2, attempt: 2, provider: "openai", body_bytes: 1200, body_sha256: "b".repeat(64), body_state: "retained", captured_at: "y", body: { model: "gpt-x" } },
    { seq: 3, attempt: 1, provider: "openai", body_bytes: 700, body_sha256: "c".repeat(64), body_state: "expired", captured_at: "z" },
  ] });
  assert.match(out, /Call 1 · openai \/ lite_ws · 900 bytes · body not kept/);
  assert.match(out, /Call 2, retry 2 .* full body kept/);
  assert.match(out, /Call 3 · openai · 700 bytes · body deleted after its keep time/);
  assert.match(out, /"model": "gpt-x"/);
});
