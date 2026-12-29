import assert from "node:assert/strict";
import test from "node:test";
import { formatModelName, modelSlug, visibleModelSlug } from "./modelLabel";

test("model label is opt-in and shows only the model slug", () => {
  assert.equal(visibleModelSlug("gpt-6-sol@openai-oauth", false), null);
  assert.equal(visibleModelSlug("gpt-6-sol@openai-oauth", true), "gpt-6-sol");
  assert.equal(visibleModelSlug("openai_chatgpt/gpt-6-sol", true), "gpt-6-sol");
  assert.equal(visibleModelSlug("openai_chatgpt/gpt-6-sol@openai-oauth", true), "gpt-6-sol");
});

test("vendor prefixes are stripped", () => {
  assert.equal(modelSlug("anthropic/claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(modelSlug("us.anthropic.claude-sonnet-5"), "claude-sonnet-5");
  assert.equal(modelSlug("anthropic.claude-sonnet-5"), "claude-sonnet-5");
});

test("unknown or blank model never adds a label", () => {
  assert.equal(visibleModelSlug(null, true), null);
  assert.equal(visibleModelSlug("  ", true), null);
  assert.equal(visibleModelSlug("@openai-oauth", true), null);
  assert.equal(visibleModelSlug("openai_chatgpt/", true), null);
});

test("model display drops provider namespace", () => {
  assert.equal(formatModelName("openai_chatgpt/gpt-5.6-sol"), "gpt-5.6-sol");
});
