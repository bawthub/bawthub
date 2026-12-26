import assert from "node:assert/strict";
import test from "node:test";
import {
  buildJobPatch, createDraft, enumOptions, parseField, parseSaveError, saveJobConfiguration, supportsField,
  type JobConfigurationValue,
} from "./jobConfigurationDraft";

const job: JobConfigurationValue = {
  id: "idle-reset-global", enabled: true, interval_minutes: 5,
  parameter_schema: {
    type: "object",
    properties: {
      resident_tokens_gt: { type: "integer", default: 100000, minimum: 1, maximum: 2000000 },
      idle_minutes_gt: { type: "integer", default: 15, minimum: 1, maximum: 10080 },
      protected_bot_ids: { type: "array", items: { type: "string" }, default: [] },
      flag: { type: "boolean", default: false },
      label: { type: "string", default: "" },
    },
  },
  parameters: { resident_tokens_gt: 250000, idle_minutes_gt: 30, protected_bot_ids: ["bot-a"], flag: false, label: "test" },
  configuration_error: null,
};

test("draft uses effective values ahead of defaults, and saves nothing unchanged", () => {
  const draft = createDraft(job);
  assert.equal(draft.parameters.resident_tokens_gt, "250000");
  assert.equal(draft.parameters.protected_bot_ids, '["bot-a"]');
  assert.equal(draft.parameters.flag, "false");
  assert.deepEqual(buildJobPatch(job, draft), { patch: {}, errors: {} });
});

test("threshold-only changes send a partial parameters object, not cadence/enablement", () => {
  const draft = createDraft(job);
  draft.parameters.idle_minutes_gt = "45";
  assert.deepEqual(buildJobPatch(job, draft), { patch: { parameters: { idle_minutes_gt: 45 } }, errors: {} });
});

test("legacy jobs allow common settings but never send or migrate parameters", () => {
  const legacy = { ...job, parameter_schema: null, parameters: null, configuration_error: null };
  const draft = createDraft(legacy);
  draft.enabled = false;
  draft.interval = "60";
  draft.parameters = { arbitrary_legacy_key: "changed" };
  assert.deepEqual(buildJobPatch(legacy, draft), { patch: { enabled: false, interval_minutes: 60 }, errors: {} });
});

test("supports every requested field type, empty arrays, false booleans and empty strings", () => {
  const draft = createDraft(job);
  draft.parameters.protected_bot_ids = "[]";
  draft.parameters.flag = "true";
  draft.parameters.label = "";
  assert.deepEqual(buildJobPatch(job, draft).patch, { parameters: { protected_bot_ids: [], flag: true, label: "" } });
  assert.deepEqual(parseField({ type: "boolean" }, "false"), { value: false });
  assert.deepEqual(parseField({ type: "array", items: { type: "string" } }, '["with,comma", "line\\nbreak", ""]'), { value: ["with,comma", "line\nbreak", ""] });
});

for (const [field, values] of Object.entries({
  resident_tokens_gt: ["", "0", "2000001", "1.5", "NaN", "Infinity"],
  idle_minutes_gt: ["0", "10081"],
  protected_bot_ids: ["null", "{}", "[1]", '["ok", null]', "bot-a"],
  flag: ["", "null", "yes"],
})) {
  for (const value of values) test(`inline validation rejects ${field}=${JSON.stringify(value)}`, () => {
    const draft = createDraft(job);
    draft.parameters[field] = value;
    const result = buildJobPatch(job, draft);
    assert.ok(result.errors[`parameters.${field}`]);
    assert.equal(result.patch.parameters, undefined);
  });
}

for (const value of ["", "0", "525601", "1.5", "Infinity"]) {
  test(`cadence rejects ${JSON.stringify(value)}`, () => {
    const draft = createDraft(job);
    draft.interval = value;
    assert.ok(buildJobPatch(job, draft).errors.interval_minutes);
  });
}

test("bounds are inclusive and formatting-only edits do not reanchor schedule", () => {
  for (const value of ["1", "525600"]) assert.equal(buildJobPatch(job, { ...createDraft(job), interval: value }).patch.interval_minutes, Number(value));
  assert.deepEqual(buildJobPatch(job, { ...createDraft(job), interval: "05" }).patch, {});
  for (const [key, max] of [["resident_tokens_gt", 2000000], ["idle_minutes_gt", 10080]] as const) {
    for (const value of [1, max]) assert.deepEqual(parseField(job.parameter_schema!.properties![key], String(value)), { value });
  }
});

test("invalid configuration defaults are previews, never implicit repairs", () => {
  const invalid = { ...job, parameters: null, configuration_error: "Unknown stored key" };
  const draft = createDraft(invalid);
  assert.equal(draft.parameters.resident_tokens_gt, "100000");
  assert.deepEqual(buildJobPatch(invalid, draft), { patch: {}, errors: {} });
  draft.enabled = false;
  assert.deepEqual(buildJobPatch(invalid, draft), { patch: { enabled: false }, errors: {} });
  draft.interval = "60";
  assert.deepEqual(buildJobPatch(invalid, draft), { patch: { enabled: false, interval_minutes: 60 }, errors: {} });
});

test("invalid threshold repair preserves valid stored thresholds and protections", () => {
  const invalid = { ...job, parameters: null, configuration_error: "Invalid idle threshold",
    stored_parameters: { resident_tokens_gt: 350000, idle_minutes_gt: -5, protected_bot_ids: ["fixture-protected"] } };
  const draft = createDraft(invalid);
  assert.equal(draft.parameters.resident_tokens_gt, "350000");
  assert.equal(draft.parameters.protected_bot_ids, '["fixture-protected"]');
  assert.equal(draft.parameters.idle_minutes_gt, "-5");
  draft.enabled = false;
  assert.deepEqual(buildJobPatch(invalid, draft), { patch: { enabled: false }, errors: {} });
  draft.interval = "20";
  assert.deepEqual(buildJobPatch(invalid, draft), { patch: { enabled: false, interval_minutes: 20 }, errors: {} });
  draft.parameters.idle_minutes_gt = "15";
  assert.deepEqual(buildJobPatch(invalid, draft), {
    patch: { enabled: false, interval_minutes: 20, parameters: { idle_minutes_gt: 15 } }, errors: {},
  });
});

test("unsupported and unknown fields are preserved, never coerced or sent", () => {
  const extended = { ...job, parameter_schema: { properties: { ...job.parameter_schema!.properties, complex: { type: "object" } } }, parameters: { ...job.parameters, complex: { nested: 1 }, unknown: "legacy" } };
  const draft = createDraft(extended);
  draft.interval = "10";
  assert.equal(supportsField({ type: "string", anyOf: [] }), false);
  assert.equal(supportsField({ type: "object" }), false);
  assert.deepEqual(buildJobPatch(extended, draft).patch, { interval_minutes: 10 });
});

test("string, enum and array constraints validate without changing input", () => {
  assert.ok(parseField({ type: "string", minLength: 2 }, "x").error);
  assert.ok(parseField({ type: "string", maxLength: 2 }, "xxx").error);
  assert.ok(parseField({ type: "string", pattern: "^bot-" }, "other").error);
  assert.ok(parseField({ type: "string", enum: ["a", "b"] }, "c").error);
  assert.ok(parseField({ type: "array", items: { type: "string", minLength: 2 } }, '["x"]').error);
  assert.ok(parseField({ type: "array", items: { type: "string" }, uniqueItems: true }, '["a", "a"]').error);
});

test("string enums become labelled choices that round-trip through the patch", () => {
  const continuity = {
    type: "string", default: "configured", enum: ["configured", "inline", "none"],
    "x-enum-titles": ["Use bot setting", "Messages only"],
  };
  assert.deepEqual(enumOptions(continuity), [
    { value: "configured", label: "Use bot setting" },
    { value: "inline", label: "Messages only" },
    { value: "none", label: "none" },
  ]);
  assert.equal(enumOptions({ type: "string" }), null);
  assert.equal(enumOptions({ type: "integer", enum: [1, 2] }), null);
  const reset: JobConfigurationValue = {
    id: "reset", enabled: true, interval_minutes: 5,
    parameter_schema: { type: "object", properties: { continuity } },
    parameters: { continuity: "configured" },
  };
  const draft = createDraft(reset);
  assert.equal(draft.parameters.continuity, "configured");
  assert.deepEqual(buildJobPatch(reset, draft).patch, {});
  draft.parameters.continuity = "none";
  assert.deepEqual(buildJobPatch(reset, draft).patch, { parameters: { continuity: "none" } });
});

test("FastAPI validation arrays map item errors to their field and retain all messages", () => {
  const error = parseSaveError({ detail: [
    { loc: ["body", "parameters", "resident_tokens_gt"], msg: "Too large" },
    { loc: ["body", "parameters", "protected_bot_ids", 0], msg: "Unknown bot" },
    { loc: ["body", "interval_minutes"], msg: "Invalid cadence" },
  ] }, 422);
  assert.equal(error.fields["parameters.resident_tokens_gt"], "Too large");
  assert.equal(error.fields["parameters.protected_bot_ids"], "Unknown bot");
  assert.match(error.message, /parameters.protected_bot_ids.0: Unknown bot/);
  assert.equal(error.fields.interval_minutes, "Invalid cadence");
  assert.equal(parseSaveError({ detail: "Unregistered parameters" }, 422).message, "Unregistered parameters");
  assert.equal(parseSaveError({}, 503).message, "Save failed (503).");
});

test("bare parameter-model error locations still map to inline parameter fields", () => {
  const error = parseSaveError({ detail: [{ loc: ["protected_bot_ids", 0], msg: "Invalid bot" }] }, 422, ["protected_bot_ids"]);
  assert.equal(error.fields["parameters.protected_bot_ids"], "Invalid bot");
});

test("save uses job ID, PATCH, and preserves server errors without live writes", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, options?: RequestInit) => {
    assert.equal(url, "/api/chat/proxy/v1/jobs/job%2Fid");
    assert.equal(options?.method, "PATCH");
    assert.equal(options?.body, '{"parameters":{"idle_minutes_gt":25}}');
    return Response.json({ detail: "Cannot update this job" }, { status: 422 });
  });
  await assert.rejects(saveJobConfiguration("job/id", { parameters: { idle_minutes_gt: 25 } }), /Cannot update this job/);
});
