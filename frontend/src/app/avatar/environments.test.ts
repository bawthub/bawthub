import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ENVIRONMENT_FILES, ENVIRONMENT_PRESETS, environmentFile } from "./environments";

test("every lighting choice is a shipped HDR image", () => {
  for (const preset of ENVIRONMENT_PRESETS) {
    const url = environmentFile(preset)!;
    assert.match(url, /^file:.*\.hdr$/, preset);
    assert.equal(readFileSync(fileURLToPath(url)).subarray(0, 10).toString(), "#?RADIANCE", preset);
  }
  assert.equal(environmentFile("nowhere"), null);
  assert.equal(environmentFile("constructor"), null);
});

test("the choices and files match drei's own presets", async () => {
  const drei = path.dirname(createRequire(import.meta.url).resolve("@react-three/drei"));
  const { presetsObj } = await import(pathToFileURL(path.join(drei, "helpers/environment-assets.js")).href) as
    { presetsObj: Record<string, string> };
  const ours = Object.fromEntries(Object.entries(ENVIRONMENT_FILES).map(([name, url]) => [name, path.basename(url)]));
  assert.deepEqual(ours, presetsObj);
});
