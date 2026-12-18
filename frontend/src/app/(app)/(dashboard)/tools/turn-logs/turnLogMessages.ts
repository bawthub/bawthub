import type { TurnLogDetailResponse } from "@/app/tools/api";

export interface TurnLogMessage { role: string; content: string; date?: string }

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function logDate(seconds: unknown): Date | undefined {
  if (typeof seconds !== "number" || seconds <= 0) return;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

export function messagePreview({ role, content }: TurnLogMessage): string {
  // Omit the generated date header only for a known summary, never to infer its role.
  const body = role === "summary" && content.startsWith("[Previous conversation, ")
    ? content.slice(content.indexOf("\n") + 1) : content;
  const text = body.trimStart().slice(0, 201).replace(/\s+/g, " ");
  return text.length > 200 || body.trimStart().length > 201 ? `${text.slice(0, 200)}…` : text;
}

/** The API may JSON-encode a flattened prompt; don't display its escape characters. */
export function decodeLogText(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    const decoded: unknown = JSON.parse(value);
    return typeof decoded === "string" ? decoded : value;
  } catch { return value; }
}

export function turnListPreview(prompt?: string, response?: string): string {
  if (!prompt) return response || "(no prompt)";
  const decoded = decodeLogText(prompt);
  // Length heuristic, not payload detection: long prompts are usually a
  // flattened system+history request, so point at Raw Detail's per-role view
  // instead of showing a clipped system prompt.
  return decoded.length > 600 ? "Open to read full request" : decoded;
}

export function requestMessages(request: TurnLogDetailResponse["request"]): TurnLogMessage[] {
  let value = request;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  if (!value || typeof value !== "object" || !("messages" in value) || !Array.isArray(value.messages)) return [];
  return value.messages.map((message: unknown) => {
    if (!message || typeof message !== "object") return { role: "Message", content: String(message ?? "") };
    const record = message as Record<string, unknown>;
    const role = record.kind === "summary" ? "summary"
      : typeof record.role === "string" && record.role ? record.role : "Message";
    const content = typeof record.content === "string" ? record.content : JSON.stringify(record.content, null, 2) ?? "";
    const end = logDate(record.timestamp);
    const start = role === "summary" ? logDate(record.summary_start) : undefined;
    const date = end && (start && start < end ? day.formatRange(start, end) : day.format(end));
    return { role, content, date };
  });
}
