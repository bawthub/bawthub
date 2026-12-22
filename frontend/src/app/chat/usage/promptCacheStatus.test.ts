import assert from "node:assert/strict";
import test from "node:test";
import type { Message, TokenUsage } from "../messageTypes";
import { selectComposerUsage } from "./composerUsage";
import { promptCacheStatus } from "./promptCacheStatus";

const END_S = 1_700_000_000;
const counts = { input_tokens: 2, cache_read_tokens: 1_000, cache_creation_tokens: 50, output_tokens: 10, usage_status: "final" };
const claude = (ttl: string) => ({ ...counts, prompt_cache: { route: "native", sdk_ttl: ttl } }) as TokenUsage;
const proxy = { ...counts, prompt_cache: { route: "proxy", sdk_ttl: "not_applicable" } } as TokenUsage;
const restored = { ...counts, usage_status: "estimated" } as TokenUsage;
const reply = (tokenUsage: TokenUsage, id = "a") =>
  ({ id, role: "assistant", content: "ok", tokenUsage, completedAt: END_S, timestamp: END_S }) as unknown as Message;
const status = (messages: Message[], running = false, harness?: string) =>
  promptCacheStatus(messages, selectComposerUsage("bot", messages, []), running, harness);

test("a finished Claude reply counts down its own cache setting", () => {
  assert.deepEqual(status([reply(claude("5m"))]), { kind: "until", untilMs: END_S * 1000 + 300_000 });
  assert.deepEqual(status([reply(claude("1h"))]), { kind: "until", untilMs: END_S * 1000 + 3_600_000 });
});

test("while the bot works the cache is in use, not counting from the previous reply", () => {
  assert.deepEqual(status([reply(claude("5m"))], true), { kind: "in-use" });
});

test("a reset says the cache starts with the next reply instead of vanishing", () => {
  assert.deepEqual(status([reply(claude("5m")), reply(restored, "b")]), { kind: "not-started" });
});

test("a Claude reply with no end time says so", () => {
  assert.deepEqual(promptCacheStatus([], { usage: claude("5m") }, false), { kind: "unknown" });
});

test("bots without this cache show nothing, working or not", () => {
  assert.equal(status([reply(proxy)]), null);
  assert.equal(status([reply(claude("5m")), reply(proxy, "b")], true), null);
  assert.equal(status([reply(restored)]), null);
});

test("a Claude bot keeps its line when no loaded reply records a cache setting", () => {
  assert.deepEqual(status([reply(restored)], false, "claude-code"), { kind: "not-started" });
  assert.deepEqual(status([reply(restored)], true, "claude-code"), { kind: "in-use" });
});

test("a model switch follows the bot's current route, not its older replies", () => {
  assert.deepEqual(status([reply(proxy), reply(restored, "b")], false, "claude-code"), { kind: "not-started" });
  assert.deepEqual(status([reply(proxy)], false, "claude-code"), { kind: "not-started" });
  assert.equal(status([reply(claude("5m")), reply(restored, "b")], false, "claude-proxy"), null);
  assert.equal(status([reply(claude("5m"))], true, "codex"), null);
});
