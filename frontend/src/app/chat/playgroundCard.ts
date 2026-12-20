/**
 * TASK-2195: a `playground_send` tool call shown as an artifact card in chat.
 * React-free: recognize the call, read its receipt, and talk to the metadata
 * and preview routes, neither of which marks the artifact read. Opening goes
 * through the Playground client on the user's click.
 */
import type { ToolActivityCall } from "./activity/agentActivity";
import { isMcpStyleToolName, normalizeToolName } from "./toolPresentation";
import { asRecord, str, unwrapToolResult } from "./toolResults/parse";
import { PLAYGROUND_KINDS, type PlaygroundArtifact, type PlaygroundKind } from "@/app/(app)/(dashboard)/playground/api";

const ID_RE = /^pg_[0-9A-Za-z]{10,40}$/;

export type PlaygroundReceipt = {
  id: string;
  kind: PlaygroundKind;
  title: string;
  note: string | null;
  senderBotId: string | null;
};

export function isPlaygroundSendName(name: string): boolean {
  return isMcpStyleToolName(name) && normalizeToolName(name) === "playground_send";
}

/** The artifact a completed, successful send produced; null otherwise. */
export function playgroundReceipt(call: ToolActivityCall): PlaygroundReceipt | null {
  if (!isPlaygroundSendName(call.name) || call.status !== "completed" || call.error === true) return null;
  const args = asRecord(call.arguments) ?? {};
  return unwrapToolResult(call.result, (value) => {
    const row = asRecord(value);
    const id = str(row?.id);
    const kind = str(row?.kind);
    if (!row || !id || !ID_RE.test(id) || !kind || !PLAYGROUND_KINDS.includes(kind as PlaygroundKind)) return null;
    return {
      id,
      kind: kind as PlaygroundKind,
      title: str(row.title) ?? str(args.title) ?? "Artifact",
      note: str(row.note) ?? str(args.note) ?? null,
      senderBotId: str(row.sender_bot_id) ?? str(args.bot_id)?.toLowerCase() ?? null,
    };
  });
}

/** The receipt's facts the artifact card below doesn't already show. */
export function playgroundFacts(result: unknown): [string, string][] | null {
  return unwrapToolResult(result, (value) => {
    const row = asRecord(value);
    if (!row || !str(row.id) || !ID_RE.test(String(row.id))) return null;
    const facts: [string, string][] = [];
    if (row.revision != null) facts.push(["Revision", String(row.revision)]);
    if (str(row.status)) facts.push(["Status", String(row.status)]);
    return facts;
  });
}

/** Kinds the card can preview without opening. */
export function previewable(kind: PlaygroundKind): boolean {
  return kind === "image" || kind === "html" || kind === "markdown" || kind === "text";
}

export function previewPath(id: string): string {
  return `/api/playground/${encodeURIComponent(id)}/preview`;
}

/** Metadata only; never marks it read. Null when unknown or unreachable. */
export async function fetchArtifactMeta(id: string, signal?: AbortSignal): Promise<PlaygroundArtifact | null> {
  const response = await fetch(`/api/playground/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (!response.ok) return null;
  return response.json();
}

/** Preview text (truncated server-side); null once deleted forever. */
export async function fetchPreviewText(id: string, signal?: AbortSignal): Promise<string | null> {
  const response = await fetch(previewPath(id), { signal, cache: "no-store" });
  if (response.ok) return response.text();
  // Gone or never previewable: settled. Anything else is transient; throw so it retries.
  if (response.status === 404 || response.status === 410 || response.status === 415) return null;
  throw new Error(`preview ${response.status}`);
}

/** The first few non-empty lines of a text or markdown preview. */
export function firstLines(text: string, count = 6): string {
  return text.split("\n").filter((line) => line.trim()).slice(0, count).join("\n");
}
