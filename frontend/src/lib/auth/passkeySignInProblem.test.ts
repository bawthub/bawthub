import assert from "node:assert/strict";
import test from "node:test";
import { passkeySignInProblem } from "./passkeySignInProblem";

test("an unknown passkey says what to do next; other failures keep their own message", () => {
  assert.match(passkeySignInProblem({ code: "PASSKEY_NOT_FOUND", message: "Passkey not found" }), /isn't registered here.*Sync your password manager.*another passkey/);
  assert.equal(passkeySignInProblem({ code: "AUTH_CANCELLED", message: "auth cancelled" }), "auth cancelled");
  assert.equal(passkeySignInProblem({}), "Passkey sign-in failed");
});
