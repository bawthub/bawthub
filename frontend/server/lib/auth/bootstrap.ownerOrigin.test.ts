import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOwnerOrigin, SetupError } from "./bootstrap";

const SIGN_IN = "http://localhost:3000";

test("the configured sign-in origin and non-browser requests are allowed", () => {
  checkOwnerOrigin("http://localhost:3000", SIGN_IN);
  checkOwnerOrigin(undefined, SIGN_IN);
});

test("another address is refused before anything is created, naming both fixes", () => {
  assert.throws(
    () => checkOwnerOrigin("http://box.example.test:3000", SIGN_IN),
    (err: unknown) =>
      err instanceof SetupError &&
      err.status === 403 &&
      err.code === "wrong_origin" &&
      err.message.includes("http://localhost:3000") &&
      err.message.includes("--lan-address box.example.test") &&
      err.message.includes("Nothing was created"),
  );
});

test("scheme and port count as a different origin", () => {
  assert.throws(() => checkOwnerOrigin("https://localhost:3000", SIGN_IN), SetupError);
  assert.throws(() => checkOwnerOrigin("http://localhost:3001", SIGN_IN), SetupError);
  assert.throws(() => checkOwnerOrigin("null", SIGN_IN), SetupError);
});
