import assert from "node:assert/strict";
import test from "node:test";
import { createConnectionCheck } from "./installCapabilities";

test("a failed or slow name service read keeps the last answer, and shows the page before there is one", async () => {
  let read: () => Promise<unknown> = async () => { throw new Error("unreachable"); };
  const check = createConnectionCheck(() => read(), true, 10);
  assert.equal(await check(), true);
  read = async () => null;
  assert.equal(await check(), false);
  read = () => new Promise(() => {});
  assert.equal(await check(), false);
  read = async () => ({ url: "https://names.example.net" });
  assert.equal(await check(), true);
  read = async () => { throw new Error("unreachable"); };
  assert.equal(await check(), true);
});

test("a slow read that finishes after a newer one does not replace its answer", async () => {
  let finishOld: (found: unknown) => void = () => {};
  let read: () => Promise<unknown> = () => new Promise((resolve) => { finishOld = resolve; });
  const check = createConnectionCheck(() => read(), true, 10);
  assert.equal(await check(), true);
  read = async () => ({ url: "https://names.example.net" });
  assert.equal(await check(), true);
  finishOld(null);
  read = async () => { throw new Error("unreachable"); };
  assert.equal(await check(), true);
});

test("a slow read still counts when nothing newer has answered", async () => {
  let finish: (found: unknown) => void = () => {};
  let read: () => Promise<unknown> = () => new Promise((resolve) => { finish = resolve; });
  const check = createConnectionCheck(() => read(), true, 10);
  assert.equal(await check(), true);
  finish(null);
  read = async () => { throw new Error("unreachable"); };
  assert.equal(await check(), false);
});
