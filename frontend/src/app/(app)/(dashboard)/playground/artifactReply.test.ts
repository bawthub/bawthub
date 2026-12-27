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
  assert.equal(draftWithReference("", ref), ref);
  assert.equal(draftWithReference("  ", ref), ref);
  assert.equal(draftWithReference("half a thought", ref), `${ref}half a thought`);
  assert.equal(draftWithReference(`${ref}more`, ref), `${ref}more`);
  // A newer version is a new reference.
  assert.equal(draftWithReference(`${ref}more`, artifactReference({ ...art, revision: 4 })), `${artifactReference({ ...art, revision: 4 })}${ref}more`);
});

test("TASK-3631: the reference names the artifact's card first, when it has one", async () => {
  const { tidyReferenceGap } = await import("./artifactReply");
  const linked = { ...art, task_id: "TASK-3614" };
  const ref = artifactReference(linked);
  assert.equal(ref, 'Re: "Menu mockup" (TASK-3614 · Playground pg_01EXAMPLE v3)\n');
  assert.equal(artifactReference({ ...art, task_id: null }), artifactReference(art));
  assert.equal(tidyReferenceGap(`${ref}\n\n  \nB · same font`), `${ref}B · same font`);
  assert.equal(tidyReferenceGap(`${artifactReference(art)}\n\nhi`), `${artifactReference(art)}hi`);
  assert.equal(tidyReferenceGap("plain\n\n\ntext"), "plain\n\n\ntext");
});
