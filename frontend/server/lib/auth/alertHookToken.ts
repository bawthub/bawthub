/**
 * The Grafana alert hook's own bearer (TASK-2066): a narrow secret that can
 * only write alert bell entries, so Grafana never holds the service token.
 * File path from BAWTHUB_ALERT_HOOK_TOKEN_FILE, else `alert-hook-token`
 * beside the service token file. Re-read per call, like the service token.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { bearerToken, readServiceToken } from "./serviceToken";

/** The configured hook token, or null when unset or unusable (hook disabled). */
export function alertHookToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const serviceFile = env.BAWTHUB_SERVICE_TOKEN_FILE?.trim();
  const file = env.BAWTHUB_ALERT_HOOK_TOKEN_FILE?.trim()
    || (serviceFile ? path.join(path.dirname(serviceFile), "alert-hook-token") : "");
  if (!file) return null;
  try {
    return readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file });
  } catch {
    return null;
  }
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function alertTokenMatches(presented: string | null, expected: string | null): boolean {
  return !!presented && !!expected && timingSafeEqual(digest(presented), digest(expected));
}

/** "unconfigured" (503), "denied" (401) or "ok" for an Authorization header. */
export function alertHookAuth(header: string | undefined, env: NodeJS.ProcessEnv = process.env): "ok" | "denied" | "unconfigured" {
  const expected = alertHookToken(env);
  if (!expected) return "unconfigured";
  return alertTokenMatches(bearerToken(header), expected) ? "ok" : "denied";
}
