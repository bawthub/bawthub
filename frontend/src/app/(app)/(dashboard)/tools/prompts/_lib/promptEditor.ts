import type { PromptRecord, PromptTemplateValidateResponse } from "@/app/tools/api";

export type NoticeTone = "success" | "error";
export type PromptNoticeState = { tone: NoticeTone; message: string };
export type EditorTab = "validate" | "preview" | "history";

export type EditorState = {
  title: string;
  category: string;
  format: string;
  body: string;
  requiredVarsText: string;
  metadataText: string;
  changeNote: string;
};

export const UPDATED_BY_STORAGE_KEY = "bawthub-prompts-updated-by";
export const DEFAULT_UPDATED_BY = "ui:bawthub";
export const FORMAT_HINTS = ["plain_text", "json_instruction"] as const;
export const panelClass = "min-w-0 overflow-hidden";
export const promptMonoClass =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";
export const inputClass =
  "min-h-11 min-w-0 rounded-xl border border-white/10 bg-slate-950/70 px-3 py-2 text-reading text-white outline-none transition placeholder:text-white/25 focus:border-cyan-300/35 focus:ring-2 focus:ring-cyan-300/20 sm:text-body";
export const readonlyInputClass =
  "min-h-11 min-w-0 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-reading text-white/65 outline-none sm:text-body";

export function sortPrompts(items: PromptRecord[]) {
  return [...items].sort((a, b) => {
    const left = `${a.category || ""}:${a.title || ""}:${a.key}`.toLowerCase();
    const right = `${b.category || ""}:${b.title || ""}:${b.key}`.toLowerCase();
    return left.localeCompare(right);
  });
}

export function createEditorState(prompt: PromptRecord): EditorState {
  return {
    title: prompt.title || "",
    category: prompt.category || "",
    format: prompt.format || "plain_text",
    body: prompt.body || "",
    requiredVarsText: (prompt.required_vars || []).join(", "),
    metadataText:
      prompt.metadata && Object.keys(prompt.metadata).length > 0
        ? JSON.stringify(prompt.metadata, null, 2)
        : "{}",
    changeNote: "",
  };
}

export function parseDelimitedList(value: string) {
  return value
    .split(/[,\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseMetadataInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "{}") return { metadata: null, error: null };
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      return { metadata: null, error: "Metadata must be a JSON object." };
    }
    return { metadata: parsed as Record<string, unknown>, error: null };
  } catch {
    return { metadata: null, error: "Metadata must be valid JSON." };
  }
}

export function parseVariablesInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      variables: undefined as Record<string, string> | undefined,
      error: null,
    };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        variables: undefined as Record<string, string> | undefined,
        error: "Preview variables must be a JSON object.",
      };
    }
    const variables: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(parsed)) {
      if (typeof rawValue === "string") variables[key] = rawValue;
      else if (rawValue === null || rawValue === undefined) variables[key] = "";
      else if (typeof rawValue === "number" || typeof rawValue === "boolean") {
        variables[key] = String(rawValue);
      } else variables[key] = JSON.stringify(rawValue, null, 2);
    }
    return { variables, error: null };
  } catch {
    return {
      variables: undefined as Record<string, string> | undefined,
      error: "Preview variables must be valid JSON.",
    };
  }
}

export function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** A retired built-in prompt: nothing uses it and the API refuses edits. */
export function isRetiredPrompt(prompt: Pick<PromptRecord, "deprecated"> | null | undefined): boolean {
  return prompt?.deprecated === true;
}

export function retiredPromptMessage(prompt: Pick<PromptRecord, "replaced_by">): string {
  return prompt.replaced_by
    ? `Retired and no longer used. Edit ${prompt.replaced_by} instead.`
    : "Retired and no longer used.";
}

export function promptSourceLabel(prompt: Pick<PromptRecord, "source" | "provenance">) {
  if (prompt.provenance === "product_default") return "Product default";
  if (prompt.provenance === "tenant_override") return "Tenant override";
  return prompt.source === "code_default" ? "Product default" : "Stored prompt";
}

export function promptSourceTone(source?: string, provenance?: string | null) {
  if (provenance === "product_default") return "good" as const;
  if (provenance === "tenant_override") return "warn" as const;
  if (source === "db_override") return "good" as const;
  if (source === "code_default") return "stale" as const;
  return "neutral" as const;
}

export function validationTone(result: PromptTemplateValidateResponse | null) {
  if (!result) return "stale" as const;
  return result.valid ? ("good" as const) : ("bad" as const);
}

export function matchesPrompt(item: PromptRecord, query: string) {
  if (!query) return true;
  return [item.key, item.title, item.category, item.source]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(query);
}

/** Portability eligibility only: publication still requires selected approved export. */
export type PromptSyncClass = "product" | "install";

function parseMetadataObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * True when llm-bawt fixes the row as install-only whatever its metadata says:
 * a non-global scope, an install/persona category or a `persona.*` key.
 */
export function promptSyncLocked(category: string, key = "", global = true): boolean {
  return !global
    || ["persona", "install"].includes(category.trim().toLowerCase())
    || key.toLowerCase().startsWith("persona.");
}

/** Effective sync class of a draft; the one copy of llm-bawt prompt_sync.classify. */
export function promptSyncClass(metadataText: string, category: string, key = "", global = true): PromptSyncClass {
  if (promptSyncLocked(category, key, global)) return "install";
  const explicit = parseMetadataObject(metadataText)?.sync;
  if (explicit === "product" || explicit === "install") return explicit;
  return "product";
}

/** Returns metadataText with `sync` set, or null when the metadata JSON is invalid. */
export function withPromptSyncClass(metadataText: string, value: PromptSyncClass): string | null {
  const metadata = parseMetadataObject(metadataText);
  if (!metadata) return null;
  return JSON.stringify({ ...metadata, sync: value }, null, 2);
}

// PUT /v1/prompts/{key} is an upsert, so "New prompt" must refuse keys that
// already exist or it replaces that prompt's body with the placeholder.
export function newPromptKeyError(key: string, prompts: Pick<PromptRecord, "key">[] | null | undefined): string | null {
  if (!key) return "Key is required.";
  if (!prompts) return "Prompt list is still loading; try again once it loads.";
  if (prompts.some((item) => item.key === key)) return `A prompt with key "${key}" already exists. Open it from the list to edit it.`;
  return null;
}
