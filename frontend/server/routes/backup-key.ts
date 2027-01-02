/**
 * The recovery file that opens encrypted backups (TASK-5096).
 *
 * GET  /api/backup-key                       → {available, canDownload, reason, confirmedAt, required}
 * POST /api/backup-key/download              → the file, and a one-use id in X-Backup-Key-Download
 * POST /api/backup-key/confirm {downloadId}  → {confirmedAt}
 *
 * Only an admin who signed in with their own password or passkey gets the file:
 * no bot, service, access token, link sign-in or identity proxy (routeRules.ts).
 * With sign-in off nobody can prove who they are, so it comes from the terminal.
 *
 * createBackupKeySetupGuard holds back an install's first bot until the file is
 * confirmed saved, so Setup can't be finished without it.
 */

import { randomBytes } from "node:crypto";
import { Hono, type Context, type Next } from "hono";
import type { AppEnv } from "../lib/env";
import { BackupKeyUnavailable, backupKeyClient, type BackupKeyClient } from "../lib/auth/backupKey";
import { backendPath, llmTarget } from "../lib/auth/routeRules";
import { guardedUser } from "../lib/identity/requestUser";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";
import { mayUse } from "../middleware/routeGuard";
import { readNightlyBackup } from "../lib/systemHealth/backup";

const PATH = "/api/backup-key";
const DOWNLOAD_ID_TTL_MS = 15 * 60_000;
const MAX_DOWNLOAD_IDS = 100;
const CREATES_FIRST_BOT: ReadonlySet<string> = new Set(["/v1/setup/first-bot", "/v1/setup/bot-presets"]);

const TERMINAL = "Run “bh backup key FILE” on the computer BawtHub runs on.";
const SIGN_IN_OFF = `Sign-in is off, so BawtHub can’t tell who is asking. ${TERMINAL}`;
const OWN_SIGN_IN = "Sign in with your password or passkey to download this.";
const UNAVAILABLE = "BawtHub can’t read its backup keys. Check that its data folder is there and can be written to.";
const NOT_YET = "This version of BawtHub’s backend doesn’t have a recovery file yet. Finish updating first.";

interface Options {
  /** Whether BawtHub's own sign-in is on. */
  signIn: boolean;
  client?: BackupKeyClient;
  now?: () => number;
  installation?: () => string | undefined;
}

/** One printable line for the file, whatever the setting holds. */
function installationName(raw: string | undefined): string {
  return (raw ?? "").replace(/[^ -~]/g, "").trim().slice(0, 100).trim() || "bawthub";
}

/** Runs `work`; answers 503 when llm-bawt can't. The codes and messages never hold a key. */
async function answer(c: Context<AppEnv>, work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof BackupKeyUnavailable)) throw err;
    console.error(`[backup-key] ${c.req.method}: ${err.code}`);
    const sentence = err.code === "backup_key_unavailable" ? UNAVAILABLE : "Couldn’t reach BawtHub’s backend. Try again in a moment.";
    return refuse(c, 503, err.code, sentence, { detail: sentence });
  }
}

export function createBackupKeyRoutes(options: Options) {
  const { signIn, client = backupKeyClient, now = Date.now, installation = () => process.env.TENANT_NAME } = options;
  /** Files handed out and not yet confirmed. A restart forgets them: they download it again. */
  const handedOut = new Map<string, { user: string; digest: string; expiresAt: number }>();
  const routes = new Hono<AppEnv>();

  routes.get(`${PATH}/nightly`, async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ report: await readNightlyBackup() });
  });

  routes.get(PATH, (c) => answer(c, async () => {
    const status = await client.status();
    const allowed = signIn && mayUse(c, "POST", `${PATH}/download`);
    const reason = !status ? NOT_YET : !status.available ? UNAVAILABLE : !signIn ? SIGN_IN_OFF : allowed ? null : OWN_SIGN_IN;
    noStore(c);
    return c.json({
      available: !!status?.available,
      canDownload: reason === null,
      reason,
      confirmedAt: status?.confirmedAt ?? null,
      required: signIn && !!status?.required,
    });
  }));

  routes.post(`${PATH}/download`, (c) => answer(c, async () => {
    if (!signIn) return refuse(c, 403, "sign_in_required", SIGN_IN_OFF, { detail: SIGN_IN_OFF });
    const { file, digest } = await client.file(installationName(installation()));
    const at = now();
    for (const [id, entry] of handedOut) if (entry.expiresAt <= at) handedOut.delete(id);
    if (handedOut.size >= MAX_DOWNLOAD_IDS) handedOut.delete(handedOut.keys().next().value!);
    const id = randomBytes(24).toString("base64url");
    handedOut.set(id, { user: guardedUser(c), digest, expiresAt: at + DOWNLOAD_ID_TTL_MS });
    return new Response(file, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="bawthub-recovery.txt"',
        "X-Content-Type-Options": "nosniff",
        "X-Backup-Key-Download": id,
      },
    });
  }));

  routes.post(`${PATH}/confirm`, (c) => answer(c, async () => {
    const body = await readJsonBody(c);
    const id = isRecord(body) && Object.keys(body).length === 1 && typeof body.downloadId === "string" ? body.downloadId : "";
    if (!id) return refuse(c, 400, "invalid_request", "Send {downloadId}");
    const entry = handedOut.get(id);
    if (!entry || entry.user !== guardedUser(c) || entry.expiresAt <= now()) {
      const sentence = "That download is too old to confirm. Download the file again.";
      return refuse(c, 409, "download_expired", sentence, { detail: sentence });
    }
    // Kept if llm-bawt can't be reached, so they can try again with the same file.
    const confirmedAt = await client.confirm(entry.digest);
    handedOut.delete(id);
    if (!confirmedAt) {
      const sentence = "The keys changed since that file was made. Download it again.";
      return refuse(c, 409, "backup_key_changed", sentence, { detail: sentence });
    }
    noStore(c);
    return c.json({ confirmedAt });
  }));
  return routes;
}

/** Refuses to create an install's first bot, before anything is written, until the file is confirmed saved. */
export function createBackupKeySetupGuard({ signIn, client = backupKeyClient }: Pick<Options, "signIn" | "client">) {
  return async function backupKeySetupGuard(c: Context<AppEnv>, next: Next) {
    if (!signIn || c.req.method !== "POST") return next();
    const target = llmTarget(c.req.path);
    const path = target && backendPath(target);
    if (!path || !CREATES_FIRST_BOT.has(path)) return next();
    let held = false;
    const failed = await answer(c, async () => {
      held = !!(await client.status())?.required;
      return new Response(null);
    });
    if (failed.status === 503) return failed;
    if (!held) return next();
    const sentence = "Download your recovery file and confirm you saved it before adding a bot.";
    return refuse(c, 409, "backup_key_not_saved", sentence, { detail: sentence });
  };
}
