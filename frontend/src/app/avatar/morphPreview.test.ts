import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { morphKeysFor, withMorphPreview } from "./morphPreview";

const discovery = {
  morphTargets: [
    { meshName: "Body", name: "MouthOpen" },
    { meshName: "Face", name: "mouthopen" },
    { meshName: "Face", name: "Blink" },
  ],
} as unknown as Parameters<typeof morphKeysFor>[1];

test("morph keys of the body carry same-named morphs on other parts", () => {
  assert.deepEqual(morphKeysFor("Body::MouthOpen", discovery), [
    "Body::MouthOpen",
    "Face::mouthopen",
  ]);
  assert.deepEqual(morphKeysFor("Face::Blink", discovery), ["Face::Blink"]);
});

test("a preview overlays the saved overrides without mutating them", () => {
  const saved = { "Face::Blink": 0.4, "Body::MouthOpen": 0.2 };
  const shown = withMorphPreview(saved, ["Body::MouthOpen"]);
  assert.deepEqual(shown, { "Face::Blink": 0.4, "Body::MouthOpen": 1 });
  assert.deepEqual(saved, { "Face::Blink": 0.4, "Body::MouthOpen": 0.2 });
  assert.equal(withMorphPreview(saved, null), saved);
});

test("bones-tab previews never write the persisted morph overrides (TASK-2237)", () => {
  const bones = readFileSync(new URL("./BonesTab.tsx", import.meta.url), "utf8");
  const preview = bones.slice(bones.indexOf("const togglePreview"), bones.indexOf("const toggleBoneTest"));
  assert.match(preview, /onMorphPreview\(key, true\)/);
  assert.doesNotMatch(preview, /onMorphChange/);
  const viewer = readFileSync(new URL("../AvatarViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /morphOverrides=\{renderedMorphOverrides\}/);
  assert.match(viewer, /onMorphPreview=\{handleMorphPreview\}/);
});
