/**
 * Baked release identity (TASK-997).
 *
 * `frontend/Dockerfile.vite` writes `/app/release.json` from build args.
 * Actions releases include workflow identity; local releases include version
 * and source SHA with empty workflow fields. Dev/HMR reports null. No secrets.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export type ReleaseInfo = {
  schema: number;
  version: string;
  sourceSha: string;
  workflowRunId: string;
  workflowRunAttempt: string;
  workflowRunUrl: string;
};

const FIELDS = ["version", "sourceSha", "workflowRunId", "workflowRunAttempt", "workflowRunUrl"] as const;

export function parseReleaseInfo(raw: string): ReleaseInfo | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value.schema !== 1) return null;
    for (const key of FIELDS) if (typeof value[key] !== "string") return null;
    return value as unknown as ReleaseInfo;
  } catch {
    return null;
  }
}

let cached: ReleaseInfo | null | undefined;

/** Read once per process: the baked file is immutable for the image's life. */
export function releaseInfo(file = path.resolve(process.cwd(), "release.json")): ReleaseInfo | null {
  if (cached !== undefined) return cached;
  try {
    cached = parseReleaseInfo(readFileSync(file, "utf8"));
  } catch {
    cached = null;
  }
  return cached;
}
