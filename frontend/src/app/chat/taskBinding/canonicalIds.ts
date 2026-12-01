/**
 * Client-side mirror of server's `isCanonicalUuid` — kept separate so the
 * chat bundle does not depend on server-only modules. The regex must match
 * `server/lib/taskConversationValidation.ts` exactly.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isCanonicalUuid(value: string): boolean {
  return value.length === 36 && UUID_RE.test(value);
}
