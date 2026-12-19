import assert from "node:assert/strict";
import { test } from "node:test";
import { artifactReference, draftWithReference } from "./artifactReply";

const art = { id: "pg_01EXAMPLE", title: "Menu  mockup\n", revision: 3 };

test("the reference names the artifact id and its current version on one line", () => {
  assert.equal(artifactReference(art), 'Re: "Menu mockup" (Playground pg_01EXAMPLE v3)\n');
  assert.equal(artifactReference({ id: "pg_x", title: "", revision: undefined }), 'Re: "Untitled" (Playground pg_x v1)\n');
});

test("the chat draft gets the reference on top, once, and keeps what was typed", () => {
  const ref = artifactReference(art);
  assert.equal(draftWithReference("", art), ref);
  assert.equal(draftWithReference("  ", art), ref);
  assert.equal(draftWithReference("half a thought", art), `${ref}half a thought`);
  assert.equal(draftWithReference(`${ref}more`, art), `${ref}more`);
  // A newer version is a new reference.
  assert.equal(draftWithReference(`${ref}more`, { ...art, revision: 4 }), `${artifactReference({ ...art, revision: 4 })}${ref}more`);
});
