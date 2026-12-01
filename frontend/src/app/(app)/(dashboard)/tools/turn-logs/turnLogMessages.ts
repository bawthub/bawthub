import type { TurnLogDetailResponse } from "@/app/tools/api";

export interface TurnLogMessage { role: string; content: string }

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
    const record = message as { role?: unknown; content?: unknown };
    const role = typeof record.role === "string" && record.role ? record.role : "Message";
    const content = typeof record.content === "string" ? record.content : JSON.stringify(record.content, null, 2) ?? "";
    return { role, content };
  });
}
