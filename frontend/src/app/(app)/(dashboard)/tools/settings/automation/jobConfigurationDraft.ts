export interface ParameterFieldSchema {
  type?: string;
  title?: string;
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  enum?: unknown[];
  items?: ParameterFieldSchema;
  [key: string]: unknown;
}

export interface ParameterSchema {
  type?: string;
  properties?: Record<string, ParameterFieldSchema>;
  required?: string[];
}

export interface JobConfigurationValue {
  id: string;
  enabled: boolean;
  interval_minutes: number;
  parameter_schema?: ParameterSchema | null;
  parameters?: Record<string, unknown> | null;
  configuration_error?: string | null;
  stored_parameters?: Record<string, unknown> | null;
}

export type ParameterDraft = Record<string, string>;
export interface ConfigurationDraft {
  enabled: boolean;
  interval: string;
  parameters: ParameterDraft;
}
export interface JobPatch {
  enabled?: boolean;
  interval_minutes?: number;
  parameters?: Record<string, unknown>;
}

export const intervalSchema: ParameterFieldSchema = {
  type: "integer", title: "Interval (minutes)", minimum: 1, maximum: 525600,
};

export function supportsField(schema: ParameterFieldSchema): boolean {
  // Complex schema branches need a dedicated editor, not a lossy coercion.
  if (schema.anyOf || schema.oneOf || schema.allOf || schema.$ref) return false;
  return ["integer", "number", "string", "boolean"].includes(schema.type ?? "") ||
    (schema.type === "array" && schema.items?.type === "string" && supportsField(schema.items));
}

export interface EnumOption { value: string; label: string }

/** A string enum renders as a choice; `x-enum-titles` (parallel to `enum`) labels it. */
export function enumOptions(schema: ParameterFieldSchema): EnumOption[] | null {
  const values = schema.enum;
  if (schema.type !== "string" || !values?.length || values.some((item) => typeof item !== "string")) return null;
  const titles = Array.isArray(schema["x-enum-titles"]) ? schema["x-enum-titles"] : [];
  return (values as string[]).map((value, index) => ({
    value, label: typeof titles[index] === "string" && titles[index] ? titles[index] : value,
  }));
}

export function displayValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value) ?? "Not set";
}

function draftValue(schema: ParameterFieldSchema, value: unknown): string {
  if (value === undefined) return "";
  return schema.type === "string" && typeof value === "string" ? value : JSON.stringify(value) ?? "";
}

export function createDraft(job: JobConfigurationValue): ConfigurationDraft {
  const values = job.parameters ?? job.stored_parameters;
  return {
    enabled: job.enabled,
    interval: String(job.interval_minutes),
    parameters: Object.fromEntries(Object.entries(job.parameter_schema?.properties ?? {}).map(([key, schema]) => [
      key, draftValue(schema, values && key in values ? values[key] : schema.default),
    ])),
  };
}

export function parseField(schema: ParameterFieldSchema, raw: string): { value?: unknown; error?: string } {
  if (!supportsField(schema)) return { error: "This parameter type is read-only in this editor." };
  let value: unknown = raw;
  if (schema.type === "integer" || schema.type === "number") {
    if (!raw.trim()) return { error: "Enter a number." };
    value = Number(raw);
    if (!Number.isFinite(value) || (schema.type === "integer" && !Number.isSafeInteger(value))) {
      return { error: schema.type === "integer" ? "Enter a whole number." : "Enter a finite number." };
    }
    const number = value as number;
    if (schema.minimum !== undefined && number < schema.minimum) return { error: `Must be at least ${schema.minimum}.` };
    if (schema.maximum !== undefined && number > schema.maximum) return { error: `Must be at most ${schema.maximum}.` };
    if (schema.exclusiveMinimum !== undefined && number <= schema.exclusiveMinimum) return { error: `Must be greater than ${schema.exclusiveMinimum}.` };
    if (schema.exclusiveMaximum !== undefined && number >= schema.exclusiveMaximum) return { error: `Must be less than ${schema.exclusiveMaximum}.` };
  } else if (schema.type === "boolean") {
    if (raw !== "true" && raw !== "false") return { error: "Choose true or false." };
    value = raw === "true";
  } else if (schema.type === "array") {
    try { value = JSON.parse(raw); } catch { return { error: 'Enter a JSON array of strings, e.g. ["bot-id"], or [] for none.' }; }
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return { error: "Every array item must be a string." };
    if (schema.minItems !== undefined && value.length < schema.minItems) return { error: `Enter at least ${schema.minItems} items.` };
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return { error: `Enter at most ${schema.maxItems} items.` };
    if (schema.uniqueItems && new Set(value).size !== value.length) return { error: "Items must be unique." };
    for (let index = 0; index < value.length; index++) {
      const result = parseField(schema.items!, value[index]);
      if (result.error) return { error: `Item ${index + 1}: ${result.error}` };
    }
  } else if (schema.type === "string") {
    if (schema.minLength !== undefined && raw.length < schema.minLength) return { error: `Use at least ${schema.minLength} characters.` };
    if (schema.maxLength !== undefined && raw.length > schema.maxLength) return { error: `Use at most ${schema.maxLength} characters.` };
    if (schema.pattern) {
      // Python JSON Schema patterns may not be valid JavaScript regexes; the API remains authoritative.
      try { if (!new RegExp(schema.pattern).test(raw)) return { error: `Must match ${schema.pattern}.` }; } catch { /* validate on server */ }
    }
  }
  if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    return { error: `Choose one of: ${schema.enum.map(displayValue).join(", ")}.` };
  }
  return { value };
}

export function buildJobPatch(job: JobConfigurationValue, draft: ConfigurationDraft): {
  patch: JobPatch;
  errors: Record<string, string>;
} {
  const initial = createDraft(job);
  const patch: JobPatch = {};
  const errors: Record<string, string> = {};
  if (draft.enabled !== job.enabled) patch.enabled = draft.enabled;
  if (draft.interval !== initial.interval) {
    const parsed = parseField(intervalSchema, draft.interval);
    if (parsed.error) errors.interval_minutes = parsed.error;
    else if (parsed.value !== job.interval_minutes) patch.interval_minutes = parsed.value as number;
  }
  // A null schema is explicitly unmigrated: never send any parameters, even {}.
  for (const [key, schema] of Object.entries(job.parameter_schema?.properties ?? {})) {
    // Defaults are previews, not implicit repair. Common settings must stay independent.
    if (!supportsField(schema) || draft.parameters[key] === initial.parameters[key]) continue;
    const parsed = parseField(schema, draft.parameters[key] ?? "");
    if (parsed.error) errors[`parameters.${key}`] = parsed.error;
    else if (JSON.stringify(parsed.value) !== JSON.stringify(job.parameters?.[key])) {
      patch.parameters ??= {};
      patch.parameters[key] = parsed.value;
    }
  }
  return { patch, errors };
}

export class JobSaveError extends Error {
  constructor(message: string, public fields: Record<string, string> = {}) {
    super(message);
  }
}

export function parseSaveError(body: unknown, status: number, parameterKeys: string[] = []): JobSaveError {
  const data = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const detail = data.detail;
  const fields: Record<string, string> = {};
  if (Array.isArray(detail)) {
    const messages = detail.map((entry: unknown) => {
      if (!entry || typeof entry !== "object") return String(entry);
      const issue = entry as { loc?: unknown[]; msg?: string };
      const path = Array.isArray(issue.loc) ? issue.loc.filter((part) => part !== "body") : [];
      const message = typeof issue.msg === "string" ? issue.msg : "Invalid value.";
      // Parameter-model validation may return a bare field path instead of a request-body path.
      const key = path[0] === "parameters" ? path.slice(0, 2).join(".")
        : parameterKeys.includes(String(path[0])) ? `parameters.${path[0]}` : path.join(".");
      if (key) fields[key] = fields[key] ? `${fields[key]} ${message}` : message;
      return `${path.length ? `${path.join(".")}: ` : ""}${message}`;
    });
    return new JobSaveError(messages.join(" ") || `Save failed (${status}).`, fields);
  }
  return new JobSaveError(
    typeof detail === "string" ? detail : typeof data.error === "string" ? data.error : `Save failed (${status}).`,
  );
}

export async function saveJobConfiguration(jobId: string, patch: JobPatch): Promise<void> {
  const response = await fetch(`/api/chat/proxy/v1/jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const text = await response.text();
    let body: unknown;
    try { body = JSON.parse(text); } catch { body = { detail: text }; }
    throw parseSaveError(body, response.status, Object.keys(patch.parameters ?? {}));
  }
}
