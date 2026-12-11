import assert from "node:assert/strict";
import test from "node:test";

import { addSources } from "./useAddVoice";

// TASK-2658: Add voice offers only sources the install can run, and says why the rest are missing.
const cpuOnly = [
  { name: "moshi", configured: true, healthy: false },
  { name: "azure", configured: false, healthy: false },
  { name: "grok", configured: false, healthy: false },
  { name: "pocket", configured: true, healthy: true, extras: { cloning: false } },
];

test("a preset-only CPU install is offered nothing it can't run, with one reason each", () => {
  const s = addSources(cpuOnly, true);
  assert.deepEqual([s.moshiOn, s.pocketCloneOn, s.azureOn, s.grokOn], [false, false, false, false]);
  assert.deepEqual(s.unavailable, [
    "Moshi voices need a Moshi voice server. To use one on another machine, add it in Settings › Integrations › Moshi server.",
    "Azure voices need Azure Speech connected first.",
    "Grok voices need xAI connected first.",
  ]);
  assert.doesNotMatch(s.unavailable.join(" "), /\bthe (user|operator)\b/i);
});

test("a fully set-up install is offered everything, with no notes", () => {
  const s = addSources([
    { name: "moshi", configured: true, healthy: true },
    { name: "azure", configured: true, healthy: true },
    { name: "grok", configured: true, healthy: true },
    { name: "pocket", configured: true, healthy: true, extras: { cloning: true } },
  ], true);
  assert.deepEqual([s.moshiOn, s.pocketCloneOn, s.azureOn, s.grokOn], [true, true, true, true]);
  assert.deepEqual(s.unavailable, []);
});

test("cloning stays offered when an older backend doesn't report it", () => {
  assert.equal(addSources([{ name: "pocket", configured: true, healthy: true }], true).pocketCloneOn, true);
});

test("cloning isn't mentioned when Pocket itself is off", () => {
  assert.equal(addSources(cpuOnly, false).unavailable.some((r) => r.startsWith("Copying")), false);
});

test("unknown provider status takes nothing away and says nothing", () => {
  const s = addSources(null, true);
  assert.equal(s.moshiOn, true);
  assert.equal(s.pocketCloneOn, true);
  assert.deepEqual(s.unavailable, []);
});

test("an idle-sleeping Moshi stays offered; an awake unreachable one doesn't", () => {
  const moshi = (power: string) => addSources([{ name: "moshi", configured: true, healthy: false, extras: { power } }], false).moshiOn;
  assert.equal(moshi("asleep"), true);
  assert.equal(moshi("awake"), false);
});

test("a configured but unreachable Grok is described as unreachable", () => {
  assert.ok(addSources([{ name: "grok", configured: true, healthy: false }], false).unavailable
    .includes("Grok voices aren't reachable right now."));
});
