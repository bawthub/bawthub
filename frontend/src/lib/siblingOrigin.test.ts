import assert from "node:assert/strict";
import test from "node:test";
import { isSiblingHost, isSiblingOrigin } from "./siblingOrigin";

test("sibling hosts share the current host's parent domain", () => {
  assert.equal(isSiblingHost("app.example.com", "dev.example.com"), true);
  assert.equal(isSiblingHost("example.com", "dev.example.com"), true);
  assert.equal(isSiblingHost("dev.example.com.evil.test", "dev.example.com"), false);
  assert.equal(isSiblingHost("notexample.com", "dev.example.com"), false);
  assert.equal(isSiblingHost("other.com", "example.com"), false);
  assert.equal(isSiblingHost("localhost", "localhost"), true);
});

test("sibling origins require the same scheme and port", () => {
  const current = new URL("https://dev.example.com/chat");
  assert.equal(isSiblingOrigin(new URL("https://app.example.com/x"), current), true);
  assert.equal(isSiblingOrigin(new URL("http://app.example.com/x"), current), false);
  assert.equal(isSiblingOrigin(new URL("https://app.example.com:8443/x"), current), false);
});
