import assert from "node:assert/strict";
import { test } from "node:test";
import { operationLabel } from "./liveOpsJobs";
import { backUpMessage, isRestartOperation, restartPhrase, restartTarget } from "./restartNames";

const phrase = (operation: string, args: Record<string, unknown> = {}) => restartPhrase(restartTarget({ operation, args }));

test("every restart op names its service in plain words", () => {
  for (const [operation, args, expected] of [
    ["llm-bawt.restart-app", {}, "the chat server (llm-bawt)"],
    ["llm-bawt.restart-redis", {}, "the bot message relay (Redis)"],
    ["llm-bawt.restart-bridge", { bridge: "claude-code-bridge" }, "the Claude and Codex bots"],
    ["llm-bawt.restart-bridge", { bridge: "codex-bridge" }, "the Codex bots"],
    ["llm-bawt.restart-aux", { service: "local-model-bridge" }, "local models"],
    ["llm-bawt.restart-aux", { service: "crawl4ai" }, "the web page reader (Crawl4AI)"],
    ["llm-bawt.restart-aux", { service: "playwright-mcp" }, "the bots' test browser (Playwright)"],
    ["llm-bawt.restart-house", { house: "house-h2" }, "bot house h2"],
    ["llm-bawt.restart-house", { house: "h2", override_occupied: true }, "bot house h2"],
    ["bawthub.restart-backend", {}, "the voice server (calls and dictation)"],
    ["bawthub.restart-frontend", {}, "the dev web app"],
    ["bawthub.restart-tts", {}, "text-to-speech"],
    ["container.restart", { container: "llm-bawt-ops-reconciler-1" }, "the ops runner (restarts and releases)"],
    ["container.restart", { container: "llm-bawt-local-model-bridge" }, "local models"],
    ["container.restart", { container: "bawthub-frontend-1" }, "the dev web app"],
    ["container.restart", { container: "bawthub-frontend-prod-1" }, "the web app"],
    ["container.restart", { container: "llm-bawt-house-h3" }, "bot house h3"],
  ] as const) assert.equal(phrase(operation, args), expected, `${operation} ${JSON.stringify(args)}`);
});

test("a service the map doesn't know keeps its full container name", () => {
  assert.equal(phrase("container.restart", { container: "bawthub-sample-1" }), "bawthub-sample-1");
  assert.equal(phrase("container.restart", { container: "SampleProxy" }), "SampleProxy");
  assert.equal(phrase("llm-bawt.restart-sample-worker"), "llm-bawt-sample-worker");
  assert.equal(phrase("llm-bawt.restart-aux", { service: "sample" }), "llm-bawt-sample");
  assert.equal(phrase("llm-bawt.restart-aux", { service: "constructor" }), "llm-bawt-constructor");
  assert.equal(phrase("container.restart"), "a service");
});

test("the back-up toast and queued labels use the same names", () => {
  const back = (operation: string, args: Record<string, unknown> = {}) => backUpMessage(restartTarget({ operation, args }));
  assert.equal(back("llm-bawt.restart-app"), "The chat server (llm-bawt) is back up.");
  assert.equal(back("llm-bawt.restart-bridge", { bridge: "claude-code-bridge" }), "The Claude and Codex bots are back up.");
  assert.equal(back("llm-bawt.restart-aux", { service: "local-model-bridge" }), "Local models are back up.");
  assert.equal(back("llm-bawt.restart-house", { house: "house-h2" }), "Bot house h2 is back up.");
  assert.equal(back("container.restart", { container: "bawthub-sample-1" }), "bawthub-sample-1 is back up.");
  assert.equal(operationLabel({ operation: "llm-bawt.restart-app", args: {} }), "chat server (llm-bawt) restart");
  assert.equal(operationLabel({ operation: "bawthub.release-prod", args: {} }), "release prod");
  assert.equal(isRestartOperation("llm-bawt.test-run"), false);
});
