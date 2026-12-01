/**
 * The browser-check account holds sessions only (TASK-1485).
 *
 * browserCheck.ts mints a capped, short session for the reserved
 * "browser-check" account. That session is a normal Better Auth session, so
 * without this guard it could add a passkey, link an OAuth/OIDC or password
 * account, or approve an MCP client (consent, access and refresh tokens). Any
 * of those would outlive the session cap and let the account sign in again.
 *
 * The guard sits at the database adapter, below every Better Auth endpoint
 * and plugin: a write that attaches a row to the reserved account is refused
 * unless it is a session. Writes for every other user are untouched.
 */
import { APIError } from "better-auth/api";
import type { DBAdapter, DBTransactionAdapter } from "better-auth/adapters";
import { BROWSER_CHECK_ENTITY_ID } from "./browserCheck";

/** The only Better Auth rows the reserved account may own. */
const ALLOWED_MODELS = new Set(["session"]);

function userIdOf(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const value = (data as Record<string, unknown>).userId;
  return typeof value === "string" && value ? value : null;
}

async function isBrowserCheckUser(adapter: DBTransactionAdapter, userId: string): Promise<boolean> {
  const user = await adapter.findOne<{ entityId?: unknown }>({
    model: "user",
    where: [{ field: "id", value: userId }],
  });
  return user?.entityId === BROWSER_CHECK_ENTITY_ID;
}

async function guard(adapter: DBTransactionAdapter, model: string, data: unknown): Promise<void> {
  if (ALLOWED_MODELS.has(model)) return;
  const userId = userIdOf(data);
  if (userId && await isBrowserCheckUser(adapter, userId)) {
    throw new APIError("FORBIDDEN", {
      code: "BROWSER_CHECK_SESSION_ONLY",
      message: "The browser-check account cannot hold credentials",
    });
  }
}

const wrapped = new WeakSet<DBTransactionAdapter>();
function wrapWrites(adapter: DBTransactionAdapter): DBTransactionAdapter {
  if (wrapped.has(adapter)) return adapter;
  const create = adapter.create.bind(adapter);
  const update = adapter.update.bind(adapter);
  const updateMany = adapter.updateMany.bind(adapter);
  const methods: Pick<DBTransactionAdapter, "create" | "update" | "updateMany"> = {
    create: async (args) => { await guard(adapter, args.model, args.data); return create(args); },
    update: async (args) => { await guard(adapter, args.model, args.update); return update(args); },
    updateMany: async (args) => { await guard(adapter, args.model, args.update); return updateMany(args); },
  };
  wrapped.add(adapter);
  // Preserve adapter identity: Better Auth registers schema checks in a WeakMap.
  return Object.assign(adapter, methods);
}

/** Refuse credential rows for the browser-check account, including inside transactions. */
export function withBrowserCheckCredentialRefusal(adapter: DBAdapter): DBAdapter {
  wrapWrites(adapter);
  const transaction = adapter.transaction.bind(adapter);
  adapter.transaction = (callback) => transaction((tx) => callback(wrapWrites(tx)));
  return adapter;
}
