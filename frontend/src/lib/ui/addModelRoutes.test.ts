import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultRoute, initialRouteSelection, soleConnectedProvider } from "./addModelRoutes";

const connected = { eligible: true, state: "ok", reason: null };
const notConnected = { eligible: false, state: "unconfigured", reason: "Anthropic API key is not connected." };

const api = { key: "anthropic-api", vendor: "anthropic", eligibility: notConnected };
const sub = { key: "anthropic-oauth", vendor: "anthropic", eligibility: connected };
const apiConnected = { ...api, eligibility: connected };
const subDown = { ...sub, eligibility: { eligible: false, state: "broken", reason: "Claude subscription needs reconnecting." } };
const local = { key: "local-gguf", vendor: "local", eligibility: { eligible: true, state: "local", reason: null } };

test("the only eligible route is preselected, whatever the list order", () => {
  assert.equal(defaultRoute([api, sub])?.key, "anthropic-oauth");
  assert.equal(defaultRoute([sub, api])?.key, "anthropic-oauth");
});

test("setup's exact chosen connection wins over a runtime or vendor guess", () => {
  const app = { key: "openai-chatgpt-app", vendor: "openai", eligibility: connected };
  const codex = { key: "openai-oauth", vendor: "openai", eligibility: connected };
  assert.deepEqual(initialRouteSelection([app, codex, sub], { accessKey: codex.key, runtime: "anthropic" }), { provider: "openai", accessKey: codex.key });
  // Do not silently replace a choice that disconnected since the previous step.
  assert.deepEqual(initialRouteSelection([{ ...codex, eligibility: notConnected }, app], { accessKey: codex.key }), { provider: "openai", accessKey: codex.key });
});

test("two eligible routes need an explicit choice, in either order", () => {
  assert.equal(defaultRoute([apiConnected, sub]), undefined);
  assert.equal(defaultRoute([sub, apiConnected]), undefined);
});

test("no eligible route means no default, never a fallback to an ineligible one", () => {
  assert.equal(defaultRoute([api, subDown]), undefined);
  assert.equal(defaultRoute([subDown, api]), undefined);
  assert.equal(defaultRoute([api]), undefined);
});

test("a local single route is preselected", () => {
  assert.equal(defaultRoute([local])?.key, "local-gguf");
});

test("the provider hint opens its provider and applies the same rule", () => {
  assert.deepEqual(initialRouteSelection([api, sub, local], { provider: "anthropic" }), { provider: "anthropic", accessKey: "anthropic-oauth" });
  assert.deepEqual(initialRouteSelection([sub, api, local], { provider: "anthropic" }), { provider: "anthropic", accessKey: "anthropic-oauth" });
  assert.deepEqual(initialRouteSelection([apiConnected, sub], { provider: "anthropic" }), { provider: "anthropic", accessKey: "" });
  assert.deepEqual(initialRouteSelection([api, subDown], { provider: "anthropic" }), { provider: "anthropic", accessKey: "" });
});

test("without a usable hint, only a sole connected provider opens", () => {
  assert.deepEqual(initialRouteSelection([api, sub], {}), { provider: "anthropic", accessKey: "anthropic-oauth" });
  assert.deepEqual(initialRouteSelection([api, sub, local], { provider: "xai" }), { provider: "", accessKey: "" });
  assert.deepEqual(initialRouteSelection([api, subDown], {}), { provider: "", accessKey: "" });
});

const openrouter = { key: "openrouter-api", vendor: "openrouter", eligibility: connected };
const openrouterDown = { ...openrouter, eligibility: notConnected };
const xaiApi = { key: "xai-api", vendor: "xai", eligibility: connected };

test("sole connected provider: one vendor, whatever its route count", () => {
  assert.equal(soleConnectedProvider([api, sub, openrouterDown]), "anthropic");
  assert.equal(soleConnectedProvider([apiConnected, sub]), "anthropic");
  assert.equal(soleConnectedProvider([api, subDown, openrouter]), "openrouter");
  assert.equal(soleConnectedProvider([api, subDown]), undefined);
  assert.equal(soleConnectedProvider([sub, openrouter]), undefined);
});

test("a disconnected runtime guess yields to the sole connected provider (TASK-2042)", () => {
  assert.deepEqual(initialRouteSelection([api, subDown, openrouter], { runtime: "anthropic" }), { provider: "openrouter", accessKey: "openrouter-api" });
  assert.deepEqual(initialRouteSelection([openrouter, subDown, api], { runtime: "anthropic" }), { provider: "openrouter", accessKey: "openrouter-api" });
});

test("a connected runtime guess still opens its provider", () => {
  assert.deepEqual(initialRouteSelection([api, sub, openrouter], { runtime: "anthropic" }), { provider: "anthropic", accessKey: "anthropic-oauth" });
});

test("zero or several connected providers keep the runtime guess", () => {
  assert.deepEqual(initialRouteSelection([api, subDown, openrouterDown], { runtime: "anthropic" }), { provider: "anthropic", accessKey: "" });
  assert.deepEqual(initialRouteSelection([api, subDown, openrouter, xaiApi], { runtime: "anthropic" }), { provider: "anthropic", accessKey: "" });
});

test("a caller's provider is honored even when another provider is the only one connected", () => {
  assert.deepEqual(initialRouteSelection([api, subDown, openrouter], { provider: "anthropic", runtime: "anthropic" }), { provider: "anthropic", accessKey: "" });
  assert.deepEqual(initialRouteSelection([api, subDown, openrouter], { provider: "anthropic" }), { provider: "anthropic", accessKey: "" });
});

test("a runtime guess with no routes at all falls back to the sole connected provider", () => {
  assert.deepEqual(initialRouteSelection([openrouter], { runtime: "anthropic" }), { provider: "openrouter", accessKey: "openrouter-api" });
});
