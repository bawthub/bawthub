/**
 * The one list of what this install has. The menus and search get a catalog
 * filtered by it (navigation/store.ts); the pages read it from
 * GET /api/system/capabilities. It says what is installed, not what is
 * healthy: a service that is restarting still counts.
 */
import type { InstallCapabilities } from "@/lib/installCapabilities";
import { secretStore } from "./auth/secrets";
import { nameService } from "./nameService";

/** Tenant-only upstream; no ambient fallback to a LAN or production host. */
export const VOICE_BACKEND_URL = process.env.BAWTHUB_VOICE_BACKEND_URL;

/** Saved by llm-bawt (bug_reports/service.py), so no install but the one collecting reports has it. */
const BUG_REPORTS_SECRET = "bug-reports";

const CONNECTION_WAIT_MS = 1_000;

/**
 * Whether a connection to a service is saved. It is read from llm-bawt, so a
 * slow or failed read answers with the last known value, and before there is
 * one, `unread`: true keeps an outage from making someone's page disappear.
 */
export function createConnectionCheck(
  connection: () => Promise<unknown>, unread: boolean, waitMs = CONNECTION_WAIT_MS,
): () => Promise<boolean> {
  let last = unread;
  let started = 0;
  let lastFrom = 0;
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const mine = ++started;
    const read = connection().then((found) => {
      // A read that outlived its wait must not undo the answer of a newer one.
      if (mine < lastFrom) return;
      lastFrom = mine;
      last = Boolean(found);
    }, () => undefined);
    await Promise.race([read, new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
    return last;
  };
}

const nameServiceConnected = createConnectionCheck(() => nameService.connection(), true);
/** False until read: almost nobody has it, and a page for them would be a puzzle. */
const bugReportsConnected = createConnectionCheck(() => secretStore.readService(BUG_REPORTS_SECRET), false);

export async function installCapabilities(): Promise<InstallCapabilities> {
  const [nameServiceSaved, bugReportsSaved] = await Promise.all([nameServiceConnected(), bugReportsConnected()]);
  return {
    voice: Boolean(VOICE_BACKEND_URL),
    // The installer sets this to 0 with TENANT_OPS=0; anything else has the runner.
    ops: process.env.BAWTHUB_OPS !== "0",
    nameService: nameServiceSaved,
    bugReports: bugReportsSaved,
  };
}
