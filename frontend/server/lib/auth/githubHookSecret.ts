/**
 * The GitHub webhook's own signing secret (TASK-2927): a narrow credential
 * that only authenticates GitHub's workflow-job events. File path from
 * BAWTHUB_GITHUB_HOOK_SECRET_FILE, else `github-hook-secret` beside the
 * service token file. Re-read per call, like the service token.
 */
import path from "node:path";
import { readServiceToken } from "./serviceToken";

/** The configured secret, or null when unset or unusable (hook disabled). */
export function githubHookSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const serviceFile = env.BAWTHUB_SERVICE_TOKEN_FILE?.trim();
  const file = env.BAWTHUB_GITHUB_HOOK_SECRET_FILE?.trim()
    || (serviceFile ? path.join(path.dirname(serviceFile), "github-hook-secret") : "");
  if (!file) return null;
  try {
    return readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file });
  } catch {
    return null;
  }
}
