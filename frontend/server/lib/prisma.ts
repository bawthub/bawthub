/**
 * Prisma client singleton for the Hono API server.
 *
 * The only Prisma client (src/lib/prisma.ts re-exports it). Resolves
 * DATABASE_URL from env (with fallback repair), creates a PrismaClient with
 * adapter-pg, and caches it on globalThis to survive tsx watch restarts.
 */

// TASK-2842: CLI entry points (setup:reset, auth:owner) don't load server/index.ts.
import "../loadSecretFiles";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { nodePgConnectionString, resolveDatabaseUrl } from "../../src/lib/databaseUrl";

const globalForPrisma = globalThis as unknown as {
  __hono_prisma: PrismaClient | undefined;
  __hono_prisma_url: string | undefined;
};

const resolvedDbUrl = resolveDatabaseUrl();
if (resolvedDbUrl) process.env.DATABASE_URL = resolvedDbUrl;

const shouldCreateClient =
  !globalForPrisma.__hono_prisma ||
  globalForPrisma.__hono_prisma_url !== resolvedDbUrl;

if (shouldCreateClient) {
  const adapter = new PrismaPg({
    connectionString: nodePgConnectionString(resolvedDbUrl) || undefined,
    // Without these, a few stuck queries hold the whole pool and every request waits forever.
    // Work that needs longer raises its own limit with SET LOCAL statement_timeout.
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });
  globalForPrisma.__hono_prisma = new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
  globalForPrisma.__hono_prisma_url = resolvedDbUrl;
}

const prismaClient = globalForPrisma.__hono_prisma;
if (!prismaClient) {
  throw new Error("Prisma client was not initialized");
}

// Task rows are written only through the task write handler
// (taskWrites/handler.ts), which applies the status invariants itself;
// taskWriteGuard.test.ts holds every other module to reads.
export const prisma: PrismaClient = prismaClient;
