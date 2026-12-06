import assert from "node:assert/strict";
import { test } from "node:test";
import { bridgesLabel } from "./builtInServers";

test("main-only bridges show just the bridge name", () => {
  assert.equal(bridgesLabel([
    { harness: "claude", backend: "claude-code", slot: "mansion" },
    { harness: "codex", backend: "codex", slot: "mansion" },
  ]), "Claude bridge · Codex bridge");
});

test("houses are listed beside main, once each", () => {
  assert.equal(bridgesLabel([
    { harness: "claude", backend: "claude-code", slot: "mansion" },
    { harness: "claude", backend: "claude-code", slot: "house-a" },
    { harness: "claude", backend: "claude-code-alt", slot: "house-a" },
  ]), "Claude bridge (main, house-a)");
});
