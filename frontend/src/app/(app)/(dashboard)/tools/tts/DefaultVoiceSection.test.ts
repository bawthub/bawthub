import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { defaultVoiceOptions } from "./DefaultVoiceSection";

const CATALOG: MultiProviderVoice[] = [
  { id: "bawthub-female", provider: "moshi", name: "BawtHub Female", description: null, extras: {} },
  { id: "pocket:kim", provider: "pocket", name: null, description: null, extras: {} },
];

test("a listed default shows once, with its name and engine", () => {
  const opts = defaultVoiceOptions(CATALOG, "bawthub-female");
  assert.deepEqual(opts.map((o) => o.value), ["", "bawthub-female", "pocket:kim"]);
  assert.equal(opts[1].label, "BawtHub Female · Moshi, on your graphics card");
});

test("an unlisted default stays selectable by id, with no engine guessed", () => {
  const opts = defaultVoiceOptions(CATALOG, "vctk-p303");
  assert.deepEqual(opts[1], { value: "vctk-p303", label: "Saved voice · vctk-p303 (not listed)" });
  assert.equal(opts.length, CATALOG.length + 2);
});

test("before the list loads, the default isn't called unlisted", () => {
  assert.deepEqual(defaultVoiceOptions([], "vctk-p303")[1], { value: "vctk-p303", label: "Saved voice · vctk-p303" });
});
