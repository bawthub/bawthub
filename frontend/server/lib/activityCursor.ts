/**
 * TASK-1534: opaque keyset cursor for activity reads, ordered newest first by
 * (createdAt, id). Stable while new events are appended between pages.
 */

export interface ActivityCursor {
  createdAt: Date;
  id: string;
}

export function encodeActivityCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id])).toString("base64url");
}

export function decodeActivityCursor(raw: string): ActivityCursor | null {
  if (raw.length > 256) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [iso, id] = parsed;
    if (typeof iso !== "string" || typeof id !== "string" || !id || id.length > 64) return null;
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}
