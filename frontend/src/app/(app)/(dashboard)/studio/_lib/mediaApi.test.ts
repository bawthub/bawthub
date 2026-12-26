import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { mediaApi } from "./mediaApi";

const create = (): Promise<unknown> => mediaApi.create({ prompt: "a boat", media_type: "video" });

const refused = async (status: number, body: unknown, call = create) => {
  const fetched = mock.method(globalThis, "fetch", async () => Response.json(body, { status }));
  try {
    return await call().then(() => "accepted", (e: Error) => e.message);
  } finally {
    fetched.mock.restore();
  }
};

test("a refused generation says why, whichever part of the server refused it", async () => {
  assert.equal(await refused(400, { detail: "Pick a shorter clip." }), "Pick a shorter clip.");
  assert.equal(await refused(403, { error: "Sign in again." }), "Sign in again.");
  assert.equal(
    await refused(422, { detail: [{ loc: ["body", "negative_prompt"], msg: "String should have at most 2000 characters" }] }),
    "negative_prompt: String should have at most 2000 characters",
  );
  assert.equal(await refused(502, null), "Request failed (502)");
});

test("a refused delete says why", async () => {
  const remove = () => mediaApi.delete("gen_1");
  assert.equal(await refused(403, { detail: "Only its maker can delete it" }, remove), "Only its maker can delete it");
  assert.equal(await refused(502, null, remove), "Delete failed (502)");
  assert.equal(await refused(200, { deleted: true }, remove), "accepted");
});
