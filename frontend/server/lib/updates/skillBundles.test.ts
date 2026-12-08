import assert from "node:assert/strict";
import test from "node:test";
import { parseSkillBundle, parseSkillBundles } from "./skillBundles";

test("a bundle needs a hex revision and a skill list", () => {
  assert.deepEqual(parseSkillBundle({ revision: "abc1234", skills: ["bawthub", "../x", 3, "git-commits"] }),
    { revision: "abc1234", skills: ["bawthub", "git-commits"] });
  assert.equal(parseSkillBundle({ revision: "main", skills: [] }), null);
  assert.equal(parseSkillBundle({ revision: "abc1234" }), null);
  assert.equal(parseSkillBundle(null), null);
});

test("app and bridge bundles are read separately", () => {
  const out = parseSkillBundles({
    app: { revision: "abc1234", skills: ["bawthub"] },
    bridges: [
      { slot: "claude", backend: "claude-code", status: "ok", bundle: { revision: "def5678", skills: ["llm-bawt"] } },
      { slot: "codex", backend: "codex", status: "unknown", bundle: null },
      { slot: 5 },
    ],
  });
  assert.equal(out?.app?.revision, "abc1234");
  assert.deepEqual(out?.bridges.map((b) => [b.slot, b.bundle?.revision ?? null]), [["claude", "def5678"], ["codex", null]]);
  assert.equal(parseSkillBundles("nope"), null);
});
