import assert from "node:assert/strict";
import test from "node:test";

import type { MediaGeneration, MediaProviderCapabilities } from "./mediaApi";
import type { MediaModel } from "@/app/models/mediaModels";
import { alternateModel, buildAlternateProviderRequest, closestSupportedAspect } from "./providerSettings";

const openai: MediaProviderCapabilities = {
  provider: "openai",
  label: "OpenAI",
  media_types: ["image"],
  image_input: true,
  aspect_ratios: { image: ["1:1", "2:3", "3:2"] },
  resolutions: { image: ["1k"] },
  default_aspect_ratios: { image: "1:1" },
  default_resolutions: { image: "1k" },
};

const generation: MediaGeneration = {
  id: "gen-1",
  status: "completed",
  media_type: "image",
  prompt: "a dog in a raincoat",
  progress: 100,
  outputs: [],
  provider: "grok",
  model: "grok-imagine-image",
  aspect_ratio: "16:9",
  resolution: "2k",
  created_at: "2026-08-06T00:00:00Z",
};

test("maps unsupported settings to the closest alternate-provider values", () => {
  const result = buildAlternateProviderRequest(generation, openai, "gpt-image-2");

  assert.equal(result.request.provider, "openai");
  assert.equal(result.request.model, "gpt-image-2");
  assert.equal(result.request.reference_generation_id, generation.id);
  assert.equal(result.request.aspect_ratio, "3:2");
  assert.equal(result.request.resolution, "1k");
  assert.match(result.notice ?? "", /16:9 → 3:2/);
  assert.match(result.notice ?? "", /2k → 1k/);
});

test("another provider's model is offered only if it can run, the default first", () => {
  const model = (id: number, provider: string, extra: Partial<MediaModel> = {}): MediaModel => ({
    id, kind: "image", provider, model_id: `m${id}`, display_name: `M${id}`, image_input: true,
    price_usd: null, seconds: null, shutdown_date: null, gone: false, ...extra });
  const grok = { ...openai, provider: "grok" };
  const library = { models: [model(1, "grok"), model(2, "openai"), model(3, "openai")], defaults: { image: 3, video: null } };
  assert.equal(alternateModel("grok", library, [grok, openai])?.model.id, 3);
  assert.equal(alternateModel("openai", library, [grok, openai])?.model.id, 1);
  assert.equal(alternateModel("grok", library, [grok, { ...openai, configured: false }]), undefined);
  library.models[2] = model(3, "openai", { shutdown_date: "2020-01-01" });
  assert.equal(alternateModel("grok", library, [grok, openai])?.model.id, 2);
  assert.equal(alternateModel("grok", null, [grok, openai]), undefined);
  library.models[1] = model(2, "openai", { image_input: false });
  assert.equal(alternateModel("grok", library, [grok, openai]), undefined, "a rerun sends the old picture, which this one can't take");
});

test("keeps compatible aspect ratios without an adjustment", () => {
  assert.deepEqual(closestSupportedAspect("2:3", ["1:1", "2:3"], "1:1"), {
    value: "2:3",
    adjusted: false,
  });
});

test("withoutSettingsPath drops the path a bot needs but a linked page doesn't", async () => {
  const { withoutSettingsPath } = await import("./providerSettings");
  assert.equal(
    withoutSettingsPath("Needs an xAI key. Add one in Settings → Models (/settings/models)."),
    "Needs an xAI key. Add one in Settings → Models.",
  );
  assert.equal(withoutSettingsPath(null), "");
});

test("with no way to make video, the reason names both ways to get one", async () => {
  const { providerOffReason } = await import("./providerSettings");
  const grok: MediaProviderCapabilities = { ...openai, provider: "grok", label: "Grok", media_types: ["image", "video"],
    configured: false, unavailable_reason: "Needs an xAI key. Add one in Settings → Models (/settings/models)." };
  const local: MediaProviderCapabilities = { ...openai, provider: "local-video", label: "Local (Wan 2.2)", media_types: ["video"],
    configured: false, unavailable_reason: "Needs a computer with a supported GPU." };
  const both = { text: "Video needs an xAI key or a computer with a supported GPU.", needsKey: true };
  assert.deepEqual(providerOffReason(grok, [grok, local, openai], "video"), both);
  assert.deepEqual(providerOffReason(local, [grok, local, openai], "video"), both);
  assert.equal(providerOffReason(grok, [grok, openai], "image")?.text, "Needs an xAI key. Add one in Settings → Models.");
  assert.equal(providerOffReason(grok, [grok, openai], "image", false)?.text, "Needs an xAI key. An admin can add one in Settings → Models.");
  assert.equal(providerOffReason({ ...grok, unavailable_reason: null }, [grok, openai], "image", false)?.text,
    "Grok needs an API key. An admin can add one in Settings → Models.");
  const keyed = { ...grok, configured: true };
  assert.equal(providerOffReason(keyed, [keyed, local], "video"), null);
  assert.deepEqual(providerOffReason(local, [keyed, local], "video"),
    { text: "Can't reach the local video service.", needsKey: false }, "a key wouldn't turn local video on");
});
