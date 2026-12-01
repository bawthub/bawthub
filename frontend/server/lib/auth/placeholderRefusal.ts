import { Prisma } from "@prisma/client";
import { APIError } from "better-auth/api";
import type { DBAdapter, DBTransactionAdapter } from "better-auth/adapters";

const CHECK_MESSAGE = 'new row for relation "AuthUser" violates check constraint "AuthUser_placeholder_unverified"';

/** Prisma 7 + adapter-pg preserves SQLSTATE but drops PG's constraint field. */
export function isPlaceholderVerificationError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)
    || error.code !== "P2039" || error.meta?.modelName !== "AuthUser") return false;
  const driver = error.meta.driverAdapterError;
  if (!driver || typeof driver !== "object" || !("cause" in driver)) return false;
  const cause = driver.cause;
  return !!cause && typeof cause === "object"
    && "kind" in cause && cause.kind === "postgres"
    && "code" in cause && cause.code === "23514"
    && "originalMessage" in cause && cause.originalMessage === CHECK_MESSAGE;
}

async function write<T>(model: string, run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (model === "user" && isPlaceholderVerificationError(error)) {
      throw new APIError("BAD_REQUEST", {
        code: "PLACEHOLDER_EMAIL_UNVERIFIED",
        message: "Placeholder email cannot be verified",
      });
    }
    throw error;
  }
}

const wrappedWrites = new WeakSet<DBTransactionAdapter>();
function wrapWrites(adapter: DBTransactionAdapter): DBTransactionAdapter {
  if (wrappedWrites.has(adapter)) return adapter;
  const create = adapter.create.bind(adapter);
  const update = adapter.update.bind(adapter);
  const updateMany = adapter.updateMany.bind(adapter);
  const methods: Pick<DBTransactionAdapter, "create" | "update" | "updateMany"> = {
    create: (args) => write(args.model, () => create(args)),
    update: (args) => write(args.model, () => update(args)),
    updateMany: (args) => write(args.model, () => updateMany(args)),
  };
  wrappedWrites.add(adapter);
  // Preserve adapter identity: Better Auth registers schema checks in a WeakMap.
  return Object.assign(adapter, methods);
}

/** Keep DB checks atomic, including writes through transaction-local adapters. */
export function withPlaceholderRefusal(adapter: DBAdapter): DBAdapter {
  wrapWrites(adapter);
  const transaction = adapter.transaction.bind(adapter);
  adapter.transaction = (callback) => transaction((tx) => callback(wrapWrites(tx)));
  return adapter;
}
