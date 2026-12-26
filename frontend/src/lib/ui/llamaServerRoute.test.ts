import assert from "node:assert/strict";
import { test } from "node:test";

import { accessLaneKind, accessLaneLabel, botRouteSummary } from "@/app/tools/modelCatalogPresentation";

import { accessUseLabel, connectionLabel } from "@/app/models/modelAccessLabels";
import { isLocalAccess } from "@/app/models/modelProviders";

const server = { key: "llama-server", vendor: "local", protocol: "anthropic-messages" as const, auth_mechanism: "configured", engine_kind: null };
const gguf = { key: "local-llamacpp", vendor: "local", protocol: "chat-completions" as const, auth_mechanism: "none", engine_kind: "llama-cpp" };
const cloud = { key: "zai-anthropic", vendor: "zai", protocol: "anthropic-messages" as const, auth_mechanism: "api-key", engine_kind: null };

test("a connected llama.cpp server reads as a local model, not an API-key account", () => {
  assert.deepEqual([server, gguf, cloud].map(isLocalAccess), [true, true, false]);
  assert.equal(accessLaneKind(server), "local");
  assert.equal(accessUseLabel(server), "Chat bots and agents");
  assert.equal(connectionLabel({ ...server, connection: { provider_id: "llama-server", label: "llama.cpp server", state: "ok", detail: null, connected: true } }), "llama.cpp server");
  assert.equal(botRouteSummary({ harness: "claude-proxy" }, { ...server, access_path_key: server.key, access_vendor: "local" }).label, "Claude Code · llama.cpp (local)");
});

test("it stays apart from the engine that loads GGUF files", () => {
  assert.notEqual(accessLaneLabel(server, [server, gguf]), accessLaneLabel(gguf, [server, gguf]));
});
