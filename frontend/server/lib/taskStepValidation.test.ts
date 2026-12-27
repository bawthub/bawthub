import { STEP_STATUSES, STEP_TYPES } from "@/lib/wire/tasks";
import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeStepStatus,
  validateStepBatchUpdates,
  validateStepInputs,
  validateStepPatch,
  validateStepType,
} from "./taskStepValidation";

const STATUS_ERROR_TAIL =
  "must be one of: PENDING, RUNNING, COMPLETED, FAILED, SKIPPED";

test("accepts every canonical step type", () => {
  for (const type of STEP_TYPES) {
    assert.deepEqual(validateStepInputs([{ title: type, type }]), {
      ok: true,
      steps: [{ title: type, type }],
    });
  }
});

test("defaults are allowed when type is omitted", () => {
  assert.deepEqual(validateStepInputs([{ title: "Inspect the code" }]), {
    ok: true,
    steps: [{ title: "Inspect the code" }],
  });
});

test("rejects unknown step types with the exact step index", () => {
  assert.deepEqual(
    validateStepInputs([
      { title: "Valid", type: "PLAN" },
      { title: "Invalid", type: "TEST" },
    ]),
    {
      ok: false,
      error:
        "steps[1].type must be one of: PLAN, READ_FILE, EDIT_FILE, CREATE_FILE, DELETE_FILE, RUN_COMMAND, SEARCH, ASK_USER, REVIEW",
    },
  );
});

test("rejects malformed step collections before the data layer", () => {
  assert.deepEqual(validateStepInputs({ title: "single" }), {
    ok: false,
    error: "steps must be an array",
  });
  assert.deepEqual(validateStepInputs([null]), {
    ok: false,
    error: "steps[0] must be an object",
  });
  assert.deepEqual(validateStepInputs([{ title: "  " }]), {
    ok: false,
    error: "steps[0].title must be a non-empty string",
  });
});

test("single-step and direct type validation share the enum", () => {
  assert.equal(validateStepType("RUN_COMMAND", "step.type"), null);
  assert.equal(
    validateStepType("DEPLOY", "step.type"),
    "step.type must be one of: PLAN, READ_FILE, EDIT_FILE, CREATE_FILE, DELETE_FILE, RUN_COMMAND, SEARCH, ASK_USER, REVIEW",
  );
  assert.deepEqual(
    validateStepInputs(
      { title: "Single", type: "REVIEW" },
      { allowSingle: true },
    ),
    { ok: true, steps: [{ title: "Single", type: "REVIEW" }] },
  );
});

test("status normalization returns copies without mutating inputs or normalizing types", () => {
  for (const status of STEP_STATUSES) {
    const input = Object.freeze({ title: "Step", status: status.toLowerCase() });
    assert.deepEqual(validateStepInputs([input]), { ok: true, steps: [{ title: "Step", status }] });
    const update = Object.freeze({ step_id: "s1", status: status.toLowerCase() });
    const result = validateStepBatchUpdates([update]);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.updates[0].status, status);
    assert.equal(input.status, status.toLowerCase());
    assert.equal(update.status, status.toLowerCase());
  }
  assert.equal(validateStepInputs([{ title: "Step", type: "plan" }]).ok, false);
});

test("step IN_PROGRESS is a diagnostic, never an alias", () => {
  for (const status of ["IN_PROGRESS", "in_progress", "In_PrOgReSs"]) {
    assert.deepEqual(normalizeStepStatus(status), { ok: false, error: `status ${STATUS_ERROR_TAIL}; use RUNNING for a step in progress` });
  }
});

// ── Step status (TASK-1313) ──────────────────────────────────────────────

test("accepts every canonical step status", () => {
  for (const status of STEP_STATUSES) {
    assert.deepEqual(validateStepInputs([{ title: status, status }]), {
      ok: true,
      steps: [{ title: status, status }],
    });
  }
});

test("rejects the statuses bots actually guessed, naming the valid set", () => {
  // IN_PROGRESS/DONE/BLOCKED are the values that produced 500s in the wild.
  for (const status of ["DONE", "BLOCKED", "ſkipped", "revıew", "", " running", 1, null]) {
    assert.deepEqual(
      validateStepInputs([{ title: "Valid" }, { title: "Bad", status }]),
      { ok: false, error: `steps[1].status ${STATUS_ERROR_TAIL}` },
      `status ${String(status)} must be rejected`,
    );
  }
});

test("single-object bodies (POST/PUT allowSingle) validate status too", () => {
  assert.deepEqual(
    validateStepInputs(
      { title: "Single", status: "DONE" },
      { allowSingle: true },
    ),
    { ok: false, error: `steps[0].status ${STATUS_ERROR_TAIL}` },
  );
});

test("step PATCH validation covers status and type, single and batch", () => {
  assert.deepEqual(validateStepPatch({}), { ok: true, value: undefined });
  assert.deepEqual(validateStepPatch({ status: "running", type: "REVIEW" }), { ok: true, value: "RUNNING" });
  assert.deepEqual(
    validateStepPatch({ status: "IN_PROGRESS" }),
    { ok: false, error: `status ${STATUS_ERROR_TAIL}; use RUNNING for a step in progress` },
  );
  assert.deepEqual(
    validateStepPatch({ status: "BLOCKED" }, "updates[2]"),
    { ok: false, error: `updates[2].status ${STATUS_ERROR_TAIL}` },
  );
  assert.deepEqual(
    validateStepPatch({ type: "DEPLOY" }, "updates[0]"),
    { ok: false, error: "updates[0].type must be one of: PLAN, READ_FILE, EDIT_FILE, CREATE_FILE, DELETE_FILE, RUN_COMMAND, SEARCH, ASK_USER, REVIEW" },
  );
});

test("batch validation rejects the whole batch for any malformed row", () => {
  const good = { stepId: "s1", status: "RUNNING" };
  const cases: Array<[unknown, string]> = [
    [null, "updates (non-empty array of {stepId, ...}) is required"],
    [[], "updates (non-empty array of {stepId, ...}) is required"],
    // A row with no id used to be filtered out, letting its sibling persist.
    [[good, { status: "DONE" }], "updates[1] needs a stepId"],
    [[good, { status: "COMPLETED" }], "updates[1] needs a stepId"],
    [[good, { stepId: "" }], "updates[1] needs a stepId"],
    [[good, "s2"], "updates[1] must be an object"],
    [[good, { stepId: "s2", status: "DONE" }], `updates[1].status ${STATUS_ERROR_TAIL}`],
  ];
  for (const [input, error] of cases) {
    assert.deepEqual(validateStepBatchUpdates(input), { ok: false, error });
  }
});

test("batch validation accepts stepId or step_id and keeps only known fields", () => {
  assert.deepEqual(
    validateStepBatchUpdates([
      { stepId: "s1", status: "RUNNING", extra: true },
      { step_id: "s2", type: "REVIEW", output: "ok" },
    ]),
    {
      ok: true,
      updates: [
        { stepId: "s1", title: undefined, status: "RUNNING", type: undefined, output: undefined, filePath: undefined, startedAt: undefined, completedAt: undefined },
        { stepId: "s2", title: undefined, status: undefined, type: "REVIEW", output: "ok", filePath: undefined, startedAt: undefined, completedAt: undefined },
      ],
    },
  );
});
