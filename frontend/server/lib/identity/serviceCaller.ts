/**
 * The service caller (TASK-1467 §7): a bot or cron job acting through
 * llm-bawt, as opposed to a person. Set once per request by serviceAuth and
 * read only through `serviceCaller`.
 *
 * With sign-in sessions on, a caller exists only when the request carried
 * the service token; the bot/cron attribution headers alone are ignored.
 * With sessions off, today's behavior is kept: the headers are believed
 * (`verified: false`).
 */

import type { Context } from "hono";

export type ServiceCaller =
  // actingUser: llm-bawt admitted this bot to an admin route for this user (TASK-3840).
  | { kind: "bot"; botId: string; verified: boolean; actingUser?: string }
  | { kind: "cron"; job: string; verified: boolean }
  | { kind: "service"; verified: true };

/** Distinctive so identitySeam.test.ts can find any raw use. */
export const SERVICE_CALLER_KEY = "bawthub.serviceCaller";

/** The one writer (middleware/serviceAuth.ts). */
export function setServiceCaller(c: Context, caller: ServiceCaller): void {
  c.set(SERVICE_CALLER_KEY, caller);
}

export function serviceCaller(c: Context): ServiceCaller | null {
  return (c.get(SERVICE_CALLER_KEY) as ServiceCaller | undefined) ?? null;
}

/** A caller that proved itself with the service token. */
export function verifiedServiceCaller(c: Context): ServiceCaller | null {
  const caller = serviceCaller(c);
  return caller?.verified ? caller : null;
}
