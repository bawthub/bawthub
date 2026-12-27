/**
 * The service token (TASK-1467 §7): the one shared secret that proves a
 * request comes from llm-bawt (bots, cron, the task/association clients)
 * rather than a browser. The same token authorizes BawtHub's calls to
 * llm-bawt's named-secret API (§10).
 *
 *   BAWTHUB_SERVICE_TOKEN_FILE  path to a file holding the token (wins)
 *   BAWTHUB_SERVICE_TOKEN       the token itself
 *
 * The value is trimmed and re-read on every call, so rotating the file needs
 * no restart. Only the auth layer reads it (identitySeam.test.ts). The llm-bawt
 * proxy sends it only on routes whose rule asks for it (`bearer`), after
 * checking that the person may use them.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

/** Shorter tokens are refused: the token is a generated secret, not a password. */
export const MIN_SERVICE_TOKEN_LENGTH = 32;

export class ServiceTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceTokenError";
  }
}

/**
 * The configured token, or null when none is set. Throws ServiceTokenError
 * when one is set but unusable (unreadable file, too short), so a broken
 * config is never mistaken for "no token".
 */
export function readServiceToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = env.BAWTHUB_SERVICE_TOKEN_FILE?.trim();
  let raw: string | undefined;
  if (file) {
    try {
      raw = readFileSync(file, "utf8");
    } catch (err) {
      throw new ServiceTokenError(`BAWTHUB_SERVICE_TOKEN_FILE is not readable: ${(err as Error).message}`);
    }
  } else {
    raw = env.BAWTHUB_SERVICE_TOKEN;
  }
  const token = raw?.trim();
  if (!token) {
    if (file) throw new ServiceTokenError("BAWTHUB_SERVICE_TOKEN_FILE is empty");
    return null;
  }
  if (token.length < MIN_SERVICE_TOKEN_LENGTH) {
    throw new ServiceTokenError(`the service token must be at least ${MIN_SERVICE_TOKEN_LENGTH} characters`);
  }
  return token;
}

/** Whether a token is set, usable or not. */
export function serviceTokenConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BAWTHUB_SERVICE_TOKEN_FILE?.trim() || env.BAWTHUB_SERVICE_TOKEN?.trim());
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/** Constant-time equality over fixed-length digests. */
export function secretsEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** The token presented in an `Authorization: Bearer …` header, or null. */
export function bearerToken(header: string | undefined | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? "");
  return match ? match[1] : null;
}

/**
 * True only when `presented` equals the configured token; false when no usable
 * token is configured.
 */
export function serviceTokenMatches(presented: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!presented) return false;
  let expected: string | null;
  try {
    expected = readServiceToken(env);
  } catch (err) {
    console.error(`[auth] service token unavailable: ${(err as Error).message}`);
    return false;
  }
  if (!expected) return false;
  return secretsEqual(presented, expected);
}
