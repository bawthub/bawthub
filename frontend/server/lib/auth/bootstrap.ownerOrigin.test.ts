import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOwnerOrigin, SetupError } from "./bootstrap";

const SIGN_IN = "http://localhost:3000";

test("the configured sign-in origin and non-browser requests are allowed", () => {
  checkOwnerOrigin("http://localhost:3000", SIGN_IN);
  checkOwnerOrigin(undefined, SIGN_IN);
});

test("this computer can create the owner at localhost when the HTTPS address doesn't answer", () => {
  const before = process.env.BAWTHUB_AUTH_LOOPBACK_PORT;
  process.env.BAWTHUB_AUTH_LOOPBACK_PORT = "3000";
  try {
    checkOwnerOrigin("http://localhost:3000", "https://hub.example.test");
    assert.throws(() => checkOwnerOrigin("http://localhost:3001", "https://hub.example.test"), SetupError);
    assert.throws(() => checkOwnerOrigin("http://box.example.test:3000", "https://hub.example.test"), SetupError);
  } finally {
    if (before === undefined) delete process.env.BAWTHUB_AUTH_LOOPBACK_PORT;
    else process.env.BAWTHUB_AUTH_LOOPBACK_PORT = before;
  }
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

test("an https or other-port address behind a proxy is told to set the public origin, not --lan-address", () => {
  for (const origin of ["https://hub.example.test", "http://hub.example.test:8080"]) {
    assert.throws(
      () => checkOwnerOrigin(origin, SIGN_IN),
      (err: unknown) =>
        err instanceof SetupError &&
        !err.message.includes("--lan-address") &&
        err.message.includes(`LLM_BAWT_PUBLIC_ORIGIN=${origin}`),
    );
  }
});

test("scheme and port count as a different origin", () => {
  assert.throws(() => checkOwnerOrigin("https://localhost:3000", SIGN_IN), SetupError);
  assert.throws(() => checkOwnerOrigin("http://localhost:3001", SIGN_IN), SetupError);
  assert.throws(() => checkOwnerOrigin("null", SIGN_IN), SetupError);
});
