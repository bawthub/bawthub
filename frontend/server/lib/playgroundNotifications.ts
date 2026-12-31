/**
 * Validation for Playground arrival bell entries (TASK-2190). Pure; no database.
 *
 * llm-bawt posts one entry when a bot sends an artifact. The entry carries the
 * title only (never content) and always links to the Playground page. A new
 * version posts the same body with its `revision`, and adds no entry.
 */
import { PLAYGROUND_PATH } from "@/lib/playgroundPath";

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

const turnIdOf = (artifactId: string) => `playground-${artifactId}`;

/** llm-bawt's cap per call (playground/bell.py REMOVE_BATCH). */
const MAX_REMOVED = 500;

export type PlaygroundNotification = {
  entityId: string;
  botId: string;
  turnId: string;
  title: string;
  body: string;
  kind: "other";
  /** 1 for a first send, higher for a new version of an item already sent. */
  revision: number;
  metadata: { type: "playground"; artifactId: string; link: string };
};

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && [...trimmed].length <= max ? trimmed : null;
}

export function parsePlaygroundNotification(raw: unknown): PlaygroundNotification | { error: string } {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const artifactId = text(body.artifactId, 64);
  const botId = text(body.botId, 64);
  const userId = text(body.userId, 128);
  if (!artifactId || !ID.test(artifactId) || !botId || !ID.test(botId) || !userId) {
    return { error: "artifactId, botId and userId are required identifiers" };
  }
  const title = text(body.title, 200);
  const message = text(body.message, 1000);
  if (!title || !message) return { error: "title and message are required" };
  const revision = body.revision ?? 1;
  if (!Number.isInteger(revision) || (revision as number) < 1) return { error: "revision must be a positive integer" };
  // The page is fixed: any `link` the caller sends is ignored, so a sender
  // can't point the bell anywhere else.
  return {
    entityId: userId, botId, turnId: turnIdOf(artifactId), title, body: message, kind: "other",
    revision: revision as number,
    metadata: { type: "playground", artifactId, link: PLAYGROUND_PATH },
  };
}

/** Whose entries to remove, for items that are in Trash or deleted (TASK-4997). */
export function parsePlaygroundRemoval(raw: unknown): { entityId: string; turnIds: string[] } | { error: string } {
  const { userId, artifactIds } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const entityId = text(userId, 128);
  if (!entityId || !Array.isArray(artifactIds) || !artifactIds.length || artifactIds.length > MAX_REMOVED
    || !artifactIds.every((id) => typeof id === "string" && ID.test(id))) {
    return { error: `userId and 1-${MAX_REMOVED} artifactIds are required` };
  }
  return { entityId, turnIds: artifactIds.map(turnIdOf) };
}
