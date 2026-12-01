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

test("morph keys expand to the body mirror and same-named morphs", () => {
  assert.deepEqual(morphKeysFor("Body::MouthOpen", discovery), [
    "Body::MouthOpen",
    "Body_SFW::MouthOpen",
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
  const panel = readFileSync(new URL("../AvatarControlPanel.tsx", import.meta.url), "utf8");
  const bones = panel.slice(panel.indexOf("function BonesTab"), panel.indexOf("function BonesTab") + 12000);
  const preview = bones.slice(bones.indexOf("const togglePreview"), bones.indexOf("const toggleBoneTest"));
  assert.match(preview, /onMorphPreview\(key, true\)/);
  assert.doesNotMatch(preview, /onMorphChange/);
  const viewer = readFileSync(new URL("../AvatarViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /morphOverrides=\{renderedMorphOverrides\}/);
  assert.match(viewer, /onMorphPreview=\{handleMorphPreview\}/);
});
