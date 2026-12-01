/**
 * Validation for Playground arrival bell entries (TASK-2190). Pure; no database.
 *
 * llm-bawt posts one entry when a bot sends an artifact. The entry carries the
 * title only (never content) and always links to the Playground page.
 */
import { PLAYGROUND_PATH } from "@/lib/playgroundPath";

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

export type PlaygroundNotification = {
  entityId: string;
  botId: string;
  turnId: string;
  title: string;
  body: string;
  kind: "other";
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
  // The page is fixed: any `link` the caller sends is ignored, so a sender
  // can't point the bell anywhere else.
  return {
    entityId: userId, botId, turnId: `playground-${artifactId}`, title, body: message, kind: "other",
    metadata: { type: "playground", artifactId, link: PLAYGROUND_PATH },
  };
}
