import assert from "node:assert/strict";
import { test } from "node:test";
import { selectedVoiceProviderUp, selectedVoiceUnavailableReason } from "./voiceProviderAvailability";

const voices = [
  { id: "vctk-p233", provider: "moshi" },
  { id: "pocket:melina", provider: "pocket" },
  { id: "en-US-Jenny", provider: "azure" },
];
const providers = [
  { name: "moshi", healthy: false },
  { name: "pocket", healthy: true },
  { name: "azure", healthy: false },
];

test("Moshi failure does not mark a selected Pocket clone offline", () => {
  assert.equal(selectedVoiceProviderUp("pocket:melina", voices, providers), true);
  assert.equal(selectedVoiceProviderUp("vctk-p233", voices, providers), false);
  assert.equal(selectedVoiceProviderUp("en-US-Jenny", voices, providers), false);
});

test("a missing Pocket clone remains unavailable even when its worker is healthy", () => {
  assert.equal(selectedVoiceProviderUp("pocket:missing", voices, providers), false);
  assert.equal(selectedVoiceProviderUp("pocket:melina", [], providers), false);
  assert.equal(selectedVoiceProviderUp("pocket:missing", [], null), null);
});

test("unfiltered ownership detects a down voice hidden from the healthy picker", () => {
  const healthyPicker = voices.filter((voice) => voice.provider === "pocket");
  assert.equal(healthyPicker.some((voice) => voice.id === "vctk-p233"), false);
  assert.equal(selectedVoiceProviderUp("vctk-p233", voices, providers), false);
});

test("unknown voice and missing provider status never borrow unrelated availability", () => {
  assert.equal(selectedVoiceProviderUp("unregistered", voices, providers), null);
  assert.equal(selectedVoiceProviderUp("vctk-p233", voices, [{ name: "pocket", healthy: true }]), false);
  assert.equal(selectedVoiceProviderUp(null, voices, providers), null);
});

test("a voice with an unavailable_reason is unavailable on a healthy provider (TASK-1791)", () => {
  const catalog = [
    { id: "p233_023", provider: "moshi" },
    { id: "p234_023_enhanced", provider: "moshi", extras: { unavailable_reason: "no speaker embedding" } },
  ];
  const healthy = [{ name: "moshi", healthy: true }];
  assert.equal(selectedVoiceProviderUp("p234_023_enhanced", catalog, healthy), false);
  assert.equal(selectedVoiceUnavailableReason("p234_023_enhanced", catalog), "no speaker embedding");
  assert.equal(selectedVoiceProviderUp("p233_023", catalog, healthy), true);
  assert.equal(selectedVoiceUnavailableReason("p233_023", catalog), null);
});
