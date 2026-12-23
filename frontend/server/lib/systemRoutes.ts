/**
 * Shared pieces of the `/api/system/*` operator routes: the freeze
 * (routes/system-freeze.ts, TASK-1233) and the grant tags
 * (routes/bot-grants.ts, TASK-1609). Both answer no-store JSON refusals and
 * act only for a verified person.
 */

import type { Context } from "hono";
import type { AppEnv } from "./env";
import { verifiedUser } from "./identity/requestUser";
import { serviceCaller } from "./identity/serviceCaller";

export type RefusalStatus = 400 | 403 | 404 | 409 | 422 | 503;

export function noStore(c: Context<AppEnv>) {
  c.header("Cache-Control", "no-store");
}

/** A no-store `{error, code, ...extra}` answer. */
export function refuse(c: Context<AppEnv>, status: RefusalStatus, code: string, error: string, extra?: object) {
  noStore(c);
  return c.json({ error, code, ...extra }, status);
}

/** The verified person acting, or null: never a picked user or cron job, and a bot only on a route llm-bawt opened to it. */
export function verifiedPerson(c: Context<AppEnv>): string | null {
  const user = verifiedUser(c);
  if (serviceCaller(c) && user?.via !== "bot") return null;
  return user?.id ?? null;
}

/** The parsed JSON body, or undefined when there is none or it isn't JSON. */
export async function readJsonBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
