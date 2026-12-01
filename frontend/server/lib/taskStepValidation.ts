import type { $Enums } from "@prisma/client";
import { normalizeStatus, type StatusValidationResult } from "./statusValidation";

export const STEP_TYPES = [
  "PLAN",
  "READ_FILE",
  "EDIT_FILE",
  "CREATE_FILE",
  "DELETE_FILE",
  "RUN_COMMAND",
  "SEARCH",
  "ASK_USER",
  "REVIEW",
] as const;

export type StepType = (typeof STEP_TYPES)[number];

// Mirrors Prisma's StepStatus enum (TASK-1313). A status outside it used to
// reach Prisma and surface as an opaque 500 instead of a 400.
export const STEP_STATUSES = [
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "SKIPPED",
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

// Compile-time parity with the schema: adding or removing an enum value in
// prisma/schema.prisma without updating these lists fails the type-check.
type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const STEP_TYPES_MATCH_SCHEMA: SameMembers<StepType, $Enums.StepType> = true;
const STEP_STATUSES_MATCH_SCHEMA: SameMembers<StepStatus, $Enums.StepStatus> = true;
void STEP_TYPES_MATCH_SCHEMA;
void STEP_STATUSES_MATCH_SCHEMA;

export type ValidatedStepInput = Record<string, unknown> & {
  title: string;
  type?: StepType;
  status?: StepStatus;
};

export type StepValidationResult =
  | { ok: true; steps: ValidatedStepInput[] }
  | { ok: false; error: string };

const STEP_TYPE_SET = new Set<string>(STEP_TYPES);
const STEP_TYPE_LIST = STEP_TYPES.join(", ");
const STEP_STATUS_HINTS = { IN_PROGRESS: "use RUNNING for a step in progress" };

export function isStepType(value: unknown): value is StepType {
  return typeof value === "string" && STEP_TYPE_SET.has(value);
}

export function validateStepType(
  value: unknown,
  field = "type",
): string | null {
  if (value === undefined) return null;
  if (isStepType(value)) return null;
  return `${field} must be one of: ${STEP_TYPE_LIST}`;
}

export function normalizeStepStatus(value: unknown, field = "status") {
  return normalizeStatus(value, STEP_STATUSES, field, STEP_STATUS_HINTS);
}

export function validateStepStatus(value: unknown, field = "status"): string | null {
  const result = normalizeStepStatus(value, field);
  return result.ok ? null : result.error;
}

/**
 * Validate both enum fields and return the canonical status for persistence.
 * `prefix` names the entry in the error, e.g. "updates[2]"; omitted for the
 * single-step route, where fields are top-level. Types remain case-sensitive.
 */
export function validateStepPatch(
  patch: { type?: unknown; status?: unknown },
  prefix?: string,
): StatusValidationResult<StepStatus> {
  const field = (name: string) => (prefix ? `${prefix}.${name}` : name);
  const typeError = validateStepType(patch.type, field("type"));
  if (typeError) return { ok: false, error: typeError };
  return normalizeStepStatus(patch.status, field("status"));
}

export type StepBatchUpdate = {
  stepId: string;
  title?: unknown;
  status?: StepStatus;
  type?: StepType;
  output?: unknown;
  filePath?: unknown;
  startedAt?: unknown;
  completedAt?: unknown;
};

export type StepBatchValidationResult =
  | { ok: true; updates: StepBatchUpdate[] }
  | { ok: false; error: string };

/**
 * Validate a whole batch PATCH before any write. Every row must be an object
 * with a step id (`stepId` or `step_id`) and valid enum fields; one bad row
 * rejects the batch, so a valid sibling is never persisted on its own.
 */
export function validateStepBatchUpdates(
  input: unknown,
): StepBatchValidationResult {
  if (!Array.isArray(input) || input.length === 0) {
    return {
      ok: false,
      error: "updates (non-empty array of {stepId, ...}) is required",
    };
  }

  const updates: StepBatchUpdate[] = [];
  for (let index = 0; index < input.length; index += 1) {
    const raw = input[index];
    const prefix = `updates[${index}]`;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: `${prefix} must be an object` };
    }

    const row = raw as Record<string, unknown>;
    const stepId = row.stepId ?? row.step_id;
    if (typeof stepId !== "string" || !stepId) {
      return { ok: false, error: `${prefix} needs a stepId` };
    }

    const validation = validateStepPatch(row, prefix);
    if (!validation.ok) return validation;

    updates.push({
      stepId,
      title: row.title,
      status: validation.value,
      type: row.type as StepType | undefined,
      output: row.output,
      filePath: row.filePath,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
    });
  }

  return { ok: true, updates };
}

export function validateStepInputs(
  input: unknown,
  options: { allowSingle?: boolean; field?: string } = {},
): StepValidationResult {
  const field = options.field ?? "steps";
  const values = Array.isArray(input)
    ? input
    : options.allowSingle
      ? [input]
      : null;

  if (values === null) {
    return { ok: false, error: `${field} must be an array` };
  }

  const steps: ValidatedStepInput[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const raw = values[index];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: `${field}[${index}] must be an object` };
    }

    const step = raw as Record<string, unknown>;
    if (typeof step.title !== "string" || !step.title.trim()) {
      return {
        ok: false,
        error: `${field}[${index}].title must be a non-empty string`,
      };
    }

    const validation = validateStepPatch(step, `${field}[${index}]`);
    if (!validation.ok) return validation;

    steps.push({
      ...step,
      ...(validation.value !== undefined && { status: validation.value }),
    } as ValidatedStepInput);
  }

  return { ok: true, steps };
}
