import { asRecord, toolArgs } from "./parse";

const IDENTIFIERS = [
  "task_id", "task_ids", "q", "query", "operation", "job_id", "message_id", "id",
  "target_bot_id", "bot_id", "bot", "file_path", "path", "command", "pattern", "url",
  "prompt", "script", "name", "provider", "status", "since", "until", "limit",
];

const BRIEF_CHARS = 100;
const SUMMARY_FIELDS = 3;
const SUMMARY_CHARS = 200;

/** A bounded preview: never serialize or walk an argument tree just to clip it. */
function brief(value: unknown): string {
  if (typeof value === "string") {
    const prefix = value.slice(0, BRIEF_CHARS).replace(/\s+/g, " ").trim();
    return `${prefix}${value.length > BRIEF_CHARS ? "…" : ""}`;
  }
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (value && typeof value === "object") return "{…}";
  return String(value);
}

export function readableRequest(args: unknown): unknown {
  return asRecord(args) ? toolArgs(args) : args;
}

export function requestSummary(args: unknown): string {
  const value = readableRequest(args);
  const record = asRecord(value);
  if (!record) return value == null ? "No arguments" : brief(value);
  const keys = Object.keys(record);
  if (!keys.length) return "No arguments";
  const firstQuestion = Array.isArray(record.questions) ? asRecord(record.questions[0]) : null;
  if (typeof firstQuestion?.question === "string") return `question: ${brief(firstQuestion.question)}`;
  const preferred = IDENTIFIERS.filter(key => Object.hasOwn(record, key));
  const selected = [...preferred, ...keys.filter(key => !preferred.includes(key))].slice(0, SUMMARY_FIELDS);
  const summary = selected.map(key => `${key}: ${brief(record[key])}`).join(" · ");
  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/** Does the one-line summary leave out part of the request? */
export function requestIsCut(args: unknown): boolean {
  const value = readableRequest(args);
  const record = asRecord(value);
  const cut = (item: unknown) => typeof item === "string" ? item.length > BRIEF_CHARS : !!item && typeof item === "object";
  if (!record) return cut(value);
  const items = Object.values(record);
  return items.length > SUMMARY_FIELDS || items.some(cut) || requestSummary(args).length >= SUMMARY_CHARS;
}

/** Every argument in full, text as written; the exact JSON stays under Raw. */
export function requestFieldsText(args: unknown): string {
  const record = asRecord(readableRequest(args));
  if (!record) return requestText(args);
  return Object.entries(record).map(([key, value]) => {
    const text = typeof value === "string" ? value : requestText(value);
    return `${key}:${text.includes("\n") ? "\n" : " "}${text}`;
  }).join("\n");
}

export function requestText(args: unknown): string {
  const value = readableRequest(args);
  if (typeof value === "string") return value;
  try { return JSON.stringify(value ?? null, null, 2) ?? String(value); }
  catch { return String(value); }
}
