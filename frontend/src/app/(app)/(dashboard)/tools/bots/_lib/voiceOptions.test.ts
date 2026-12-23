import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { providerLabel } from "@/lib/ttsProviders";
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

test("(none) comes first and every catalog voice follows, provider in the label", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "");
  assert.deepEqual(opts[0], { value: "", label: "(none)" });
  assert.deepEqual(opts.slice(1).map((o) => o.value), [
    "azure:en-US-Andrew", "azure:en-US-Ava", "grok:eve",
    "vctk-p233-mira", "pocket:melina", "pocket:kirstin",
  ]);
  assert.ok(opts.some((o) => o.value === "pocket:melina" && o.label === "Melina (Pocket CPU) · Pocket"));
  // A nameless voice falls back to its id.
  assert.ok(opts.some((o) => o.value === "pocket:kirstin" && o.label === "pocket:kirstin · Pocket"));
});

test("a stored id missing from the catalog stays selectable, right after (none)", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "vctk-p239");
  assert.deepEqual(opts[1], { value: "vctk-p239", label: "Saved voice · vctk-p239 (not listed)" });
  assert.equal(opts.length, CATALOG.length + 2);
});

test("a stored id the catalog lists is not duplicated", () => {
  const opts = buildVoiceSelectOptions(CATALOG, "pocket:melina");
  assert.equal(opts.filter((o) => o.value === "pocket:melina").length, 1);
  assert.equal(opts.length, CATALOG.length + 1);
});

test("an empty or failed catalog keeps (none) plus the current value", () => {
  assert.deepEqual(buildVoiceSelectOptions([], null), [{ value: "", label: "(none)" }]);
  assert.deepEqual(buildVoiceSelectOptions([], "pocket:melina").map((o) => o.value), ["", "pocket:melina"]);
  // Nothing loaded, so nothing to say about whether the voice is listed.
  assert.equal(buildVoiceSelectOptions([], "pocket:melina")[1].label, "Saved voice · pocket:melina");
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
