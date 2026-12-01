import assert from "node:assert/strict";
import { test } from "node:test";
import { compactReasoningPreview } from "./reasoningPreview";

test("live reasoning preview retains the latest real text even after tool calls", () => {
  assert.equal(
    compactReasoningPreview("Checking the flow.\n\n- Running tests\n\nResults look good."),
    "Checking the flow.\nRunning tests\nResults look good.",
  );
});

test("reasoning preview leaves no-content fallback to the caller and bounds long text", () => {
  assert.equal(compactReasoningPreview("  \n  "), "");
  const preview = compactReasoningPreview("x".repeat(700));
  assert.equal(preview.length, 480);
  assert.ok(preview.startsWith("…"));
});

test("reasoning preview of a 50k stream matches the full-text result (TASK-2052)", () => {
  const body = Array.from({ length: 2_000 }, (_, i) => `- step ${i} of a long **local** reasoning trace`).join("\n");
  const preview = compactReasoningPreview(body);
  assert.ok(body.length > 50_000);
  assert.equal(preview, "step 1997 of a long local reasoning trace\nstep 1998 of a long local reasoning trace\nstep 1999 of a long local reasoning trace");
});
