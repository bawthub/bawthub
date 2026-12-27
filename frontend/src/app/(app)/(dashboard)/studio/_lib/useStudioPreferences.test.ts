import assert from "node:assert/strict";
import test from "node:test";
import { dropSavedProvider, studioScope, supportedChoice, useStudioPreferences } from "./useStudioPreferences";

test("Studio choices and drafts are independent per user and mode", () => {
  const image = studioScope("operator", "image");
  const video = studioScope("operator", "video");
  const other = studioScope("guest", "video");
  assert.notEqual(image, video);
  assert.notEqual(video, other);
  const { selectModel, setOptions, setDraft, setOriginal, setLastMode } = useStudioPreferences.getState();
  setLastMode("operator", "video");
  setLastMode("guest", "image");
  selectModel(video, { id: 7, display_name: "Sample Seven" });
  setOptions(video, "local-video", { duration: 5, aspectRatio: "9:16", negativePrompt: "text" });
  setDraft(video, "woman dancing");
  setOriginal(video, "dancing");
  setOptions(video, "grok", { duration: 10 });
  selectModel(image, { id: 2, display_name: "Sample Two" });
  assert.equal(useStudioPreferences.getState().byScope[video]?.modelId, 7);
  assert.deepEqual(useStudioPreferences.getState().byScope[video]?.byProvider?.["local-video"], {
    duration: 5, aspectRatio: "9:16", negativePrompt: "text",
  });
  assert.equal(useStudioPreferences.getState().byScope[video]?.byProvider?.grok?.duration, 10);
  assert.equal(useStudioPreferences.getState().byScope[video]?.draft, "woman dancing");
  assert.equal(useStudioPreferences.getState().byScope[video]?.original, "dancing");
  assert.equal(useStudioPreferences.getState().byScope[image]?.modelId, 2);
  assert.equal(useStudioPreferences.getState().byScope[image]?.modelName, "Sample Two");
  assert.equal(useStudioPreferences.getState().lastModeByUser.operator, "video");
  assert.equal(useStudioPreferences.getState().lastModeByUser.guest, "image");
  assert.equal(useStudioPreferences.getState().byScope[other], undefined);
  selectModel(image, null);
  assert.equal(useStudioPreferences.getState().byScope[image]?.modelId, undefined, "follows the default again");
  assert.equal(useStudioPreferences.getState().byScope[image]?.modelName, undefined);
  setDraft(video, "");
  assert.equal(useStudioPreferences.getState().byScope[video]?.byProvider?.["local-video"]?.aspectRatio, "9:16");
});

test("a saved provider from before models could be picked is dropped, its settings kept", () => {
  const byProvider = { grok: { aspectRatio: "9:16" } };
  const state = dropSavedProvider({ byScope: { a: { provider: "grok", draft: "x", byProvider } }, lastModeByUser: {} });
  assert.deepEqual(state.byScope, { a: { draft: "x", byProvider } });
});

test("restored options fall back only if incompatible with current provider", () => {
  assert.equal(supportedChoice("9:16", ["16:9", "9:16"], "16:9"), "9:16");
  assert.equal(supportedChoice("2:3", ["16:9", "9:16"], "16:9"), "16:9");
  assert.equal(supportedChoice(10, [5, 10], 5), 10);
  assert.equal(supportedChoice(10, [5], 5), 5);
});

test("a saved choice stands while the provider's options are unknown, and nothing is made up", () => {
  assert.equal(supportedChoice("16:9", undefined, undefined), "16:9");
  assert.equal(supportedChoice<string>(undefined, undefined, undefined), undefined, "the server uses its own default");
});
