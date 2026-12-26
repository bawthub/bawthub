/**
 * The one list of what this install has. The menus and search get a catalog
 * filtered by it (navigation/store.ts); the pages read it from
 * GET /api/system/capabilities. It says what is installed, not what is
 * healthy: a service that is restarting still counts.
 */
import type { InstallCapabilities } from "@/lib/installCapabilities";
import { nameService } from "./nameService";

/** Tenant-only upstream; no ambient fallback to a LAN or production host. */
export const VOICE_BACKEND_URL = process.env.BAWTHUB_VOICE_BACKEND_URL;

const NAME_SERVICE_WAIT_MS = 1_000;

/**
 * Whether a name service connection is saved. It is read from llm-bawt, so a
 * slow or failed read answers with the last known value, and before there is
 * one, true: an outage must not make someone's page disappear.
 */
export function createNameServiceCheck(
  connection: () => Promise<unknown> = () => nameService.connection(), waitMs = NAME_SERVICE_WAIT_MS,
): () => Promise<boolean> {
  let last = true;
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

const nameServiceConnected = createNameServiceCheck();

export async function installCapabilities(): Promise<InstallCapabilities> {
  return {
    voice: Boolean(VOICE_BACKEND_URL),
    // The installer sets this to 0 with TENANT_OPS=0; anything else has the runner.
    ops: process.env.BAWTHUB_OPS !== "0",
    nameService: await nameServiceConnected(),
  };
}
