export const MAX_ACTOR_ID_LENGTH = 64;
export const MAX_TASK_REF_LENGTH = 64;
export const MAX_BATCH_IDS = 100;
export const MAX_BATCH_INPUT_ITEMS = 500;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TURN_ID_RE = /^turn-[0-9a-f]{32}$/;
const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9@._:-]{0,63}$/;
const TASK_REF_RE = /^(?:TASK-\d+|[A-Za-z0-9][A-Za-z0-9_-]{0,63})$/i;

export function isCanonicalUuid(value: string): boolean {
  return value.length === 36 && UUID_RE.test(value);
}

export function isCanonicalTurnId(value: string): boolean {
  return value.length === 37 && TURN_ID_RE.test(value);
}

export function isActorId(value: string): boolean {
  return value.length <= MAX_ACTOR_ID_LENGTH && ACTOR_ID_RE.test(value);
}

export function isTaskRef(value: string): boolean {
  return value.length <= MAX_TASK_REF_LENGTH && TASK_REF_RE.test(value);
}

export function dedupeIdentifierBatch(
  values: unknown,
  validator: (value: string) => boolean,
): { values: string[]; inputCount: number } | { error: string } {
  if (values === undefined) return { values: [], inputCount: 0 };
  if (!Array.isArray(values)) return { error: "must be an array" };

  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") return { error: "must contain only strings" };
    const trimmed = value.trim();
    if (!validator(trimmed)) return { error: `contains an invalid identifier: ${trimmed}` };
    unique.add(trimmed);
  }
  return { values: [...unique], inputCount: values.length };
}
