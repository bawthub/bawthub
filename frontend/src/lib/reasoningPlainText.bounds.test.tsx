import assert from "node:assert/strict";
import { mock, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reasoningPlainText as strip } from "./reasoningPlainText";

const inputs: string[] = [];
mock.module("./reasoningPlainText", { namedExports: { reasoningPlainText(content: string) {
  inputs.push(content);
  return strip(content);
} } });
test("live streamed frames strip only the displayed 8k tail, never the retained history or bursts", async () => {
  const { ReasoningBody, LIVE_REASONING_MAX_CHARS } = await import("../app/chat/reasoning/ReasoningBody");
  const raw = `EARLIER_ONLY\n${"**Checking** with `code`.\n".repeat(8000)}`;
  for (let end = 10000; end < raw.length; end += 10000) {
    const snapshot = raw.slice(0, end);
    renderToStaticMarkup(<ReasoningBody reasoning={snapshot} reasoningBursts={[raw, raw]} streaming className="body" />);
    assert.equal(inputs.at(-1), snapshot.slice(-LIVE_REASONING_MAX_CHARS));
  }
  assert.ok(inputs.length > 10);
  assert.ok(inputs.every(input => input.length <= LIVE_REASONING_MAX_CHARS && !input.includes("EARLIER_ONLY")));
  assert.ok(raw.includes("**Checking**"));
});
