import assert from "node:assert/strict";
import test from "node:test";
import { handleBackButton, onBackButton } from "./backButton";

test("Back closes the newest open overlay first, then reports nothing to close", () => {
  const closed: string[] = [];
  const offOuter = onBackButton(() => closed.push("outer"));
  const offInner = onBackButton(() => closed.push("inner"));

  assert.equal(handleBackButton(), true);
  assert.deepEqual(closed, ["inner"]);

  offInner();
  assert.equal(handleBackButton(), true);
  assert.deepEqual(closed, ["inner", "outer"]);

  offOuter();
  assert.equal(handleBackButton(), false, "nothing open: the shell goes back a page");
});
