import assert from "node:assert/strict";
import test from "node:test";
import { bawthubVoiceGroups, currentDefaultVoice, describeVoice, type EngineStatus } from "./bawthubVoices";

const pocketVoices = [{ id: "pocket:bawthub-male" }, { id: "alba" }, { id: "pocket:bawthub-female" }];
const all = [{ id: "bawthub-female" }, { id: "bawthub-male" }, ...pocketVoices];
const engine = (name: string, healthy = true, power?: string, configured = true): EngineStatus =>
  ({ name, configured, healthy, extras: power ? { power } : {} });
const shape = (groups: ReturnType<typeof bawthubVoiceGroups>) => groups.map((g) => [g.engine, g.state, g.voices.map((v) => v.id)]);
const MOSHI = ["bawthub-female", "bawthub-male"];
const POCKET = ["pocket:bawthub-female", "pocket:bawthub-male"];

test("both engines ready: each offers its own BawtHub voices, female first", () => {
  assert.deepEqual(shape(bawthubVoiceGroups(all, [engine("moshi", true, "awake"), engine("pocket")])),
    [["moshi", "ready", MOSHI], ["pocket", "ready", POCKET]]);
});

test("a Pocket-only install doesn't mention Moshi", () => {
  assert.deepEqual(shape(bawthubVoiceGroups(pocketVoices, [engine("moshi", false, "awake", false), engine("pocket")])), [["pocket", "ready", POCKET]]);
});

test("Moshi still starting is listed although the catalog hides it; asleep is not starting", () => {
  assert.deepEqual(shape(bawthubVoiceGroups(pocketVoices, [engine("moshi", false, "awake"), engine("pocket")])),
    [["moshi", "starting", MOSHI], ["pocket", "ready", POCKET]]);
  assert.equal(bawthubVoiceGroups(all, [engine("moshi", true, "asleep")])[0].state, "asleep");
});

test("missing Pocket voices are on their way only while Pocket settles", () => {
  const providers = [engine("pocket")];
  assert.deepEqual(bawthubVoiceGroups([], providers), []);
  assert.deepEqual(shape(bawthubVoiceGroups([], providers, true)), [["pocket", "starting", POCKET]]);
  assert.deepEqual(shape(bawthubVoiceGroups(pocketVoices, providers, true)), [["pocket", "ready", POCKET]]);
});

test("unreadable engine status falls back to what the catalog lists", () => {
  assert.deepEqual(shape(bawthubVoiceGroups(pocketVoices, null)), [["pocket", "ready", POCKET]]);
});

test("a voice is described by the catalog, then as a shipped voice, then by id", () => {
  assert.deepEqual(describeVoice("x", [{ id: "x", name: "Xena", provider: "azure" }]), { name: "Xena", engine: "azure" });
  assert.deepEqual(describeVoice("bawthub-female", []), { name: "BawtHub Female", engine: "moshi" });
  assert.deepEqual(describeVoice("gone", []), { name: "gone", engine: null });
});

test("the global default voice reads as a string or empty", () => {
  assert.equal(currentDefaultVoice({ settings: [{ key: "default_voice", value: "pocket:bawthub-male" }] }), "pocket:bawthub-male");
  assert.equal(currentDefaultVoice({ settings: [{ key: "default_voice", value: 3 }] }), "");
  assert.equal(currentDefaultVoice({ settings: [] }), "");
  assert.equal(currentDefaultVoice(undefined), "");
});
