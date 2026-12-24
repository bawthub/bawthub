import assert from "node:assert/strict";
import test from "node:test";
import { returnAddress } from "./authClient";

test("provider sign-in returns to the desktop app's own pages, and Home otherwise", () => {
  assert.equal(returnAddress({ pathname: "/desktop-sign-in", search: "?app=abc.5000&x=1" }), "/desktop-sign-in?app=abc.5000");
  assert.equal(returnAddress({ pathname: "/avatar", search: "?desktop=1" }), "/avatar?desktop=1");
  assert.equal(returnAddress({ pathname: "/desktop-sign-in", search: "" }), "/");
  assert.equal(returnAddress({ pathname: "/avatar", search: "" }), "/");
  assert.equal(returnAddress({ pathname: "/chat/a", search: "?app=abc.5000" }), "/");
});
