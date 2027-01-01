/**
 * llm-bawt's recovery file for encrypted backups (TASK-5096), called with the
 * service token:
 *
 *   GET  /v1/internal/backup-key                         → {available, confirmed_at, required}
 *   POST /v1/internal/backup-key/file {installation}     → {file, digest}
 *   POST /v1/internal/backup-key/confirm {digest}        → {confirmed_at} | 409 backup_key_changed
 *
 * `file` holds the keys that open every backup: never log it or an error that
 * quotes it. BawtHub decides who may have it (routes/backup-key.ts), and the
 * generic proxy refuses these paths (middleware/proxy.ts).
 */

import { isRecord } from "../systemRoutes";
import { createLlmServiceCall, defaultLlmServiceDeps, type LlmServiceDeps, type LlmServiceReply, type ServiceTokenFailure } from "./llmServiceClient";

export type BackupKeyCode = ServiceTokenFailure | "backup_key_unreachable" | "backup_key_unavailable" | "backup_key_bad_response";

export class BackupKeyUnavailable extends Error {
  constructor(readonly code: BackupKeyCode, message: string = code) {
    super(message);
    this.name = "BackupKeyUnavailable";
  }
}

export interface BackupKeyStatus {
  available: boolean;
  confirmedAt: string | null;
  /** The install has no bot yet and nobody has confirmed saving the file. */
  required: boolean;
}

export interface RecoveryFile { file: string; digest: string }

const CODES = {
  unreachable: "backup_key_unreachable",
  badResponse: "backup_key_bad_response",
  upstream503: new Set<BackupKeyCode>(["service_token_unconfigured", "backup_key_unavailable"]),
} as const;

/** The body of a 200; anything else is no usable answer. */
function answered(reply: LlmServiceReply): Record<string, unknown> {
  if (reply.status !== 200 || !isRecord(reply.body)) throw new BackupKeyUnavailable("backup_key_bad_response", `HTTP ${reply.status}`);
  return reply.body;
}

export function createBackupKeyClient(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<BackupKeyCode>(
    deps, "/internal/backup-key", CODES, (code, message) => new BackupKeyUnavailable(code, message));
  return {
    /** Null from an llm-bawt that has no recovery file yet. */
    async status(): Promise<BackupKeyStatus | null> {
      const reply = await call("GET", "");
      if (reply.status === 404) return null;
      const { available, confirmed_at: confirmedAt, required } = answered(reply);
      if (typeof available !== "boolean" || typeof required !== "boolean" || !(confirmedAt === null || typeof confirmedAt === "string")) {
        throw new BackupKeyUnavailable("backup_key_bad_response");
      }
      return { available, confirmedAt, required };
    },
    async file(installation: string): Promise<RecoveryFile> {
      const { file, digest } = answered(await call("POST", "/file", { installation }));
      if (typeof file !== "string" || !file || typeof digest !== "string" || !digest) throw new BackupKeyUnavailable("backup_key_bad_response");
      return { file, digest };
    },
    /** When it was confirmed; null when a key changed since that file was made. */
    async confirm(digest: string): Promise<string | null> {
      const reply = await call("POST", "/confirm", { digest });
      if (reply.status === 409) return null;
      const { confirmed_at: confirmedAt } = answered(reply);
      if (typeof confirmedAt !== "string") throw new BackupKeyUnavailable("backup_key_bad_response");
      return confirmedAt;
    },
  };
}

export type BackupKeyClient = ReturnType<typeof createBackupKeyClient>;

export const backupKeyClient = createBackupKeyClient();
