import assert from "node:assert/strict";
import test from "node:test";

import { normalizeRawToolCalls } from "./normalizeRawToolCalls";

test("turn-log tool cards use each call's source start time", () => {
  const calls = normalizeRawToolCalls({
    turnId: "turn-1",
    messageId: "turn-1",
    createdAt: "2026-08-01T12:12:29.437Z",
    calls: [
      { name: "Read", started_at: 1785600752.5, duration_ms: 125 },
      { name: "Bash", started_at: 1785600764.75, duration_ms: 250 },
    ],
  });

  assert.equal(calls[0]?.createdAt, "2026-08-01T16:12:32.500Z");
  assert.equal(calls[1]?.createdAt, "2026-08-01T16:12:44.750Z");
  assert.equal(calls[0]?.durationMs, 125);
  assert.equal(calls[1]?.durationMs, 250);
});

test("legacy tool rows fall back to the turn timestamp", () => {
  const calls = normalizeRawToolCalls({
    turnId: "turn-legacy",
    messageId: "turn-legacy",
    createdAt: "2026-08-01T12:12:29.437Z",
    calls: [{ name: "Read" }],
  });

  assert.equal(calls[0]?.createdAt, "2026-08-01T12:12:29.437Z");
});
