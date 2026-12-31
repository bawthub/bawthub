import assert from "node:assert/strict";
import test from "node:test";
import {
  SPEC_ARTIFACTS_MAX, applySpecArtifactsEdit, parseSpecArtifacts, parseSpecArtifactsEdit, readSpecArtifacts,
} from "./taskSpecArtifacts";

const A = "pg_01AAAAAAAAAAAAAAAAAAAAAAAA";
const B = "pg_01BBBBBBBBBBBBBBBBBBBBBBBB";

test("a list takes bare ids and objects, trims, and keeps one entry per artifact", () => {
  const parsed = parseSpecArtifacts([A, { id: ` ${B} `, revision: 3, caption: "  Approved mockup " }, { id: A, caption: "later wins" }]);
  assert.deepEqual(parsed, { ok: true, value: [{ id: A, caption: "later wins" }, { id: B, revision: 3, caption: "Approved mockup" }] });
});

test("bad ids, revisions, extra fields and oversize lists are refused", () => {
  assert.equal(parseSpecArtifacts("pg_x").ok, false);
  assert.equal(parseSpecArtifacts(["https://example.com/x"]).ok, false);
  assert.equal(parseSpecArtifacts([{ id: A, revision: 0 }]).ok, false);
  assert.equal(parseSpecArtifacts([{ id: A, revision: 1.5 }]).ok, false);
  assert.equal(parseSpecArtifacts([{ id: A, url: "/x" }]).ok, false);
  assert.equal(parseSpecArtifacts([{ id: A, caption: "x".repeat(161) }]).ok, false);
  const many = Array.from({ length: SPEC_ARTIFACTS_MAX + 1 }, (_, i) => `pg_01${String(i).padStart(24, "C")}`);
  assert.equal(parseSpecArtifacts(many).ok, false);
});

test("an edit is undefined without add/remove and cannot be mixed with a replacement", () => {
  assert.deepEqual(parseSpecArtifactsEdit({}), { ok: true, value: undefined });
  assert.equal(parseSpecArtifactsEdit({ specArtifacts: [], specArtifactsAdd: [A] }).ok, false);
  assert.equal(parseSpecArtifactsEdit({ specArtifactsAdd: [A], specArtifactsRemove: [A] }).ok, false);
  assert.equal(parseSpecArtifactsEdit({ specArtifactsRemove: ["nope"] }).ok, false);
  assert.deepEqual(parseSpecArtifactsEdit({ specArtifactsAdd: [A], specArtifactsRemove: [B] }),
    { ok: true, value: { add: [{ id: A }], remove: [B] } });
});

test("applying an edit appends, updates in place, removes, and reports no change", () => {
  const current = [{ id: A }, { id: B, revision: 2 }];
  assert.deepEqual(applySpecArtifactsEdit(current, { add: [{ id: B, revision: 4 }], remove: [A] }),
    { ok: true, value: [{ id: B, revision: 4 }] });
  assert.deepEqual(applySpecArtifactsEdit(current, { add: [{ id: A }], remove: [] }), { ok: true, value: null });
  const full = Array.from({ length: SPEC_ARTIFACTS_MAX }, (_, i) => ({ id: `pg_01${String(i).padStart(24, "D")}` }));
  assert.equal(applySpecArtifactsEdit(full, { add: [{ id: A }], remove: [] }).ok, false);
});

test("stored values read defensively", () => {
  assert.deepEqual(readSpecArtifacts(null), []);
  assert.deepEqual(readSpecArtifacts([{ id: A, revision: 2 }, { id: "bad" }, 7]), [{ id: A, revision: 2 }]);
});

test("only the user's own yes can be named, and only for a revision", () => {
  assert.deepEqual(parseSpecArtifacts([{ id: A, revision: 2, approved_by: "user" }]), { ok: true, value: [{ id: A, revision: 2, approved_by: "user" }] });
  assert.equal(parseSpecArtifacts([{ id: A, revision: 2, approved_by: "scout" }]).ok, false);
  assert.equal(parseSpecArtifacts([{ id: A, approved_by: "user" }]).ok, false);
});
