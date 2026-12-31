import assert from "node:assert/strict";
import { test } from "node:test";
import { PLAYGROUND_PATH, entryArtifactId, isPlaygroundEntry, isPushEntry, pushEntryLink } from "./pushEntry";

test("push entries are recognised by metadata type", () => {
  assert.equal(isPushEntry({ type: "push" }), true);
  assert.equal(isPushEntry({ type: "approval" }), false);
  assert.equal(isPushEntry(null), false);
});

test("a push link opens only an app-relative path", () => {
  assert.equal(pushEntryLink({ type: "push", link: "/tasks?x=1" }), "/tasks?x=1");
  assert.equal(pushEntryLink({ type: "push", link: null }), null);
  assert.equal(pushEntryLink({ type: "push", link: "//evil.example/x" }), null);
  assert.equal(pushEntryLink({ type: "push", link: "/\\evil.example/x" }), null);
  assert.equal(pushEntryLink({ type: "push", link: "/a\tb" }), null);
  assert.equal(pushEntryLink({ type: "push", link: "https://evil.example/x" }), null);
  assert.equal(pushEntryLink({ type: "approval", link: "/tasks" }), null);
});

test("an entry about one item names it, whichever way it came", () => {
  const id = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
  assert.equal(entryArtifactId({ type: "playground", artifactId: id }), id);
  assert.equal(entryArtifactId({ type: "push", link: `/media/playground?open=${id}` }), id);
  assert.equal(entryArtifactId({ type: "push", link: "/tasks" }), null);
  assert.equal(entryArtifactId({ type: "playground", artifactId: "../x" }), null);
  assert.equal(entryArtifactId({ type: "other", artifactId: id }), null);
});

test("a Playground entry is recognised and always opens the Playground page", () => {
  assert.equal(isPlaygroundEntry({ type: "playground", link: "//evil.example" }), true);
  assert.equal(isPlaygroundEntry({ type: "push" }), false);
  assert.equal(PLAYGROUND_PATH, "/media/playground");
});
