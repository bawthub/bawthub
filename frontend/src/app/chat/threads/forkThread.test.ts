import { test } from "node:test";
import assert from "node:assert/strict";
import { canForkBackend } from "./forkThread";
import { sessionBackHref } from "@/lib/SessionBackLink";

test("only agent backends seeded from app history can fork", () => {
  assert.equal(canForkBackend("claude-code"), true);
  assert.equal(canForkBackend("codex"), true);
  assert.equal(canForkBackend(null), false);
  assert.equal(canForkBackend("openai"), false);
});

test("back link can target the fork point", () => {
  assert.equal(sessionBackHref("b", "s 1", "m/1"), "/chat/b/s%201?message=m%2F1");
  assert.equal(sessionBackHref("b", null, "m1"), "/chat/b?message=m1");
  assert.equal(sessionBackHref("b", "s"), "/chat/b/s");
});
