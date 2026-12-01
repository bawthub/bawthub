import assert from "node:assert/strict";
import { test } from "node:test";
import { serviceRunHref, validateServiceRunTarget } from "./opsServiceLink";

const operation = (spec: object, schema: object = { type: "object", additionalProperties: false, properties: {} }) => ({
  enabled: true, executor_kind: "docker", command_script: JSON.stringify(spec), args_schema_json: JSON.stringify(schema),
});

test("fixed and enum-selected service actions resolve only to their current catalog target", () => {
  const fixed = operation({ action: "restart", compose_project: "proj", compose_service: "app" });
  assert.equal(validateServiceRunTarget(fixed, "proj.app", {}), true);
  assert.equal(validateServiceRunTarget(fixed, "proj.other", {}), false);
  assert.equal(validateServiceRunTarget(fixed, "proj.app", { target: "other" }), false);
  const selected = operation({ action: "restart", compose_project: "proj", compose_service_from_arg: "service" },
    { type: "object", additionalProperties: false, properties: { service: { type: "string", enum: ["app", "db"] } }, required: ["service"] });
  assert.equal(validateServiceRunTarget(selected, "proj.db", { service: "db" }), true);
  assert.equal(validateServiceRunTarget(selected, "proj.db", { service: "app" }), false);
  assert.equal(validateServiceRunTarget(selected, "proj.other", { service: "other" }), false);
});

test("disabled, non-Docker, malformed schema and malformed selector fail closed", () => {
  const valid = operation({ action: "stop", compose_project: "proj", compose_service: "app" });
  assert.equal(validateServiceRunTarget({ ...valid, enabled: false }, "proj.app", {}), false);
  assert.equal(validateServiceRunTarget({ ...valid, executor_kind: "release" }, "proj.app", {}), false);
  assert.equal(validateServiceRunTarget({ ...valid, command_script: "not-json" }, "proj.app", {}), false);
  assert.equal(validateServiceRunTarget({ ...valid, args_schema_json: "{}" }, "proj.app", {}), false);
  assert.equal(validateServiceRunTarget(valid, "proj.app/other", {}), false);
});

test("TTS restart opens the fenced voice controller instead of generic ops admission", () => {
  assert.equal(serviceRunHref("bawthub.tts", {
    operation: "bawthub.restart-tts", action: "restart", args: {},
  }), "/voice/voices");
});

test("the TTS handoff link requires the exact service, operation, action and empty args", () => {
  const restart = { operation: "bawthub.restart-tts", action: "restart", args: {} };
  for (const [id, capability] of [
    ["bawthub.stt", restart],
    ["bawthub.tts", { ...restart, operation: "other.restart" }],
    ["bawthub.tts", { ...restart, action: "stop" }],
    ["bawthub.tts", { ...restart, args: { target: "other" } }],
  ] as const) {
    assert.equal(serviceRunHref(id, capability).startsWith("/ops/approvals?"), true);
  }
});

test("operation links carry bounded service id and selector without exposing container names", () => {
  const href = serviceRunHref("proj.db", { operation: "proj.restart", action: "restart", args: { service: "db" } });
  const params = new URL(href, "https://example.test").searchParams;
  assert.equal(params.get("tab"), "operations");
  assert.equal(params.get("service"), "proj.db");
  assert.equal(params.get("operation"), "proj.restart");
  assert.equal(params.get("action"), "restart");
  assert.deepEqual(JSON.parse(params.get("args") || ""), { service: "db" });
});
