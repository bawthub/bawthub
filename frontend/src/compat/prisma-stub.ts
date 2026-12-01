/**
 * Client-side stub for @/lib/prisma.
 *
 * Server-only modules (notificationCenter, uploads-server, etc.) import
 * prisma, which pulls in @prisma/adapter-pg + pg — Node.js modules that
 * crash in the browser. This stub prevents that by resolving the import
 * to a no-op. Any code path that actually calls prisma in the browser
 * will throw, which is correct — those paths should never execute client-side.
 */

export const prisma = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === "then") return undefined; // not thenable
      throw new Error(
        `prisma.${String(prop)} called in client code — this is a server-only module`,
      );
    },
  },
) as never;
