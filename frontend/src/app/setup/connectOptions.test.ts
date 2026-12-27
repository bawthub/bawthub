import assert from "node:assert/strict";
import { test } from "node:test";
import { addressProblem, ANSWERS, checkProblem, haveFor, localServers, MORE, providerForKey, saveKeyProblem, seeAllLabel, UNMARKED_KEYS } from "./connectOptions";

test("a key's first letters name its company, and look-alikes are asked about", () => {
  const known = { "sk-or-v1-abc": "openrouter", "sk-ant-api03-abc": "anthropic-api", "sk-ant-oat01-abc": "claude-setup-token", " sk-proj-abc ": "openai-api", "xai-abc": "xai" };
  for (const [key, provider] of Object.entries(known)) assert.equal(providerForKey(key), provider, key);
  assert.equal(providerForKey("sk-abcdef"), null);
  assert.ok(UNMARKED_KEYS.length > 1);
});

test("every connection setup offers has one row under More", () => {
  const rows = MORE.flatMap((group) => group.rows.map((row) => row.provider));
  assert.equal(new Set(rows).size, rows.length);
  for (const { answer } of ANSWERS) if (answer.provider) assert.ok(rows.includes(answer.provider), answer.provider);
});

test("an earlier connection reads back as the answer that made it", () => {
  assert.equal(haveFor("claude"), "a Claude plan");
  assert.equal(haveFor("openrouter"), "OpenRouter");
});

test("no credit, a refused key and an unreachable company are different problems", () => {
  const failed = (status: "no_credit" | "refused" | "no_answer" | "no_models", provider_id: string) => checkProblem({ status, provider_id, detail: null });
  assert.match(failed("no_credit", "openrouter").title, /key works, but the account has no credit/);
  assert.match(failed("no_credit", "claude").title, /reached its limit/);
  assert.match(failed("refused", "openrouter").title, /wasn’t accepted/);
  assert.match(failed("refused", "codex").help, /Sign in/);
  assert.match(failed("no_models", "ollama").title, /is running, but it has no model/);
  assert.match(saveKeyProblem("openrouter", "HTTP 503").title, /couldn’t check the key with OpenRouter/);
  assert.match(saveKeyProblem("openrouter", "invalid key").title, /wasn’t accepted/);
});

test("the full list is described by what it holds", () => {
  assert.equal(seeAllLabel({ provider_id: "openrouter", billing: "openrouter", model_count: 489 }), "See all 489 models");
  assert.equal(seeAllLabel({ provider_id: "claude", billing: "claude-plan", model_count: 9 }), "See every model on this plan");
});

test("a local server that didn't connect is explained in the server's own words, with its command apart", () => {
  assert.deepEqual(addressProblem(["Not reachable.\n\nStill nothing? Run this, then try again:\n\nsudo fix it", "other"]),
    { title: "That didn’t connect.", help: "Not reachable.", linuxStep: { about: "Run this, then try again:", command: "sudo fix it" } });
  assert.deepEqual(addressProblem(["A firewall is in the way. Run this, then try again:\n\nsudo open it"]),
    { title: "That didn’t connect.", help: "A firewall is in the way. Run this, then try again:", command: "sudo open it" });
  assert.equal(addressProblem(["Start Ollama."]).linuxStep, undefined);
  assert.equal(addressProblem(["http://x is a llama.cpp server. Connect it under llama.cpp server instead.", "Still loading."]).help, "Still loading.");
  assert.equal(localServers("http://localhost:11434")[0], "ollama");
  assert.equal(localServers("http://localhost:8080")[0], "llama-server");
});
