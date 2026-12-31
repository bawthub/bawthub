import assert from "node:assert/strict";
import { test } from "node:test";
import { addressProblem, ANSWERS, checkProblem, choiceReason, haveFor, haveNow, localServers, MORE, providerForKey, saveKeyProblem, seeAllLabel, smallJobsText, UNMARKED_KEYS } from "./connectOptions";

test("only a plan needs a second connection for small jobs (TASK-4574)", () => {
  const plan = smallJobsText({ provider_id: "claude", billing: "claude-plan", model_id: "sample", options: [] });
  const key = smallJobsText({ provider_id: "xai", billing: "key", model_id: "sample", options: [] });
  const local = smallJobsText({ provider_id: "ollama", billing: "local", model_id: "sample:8b", options: [{ model_id: "sample:8b", name: "", reason: "", remote: false }] });
  assert.match(plan, /Claude plan only for your bots.*need a second connection, like an OpenRouter key/);
  assert.match(key, /couldn’t find a model.*You can add an OpenRouter key/);
  assert.match(local, /The model you picked does these too.*sent online/);
  for (const text of [key, local]) assert.doesNotMatch(text, /need/);
});

test("a model on Ollama Cloud is never described as on this computer (TASK-4640)", () => {
  const using = (model_id: string, remote?: boolean, provider_id = "ollama") =>
    ({ provider_id, billing: "local" as const, model_id, options: [{ model_id, name: "", reason: "You picked this one.", remote }] });
  const answer = ANSWERS.find((row) => row.answer.panel === "local")!.answer;
  // A copy of a cloud model can have any name; an older server sends no flag.
  for (const cloud of [using("my-copy", true), using("sample:120b-cloud", true), using("sample:120b-cloud")]) {
    assert.equal(haveNow(cloud, answer), "a model on Ollama Cloud");
    assert.equal(haveNow(cloud, null), "a model on Ollama Cloud");
    assert.equal(choiceReason("ollama", cloud.options[0]!), "You picked this one. Runs on Ollama Cloud, not on this computer.");
    assert.match(smallJobsText(cloud), /on Ollama Cloud/);
    assert.doesNotMatch(smallJobsText(cloud), /then sent online/);
  }
  for (const local of [using("sample:8b", false), using("sample", undefined, "llama-server")]) {
    assert.equal(haveNow(local, answer), "a model on this computer");
    assert.equal(choiceReason(local.provider_id, local.options[0]!), "You picked this one.");
    assert.match(smallJobsText(local), /then sent online/);
  }
  const unknown = using("my-copy");
  assert.equal(haveNow(unknown, answer), "a model in Ollama");
  assert.equal(haveNow(unknown, null), "Ollama");
  assert.doesNotMatch(smallJobsText(unknown), /online|computer|Cloud/);
  assert.equal(seeAllLabel({ ...unknown, model_count: 3 }), "See every model in Ollama");
});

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
  const empty = checkProblem({ status: "no_models", provider_id: "ollama", detail: null, starter: { model_id: "tiny:3b", download: "2.1 GB" } });
  assert.match(empty.help, /\(about 2\.1 GB\), then press Connect again:$/);
  assert.equal(empty.command, "ollama pull tiny:3b");
  const noRoom = checkProblem({ status: "no_models", provider_id: "ollama", detail: null, starter: null });
  assert.match(noRoom.help, /enough memory available for the model we recommend\. Press Change answer/);
  assert.equal(noRoom.command, undefined);
  assert.match(failed("no_models", "llama-server").help, /Start llama-server with a model/);
  assert.equal(failed("no_models", "llama-server").command, undefined);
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

test("a very small model says its answers may be wrong, in the same warning as its speed", () => {
  const tiny = { provider_id: "ollama", detail: null, model_id: "sample:1b", small: true, can_continue: true };
  const quick = checkProblem({ ...tiny, status: "very_small" });
  assert.equal(quick.title, "sample:1b is a very small model.");
  assert.match(quick.help, /simple questions wrong.*larger model on this computer or an online model.*other ways to connect/);
  assert.equal(quick.useAnyway, "sample:1b");
  const slow = checkProblem({ ...tiny, status: "too_slow", minutes: 6 });
  assert.equal(slow.title, "sample:1b is a very small model and may be slow on this computer.");
  assert.match(slow.help, /simple questions wrong.*An online model may work better\.\n\n.*about 6 minutes.*faster\. For other ways to connect/);
  assert.equal(slow.useAnyway, "sample:1b");
  assert.match(checkProblem({ ...tiny, status: "very_small", detail: "It misreads maps." }).help, /complete tasks\. It misreads maps\. A larger model/);
  assert.match(checkProblem({ ...tiny, status: "too_slow", minutes: 6, detail: "It misreads maps." }).help, /complete tasks\. It misreads maps\. An online model/);
  assert.doesNotMatch(checkProblem({ ...tiny, status: "too_slow", minutes: 20, can_continue: false }).help, /smaller model/);
  assert.match(checkProblem({ ...tiny, status: "very_small" }, "Big One").help, /Your bots still use Big One\.$/);
});
