import assert from "node:assert/strict";
import test from "node:test";
import { studioScope, supportedChoice, supportedDuration, useStudioPreferences } from "./useStudioPreferences";

test("Studio choices and drafts are independent per user and mode", () => {
  const image = studioScope("operator", "image");
  const video = studioScope("operator", "video");
  const other = studioScope("guest", "video");
  assert.notEqual(image, video);
  assert.notEqual(video, other);
  const { selectProvider, setOptions, setDraft, setOriginal, setLastMode } = useStudioPreferences.getState();
  setLastMode("operator", "video");
  setLastMode("guest", "image");
  selectProvider(video, "local-video");
  setOptions(video, "local-video", { duration: 5, aspectRatio: "9:16", negativePrompt: "text" });
  setDraft(video, "woman dancing");
  setOriginal(video, "dancing");
  setOptions(video, "grok", { duration: 10 });
  selectProvider(image, "openai");
  assert.equal(useStudioPreferences.getState().byScope[video]?.provider, "local-video");
  assert.deepEqual(useStudioPreferences.getState().byScope[video]?.byProvider?.["local-video"], {
    duration: 5, aspectRatio: "9:16", negativePrompt: "text",
  });
  assert.equal(useStudioPreferences.getState().byScope[video]?.byProvider?.grok?.duration, 10);
  assert.equal(useStudioPreferences.getState().byScope[video]?.draft, "woman dancing");
  assert.equal(useStudioPreferences.getState().byScope[video]?.original, "dancing");
  assert.equal(useStudioPreferences.getState().byScope[image]?.provider, "openai");
  assert.equal(useStudioPreferences.getState().lastModeByUser.operator, "video");
  assert.equal(useStudioPreferences.getState().lastModeByUser.guest, "image");
  assert.equal(useStudioPreferences.getState().byScope[other], undefined);
  setDraft(video, "");
  assert.equal(useStudioPreferences.getState().byScope[video]?.byProvider?.["local-video"]?.aspectRatio, "9:16");
});

test("restored options fall back only if incompatible with current provider", () => {
  assert.equal(supportedChoice("9:16", ["16:9", "9:16"], "16:9"), "9:16");
  assert.equal(supportedChoice("2:3", ["16:9", "9:16"], "16:9"), "16:9");
  assert.equal(supportedDuration(10, [5, 10], 5), 10);
  assert.equal(supportedDuration(10, [5], 5), 5);
});
