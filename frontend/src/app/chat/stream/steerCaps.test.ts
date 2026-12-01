import assert from "node:assert/strict";
import test from "node:test";

import {
  composerSubmitMode,
  describeSteerRefusal,
  legacySteerCaps,
  parseSteerCaps,
  resolveSteerCaps,
  runSteerRefusal,
  steerRefusalCode,
} from "./steerCaps";

const names = (caps: ReadonlySet<string> | null) => (caps ? [...caps].sort() : null);

test("parseSteerCaps keeps known names; a missing field is null, an empty list is no caps", () => {
  assert.deepEqual(names(parseSteerCaps(["now", "next", "teleport", 3, null])), ["next", "now"]);
  assert.deepEqual(names(parseSteerCaps([])), []);
  assert.equal(parseSteerCaps(undefined), null);
  assert.equal(parseSteerCaps("next"), null);
});

test("resolveSteerCaps prefers reported caps over the backend fallback", () => {
  assert.deepEqual(names(resolveSteerCaps(["next"], "codex")), ["next"]);
  assert.deepEqual(names(resolveSteerCaps([], "claude-code")), []);
});

test("an llm-bawt without caps implies all of them only for its claude-code backend", () => {
  assert.deepEqual(names(resolveSteerCaps(undefined, " Claude-Code ")), ["cancel_queued", "escalate", "next", "now"]);
  assert.deepEqual(names(resolveSteerCaps(undefined, "codex")), []);
  assert.deepEqual(names(resolveSteerCaps(undefined, null)), []);
});

test("steerRefusalCode mirrors llm-bawt's refusal codes", () => {
  assert.equal(steerRefusalCode(new Set()), "steer_unsupported_transport");
  assert.equal(steerRefusalCode(new Set(["now"])), "steer_unsupported_transport");
  assert.equal(steerRefusalCode(new Set(["next"])), null);
  assert.equal(steerRefusalCode(new Set(["next"]), "now"), "steer_priority_unsupported");
  assert.equal(steerRefusalCode(new Set(["next", "now"]), "now"), null);
});

test("runSteerRefusal: the run's caps decide; the hint only fills in for a run without caps", () => {
  assert.equal(runSteerRefusal(new Set(["next"]), new Set()), null);
  assert.equal(runSteerRefusal(new Set(), new Set(["next"])), "steer_unsupported_transport");
  assert.equal(runSteerRefusal(null, new Set()), "steer_unsupported_transport");
  assert.equal(runSteerRefusal(null, new Set(["next"]), "now"), "steer_priority_unsupported");
  assert.equal(runSteerRefusal(null, null), null);
});

test("composerSubmitMode: steer one steerable turn, queue behind an unsteerable one", () => {
  const mode = (isAgentBot: boolean, canSteer: boolean, activeTurnCount: number) =>
    composerSubmitMode({ isAgentBot, canSteer, activeTurnCount });
  assert.equal(mode(false, false, 1), "send");
  assert.equal(mode(true, true, 0), "send");
  assert.equal(mode(true, false, 0), "send");
  assert.equal(mode(true, true, 1), "steer");
  assert.equal(mode(true, true, 2), "send");
  assert.equal(mode(true, false, 1), "queue");
  assert.equal(mode(true, false, 2), "queue");
});

test("describeSteerRefusal words capability codes and passes other details through", () => {
  assert.match(describeSteerRefusal("steer_unsupported_transport"), /until it ends/);
  assert.match(describeSteerRefusal("steer_priority_unsupported"), /interrupted/);
  assert.equal(describeSteerRefusal("active_run_mismatch"), "active_run_mismatch");
});

test("TASK-774: images need the run's `images` capability; legacy claude-code runs lack it", () => {
  const withImages = new Set(["next", "images"] as const);
  assert.equal(runSteerRefusal(withImages, null, "next", true), null);
  assert.equal(runSteerRefusal(new Set(["next"] as const), null, "next", true), "steer_images_unsupported");
  assert.equal(runSteerRefusal(new Set(["next"] as const), null, "next", false), null);
  assert.equal(legacySteerCaps("claude-code").has("images"), false);
  assert.equal(parseSteerCaps(["images", "next"])?.has("images"), true);
});
