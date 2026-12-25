import assert from "node:assert/strict";
import test from "node:test";
import { fetchBoneMapping, fetchPresets, fetchSettings } from "./persistence";

const reads = { settings: fetchSettings, presets: fetchPresets, "bone mapping": fetchBoneMapping };

test("a saved avatar record that can't be read is an error, never 'nothing saved'", async (t) => {
  let answer: () => Response = () => new Response("{}", { status: 500 });
  t.mock.method(globalThis, "fetch", async () => answer());
  for (const [name, read] of Object.entries(reads)) await assert.rejects(read("/a.vrm"), /HTTP 500/, name);
  answer = () => { throw new TypeError("offline"); };
  for (const [name, read] of Object.entries(reads)) await assert.rejects(read("/a.vrm"), /offline/, name);
  answer = () => Response.json(null);
  assert.equal(await fetchSettings("/a.vrm"), null);
  assert.equal(await fetchBoneMapping("/a.vrm"), null);
  answer = () => Response.json([]);
  assert.deepEqual(await fetchPresets("/a.vrm"), []);
});
