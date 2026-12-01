// Shared DATABASE_URL resolution for src/lib/prisma.ts and server/lib/prisma.ts.
// Pure (takes env) so it can be tested without constructing a PrismaClient.

function encodePassword(value: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(value));
  } catch {
    return encodeURIComponent(value);
  }
}

export { nodePgConnectionString } from "./nodePgUrl.mjs";

export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const current = env.DATABASE_URL?.trim();
  if (current) {
    try {
      new URL(current);
      return current;
    } catch {
      // Fall through and attempt to repair.
    }
  }

  if (current) {
    // Typical failure: an unencoded reserved char (e.g. '/') in the password.
    const match = current.match(
      /^postgres(?:ql)?:\/\/([^:]+):([^@]+)@([^/?]+)(?:\/([^?]*))?(\?.*)?$/i,
    );
    if (match) {
      const user = match[1];
      const password = encodePassword(match[2]);
      const host = match[3];
      const dbName = match[4] || env.POSTGRES_DB || "postgres";
      const query = match[5] || "?schema=public";
      const repaired = `postgresql://${user}:${password}@${host}/${dbName}${query}`;
      try {
        new URL(repaired);
        return repaired;
      } catch {
        // Continue to POSTGRES_* fallback.
      }
    }
  }

  const user = env.POSTGRES_USER;
  const password = env.POSTGRES_PASSWORD;
  if (!user || !password) return "";
  const host = env.POSTGRES_HOST || "127.0.0.1";
  const dbName = env.POSTGRES_DB || "postgres";
  return `postgresql://${user}:${encodePassword(password)}@${host}:5432/${dbName}?schema=public`;
}
