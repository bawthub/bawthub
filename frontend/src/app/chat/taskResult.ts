import { asRecord, unwrapToolResult } from "./toolResults/parse";

export interface TaskResultInfo {
  id: string;
  shortId: string;
  title?: string;
  status?: string;
}

function taskInfoFromRecord(record: Record<string, unknown>): TaskResultInfo | null {
  if (typeof record.id === "string" && typeof record.shortId === "string") {
    return {
      id: record.id,
      shortId: record.shortId,
      title: typeof record.title === "string" ? record.title : undefined,
      status: typeof record.status === "string" ? record.status : undefined,
    };
  }

  if (record.task && typeof record.task === "object" && !Array.isArray(record.task)) {
    return taskInfoFromRecord(record.task as Record<string, unknown>);
  }

  return null;
}

function extractQuotedField(source: string, field: string): string | undefined {
  const escaped = source.match(new RegExp(`\\\\"${field}\\\\"\\s*:\\s*\\\\"([^"\\\\]*)\\\\"`));
  if (escaped?.[1]) return escaped[1];

  const direct = source.match(new RegExp(`"${field}"\\s*:\\s*"([^"\\\\]*)"`));
  return direct?.[1];
}

function extractTaskInfoFromTruncatedJson(source: string): TaskResultInfo | null {
  const id = extractQuotedField(source, "id");
  const shortId = extractQuotedField(source, "shortId");
  if (!id || !shortId) return null;

  return {
    id,
    shortId,
    title: extractQuotedField(source, "title"),
    status: extractQuotedField(source, "status"),
  };
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The task a task-tool result names, from inside any transport wrapping. */
export function extractTaskInfo(result: unknown): TaskResultInfo | null {
  return unwrapToolResult(result, (value) => {
    // Historical tool-call rows keep a bounded result preview. Large task
    // responses can therefore end mid-JSON after the identifying fields.
    if (typeof value === "string") return isJson(value) ? null : extractTaskInfoFromTruncatedJson(value);
    const record = asRecord(value);
    return record ? taskInfoFromRecord(record) : null;
  });
}
