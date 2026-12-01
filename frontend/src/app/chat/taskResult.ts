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

/**
 * Extract task metadata from direct task-tool results and MCP transport wrappers.
 * Some MCP clients preserve a content block's `type: "text"`; others flatten it
 * to `{ text: "<json>" }`, so text payloads are identified by value rather than
 * by requiring the optional type marker.
 */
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

export function extractTaskInfo(result: unknown): TaskResultInfo | null {
  if (result == null) return null;

  let data = result;
  if (typeof result === "string") {
    try {
      data = JSON.parse(result);
    } catch {
      // Historical tool-call rows keep a bounded result preview. Large task
      // responses can therefore end mid-JSON after the identifying fields.
      return extractTaskInfoFromTruncatedJson(result);
    }
  }

  if (Array.isArray(data)) {
    for (const item of data) {
      const payload =
        typeof item === "string"
          ? item
          : item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string"
            ? (item as Record<string, unknown>).text
            : null;
      const taskInfo = extractTaskInfo(payload);
      if (taskInfo) return taskInfo;
    }
    return null;
  }

  if (!data || typeof data !== "object") return null;

  const record = data as Record<string, unknown>;
  const direct = taskInfoFromRecord(record);
  if (direct) return direct;

  if (Array.isArray(record.content)) {
    return extractTaskInfo(record.content);
  }

  return null;
}
