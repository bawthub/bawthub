import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("chat approval delegates its request-bound continuation exactly once", () => {
  const source = readFileSync(new URL("./ApprovalCard.tsx", import.meta.url), "utf8");
  assert.match(source, /dispatch_continuation:\s*true/);
  assert.doesNotMatch(source, /\.startStream\(/);
});

test("Hono preserves explicit continuation ownership across the proxy", () => {
  const source = readFileSync(new URL("../../../server/routes/chat.ts", import.meta.url), "utf8");
  assert.match(source, /dispatch_continuation:\s*body\.dispatch_continuation\s*\?\?\s*body\.dispatchContinuation/);
});
