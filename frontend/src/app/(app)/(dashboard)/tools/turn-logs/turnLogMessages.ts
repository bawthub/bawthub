import type { TurnLogDetailResponse } from "@/app/tools/api";

export interface TurnLogMessage {
  role: string;
  content: string;
  date?: string;
  /** Place in the request as sent, from 1. */
  number: number;
  /** The server's note about this turn. */
  isTurnContext?: boolean;
  /** The readable text of content sent as typed parts (text plus images). */
  partsText?: string;
}

const TURN_CONTEXT_HEADER = "[Context for this turn, not from the user]\n";

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const dayTime = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
});

function logDate(seconds: unknown): Date | undefined {
  if (typeof seconds !== "number" || seconds <= 0) return;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

export function messagePreview({ role, content, isTurnContext }: TurnLogMessage): string {
  // Omit a generated header only for a message already known to have one, never to infer its role.
  const body = isTurnContext || (role === "summary" && content.startsWith("[Previous conversation, "))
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
  const messages = value.messages.map((message: unknown, index): TurnLogMessage => {
    const number = index + 1;
    if (!message || typeof message !== "object") return { role: "Message", content: String(message ?? ""), number };
    const record = message as Record<string, unknown>;
    const role = record.kind === "summary" ? "summary"
      : typeof record.role === "string" && record.role ? record.role : "Message";
    const content = typeof record.content === "string" ? record.content : JSON.stringify(record.content, null, 2) ?? "";
    const end = logDate(record.timestamp);
    const start = role === "summary" ? logDate(record.summary_start) : undefined;
    const range = start && end && start.toDateString() !== end.toDateString() ? day : dayTime;
    const date = end && (start && start < end ? range.formatRange(start, end) : dayTime.format(end));
    return { role, content, date, number, partsText: partsText(record.content) };
  });
  // The server puts its note right before the message that started the turn.
  // Anywhere else, the same text is something a user pasted.
  const note = messages.at(-2);
  if (note?.role !== "user" || !note.content.startsWith(TURN_CONTEXT_HEADER)) return messages;
  return messages.map((m) => m === note ? { ...m, role: "Context for this turn", isTurnContext: true } : m);
}

function partsText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return;
  const texts = content.flatMap((part: unknown) =>
    part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : []);
  return texts.length ? texts.join("\n\n") : undefined;
}

/** What started the turn. The log may hold the whole request flattened into one
 * string instead; then the request's own last user message is the prompt. */
export function turnPrompt(prompt: string | undefined, messages: TurnLogMessage[]): string {
  const last = messages.findLast((m) => m.role === "user");
  const sent = last ? last.partsText ?? last.content : "";
  if (!prompt) return sent;
  const decoded = decodeLogText(prompt);
  const flattened = decoded !== prompt || decoded.indexOf(sent.trim()) > 0;
  return sent && flattened ? sent : decoded;
}

export interface TurnContextSection { title: string; body: string }

/** Plainer names for the server's own headings; any other heading shows as written. */
const SECTION_TITLES: Record<string, string> = {
  "time since your last conversation": "Last conversation",
  "things you remember with them": "Memories",
};

/** The context note as titled sections. Text under no heading is kept as a "Note". */
export function turnContextSections(note: string): TurnContextSection[] {
  const sections: { title: string; lines: string[] }[] = [{ title: "Note", lines: [] }];
  for (const line of note.slice(note.startsWith(TURN_CONTEXT_HEADER) ? TURN_CONTEXT_HEADER.length : 0).split("\n")) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1] ?? /^([A-Z][A-Z0-9 ,'’&/-]{3,}):\s*$/.exec(line)?.[1];
    if (heading) sections.push({ title: SECTION_TITLES[heading.toLowerCase()] ?? heading, lines: [] });
    else sections.at(-1)!.lines.push(line);
  }
  return sections.flatMap(({ title, lines }, index) => {
    const body = lines.join("\n").trim();
    if (!body) return index ? [{ title, body }] : [];
    // The server adds its tips after the list of memories, with no heading of their own.
    const tips = title === "Memories" ? /(?:^|\n)- .*\n\s*\n(?!\s*- )/.exec(body) : null;
    if (!tips) return [{ title, body }];
    const end = tips.index + tips[0].length;
    return [{ title, body: body.slice(0, end).trim() }, { title: "Tips", body: body.slice(end).trim() }];
  });
}

/** A section's text as paragraphs and "- " lists. An indented line belongs to the item above it. */
export function contextBlocks(body: string): ({ text: string } | { items: string[] })[] {
  const blocks: ({ text: string } | { items: string[] })[] = [];
  let open = false;
  for (const line of body.split("\n")) {
    const last = blocks.at(-1);
    const item = /^\s*- (.*)$/.exec(line)?.[1];
    if (item !== undefined) {
      if (last && "items" in last) last.items.push(item);
      else blocks.push({ items: [item] });
    } else if (!line.trim()) {
      open = false;
      continue;
    } else if (open && last && "items" in last && /^\s/.test(line)) {
      last.items[last.items.length - 1] += `\n${line.trim()}`;
    } else if (open && last && "text" in last) last.text += `\n${line}`;
    else blocks.push({ text: line });
    open = true;
  }
  return blocks;
}

export const toolCountLabel = (count: number) => `${count} ${count === 1 ? "tool" : "tools"}`;

export type TurnState ="running" | "failed" | "done";

export function turnState(status?: string): TurnState {
  if (/streaming|running|pending/i.test(status ?? "")) return "running";
  return /error|fail/i.test(status ?? "") ? "failed" : "done";
}
