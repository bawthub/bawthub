import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { providerLabel } from "@/lib/ttsProviders";
import { callVoiceOptions } from "./liveVoice";
import { buildVoiceSelectOptions } from "./voiceOptions";

const voice = (id: string, provider: string, name: string | null): MultiProviderVoice => ({
  id, provider, name, description: null, extras: {},
});

// Catalog (registry) order deliberately differs from display order.
const CATALOG = [
  voice("vctk-p233-mira", "moshi", "Mira"),
  voice("azure:en-US-Ava", "azure", "Ava"),
  voice("grok:eve", "grok", "Eve"),
  voice("pocket:melina", "pocket", "Melina (Pocket CPU)"),
  voice("pocket:kirstin", "pocket", null),
  voice("azure:en-US-Andrew", "azure", "Andrew"),
];

test("the app default comes first and every catalog voice follows, provider in the label", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "");
  assert.deepEqual(opts[0], { value: "", label: "App default" });
  assert.deepEqual(opts.slice(1).map((o) => o.value), [
    "azure:en-US-Andrew", "azure:en-US-Ava", "grok:eve",
    "vctk-p233-mira", "pocket:melina", "pocket:kirstin",
  ]);
  assert.ok(opts.some((o) => o.value === "pocket:melina" && o.label === "Melina (Pocket CPU) · Pocket"));
  // A nameless voice falls back to its id.
  assert.ok(opts.some((o) => o.value === "pocket:kirstin" && o.label === "pocket:kirstin · Pocket"));
});

const groups = (opts: { value: string; group?: string }[]) => opts.map((o) => [o.group ?? null, o.value]);

test("voices split into Female, Male and Other, with the other choices above them", () => {
  const tagged = (id: string, gender?: string) => ({ ...voice(id, "moshi", id), extras: gender ? { gender } : {} });
  assert.deepEqual(groups(buildVoiceSelectOptions([tagged("a", "male"), tagged("b"), tagged("c", "female"), tagged("d", "male")], "gone")), [
    [null, ""], [null, "gone"], ["Female", "c"], ["Male", "a"], ["Male", "d"], ["Other", "b"],
  ]);
});

test("OpenAI's call voices split the same way, and one it doesn't describe isn't guessed", () => {
  const call = (id: string, presentation: string) => ({ id, name: id, language: "", region: "", presentation });
  const options = { model: "m", provider: "p", usd_per_minute: null, default_voice: "a",
    voices: [call("x", ""), call("m", "masculine"), call("a", "feminine")] };
  assert.deepEqual(groups(callVoiceOptions(options, "a")), [["Female", "a"], ["Male", "m"], ["Other", "x"]]);
  assert.deepEqual(groups(callVoiceOptions(options, "gone"))[0], [null, "gone"]);
});

test("a stored id missing from the catalog stays selectable, right after the app default", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "vctk-p239");
  assert.deepEqual(opts[1], { value: "vctk-p239", label: "Saved voice · vctk-p239 (not listed)" });
  assert.equal(opts.length, CATALOG.length + 2);
});

test("a stored id the catalog lists is not duplicated", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "pocket:melina");
  assert.equal(opts.filter((o) => o.value === "pocket:melina").length, 1);
  assert.equal(opts.length, CATALOG.length + 1);
});

test("an empty or failed catalog keeps the app default plus the current value", () => {
  assert.deepEqual(buildVoiceSelectOptions([], null), [{ value: "", label: "App default" }]);
  assert.deepEqual(buildVoiceSelectOptions([], "pocket:melina").map((o) => o.value), ["", "pocket:melina"]);
  // Nothing loaded, so nothing to say about whether the voice is listed.
  assert.equal(buildVoiceSelectOptions([], "pocket:melina")[1].label, "Saved voice · pocket:melina");
});

test("the first choice names the app default voice, or says there is none", () => {
  assert.equal(buildVoiceSelectOptions(CATALOG, "", "grok:eve")[0].label, "App default · Eve");
  assert.equal(buildVoiceSelectOptions(CATALOG, "", "gone")[0].label, "App default");
  assert.equal(buildVoiceSelectOptions(CATALOG, "", null)[0].label, "None (the app has no default)");
});

test("ordering does not depend on catalog order", () => {
  const a = buildVoiceSelectOptions(CATALOG, "");
  const b = buildVoiceSelectOptions([...CATALOG].reverse(), "");
  assert.deepEqual(a, b);
});

test("same-provider voices with equal names order by id", () => {
  const twins = [voice("pocket:b", "pocket", "Twin"), voice("pocket:a", "pocket", "Twin")];
  const a = buildVoiceSelectOptions(twins, "").map((o) => o.value);
  const b = buildVoiceSelectOptions([...twins].reverse(), "").map((o) => o.value);
  assert.deepEqual(a, ["", "pocket:a", "pocket:b"]);
  assert.deepEqual(b, a);
});

test("providerLabel knows pocket and capitalizes unknown providers", () => {
  assert.equal(providerLabel("pocket"), "Pocket");
  assert.equal(providerLabel("openai"), "OpenAI");
  assert.equal(providerLabel("elevenlabs"), "Elevenlabs");
  assert.equal(providerLabel(""), "Unknown");
});

test("providerLabel never returns an Object.prototype member", () => {
  assert.equal(providerLabel("constructor"), "Constructor");
  assert.equal(providerLabel("toString"), "ToString");
  assert.equal(providerLabel("__proto__"), "__proto__");
});
