/**
 * auth:owner (TASK-2426): move an existing install to sign-in sessions with
 * no lock-out. Run from the server shell (inside the frontend container,
 * where DATABASE_URL and BAWTHUB_AUTH_* are set), with
 * BAWTHUB_AUTH_SESSIONS=enroll:
 *
 *   pnpm auth:owner adopt <entityId> [display name]   bind that profile as owner
 *   pnpm auth:owner links [count]                     one-use passkey enroll links
 *   pnpm auth:owner passkeys                          the owner's passkeys
 *   pnpm auth:owner remove-passkey <id>               remove one of them
 *   pnpm auth:owner revoke-links                      drop every unused link
 *
 * Then set BAWTHUB_AUTH_SESSIONS=on. See lib/auth/ownerEnroll.ts.
 *
 *   pnpm auth:owner password    set the owner's password, read as one line from stdin
 *
 * That one is for a locked-out owner; `bh reset-password` asks for it and runs it.
 */

import { prisma } from "../lib/prisma";
import { createProcessAuthRuntime } from "../lib/auth/runtime";
import { userDirectory } from "../lib/identity/userDirectory";
import {
  adoptOwner,
  ENROLL_LINK_TTL_S,
  EnrollError,
  issueEnrollLinks,
  ownerPasskeys,
  removeOwnerPasskey,
  revokeEnrollLinks,
  setOwnerPassword,
} from "../lib/auth/ownerEnroll";

const USAGE = "usage: auth:owner adopt <entityId> [name] | links [count] | passkeys | remove-passkey <id> | revoke-links | password";

/** One line from stdin: never an argument, which other processes could read. */
async function readLine(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n[\s\S]*$/, "");
}

async function main(args: string[]): Promise<number> {
  const runtime = createProcessAuthRuntime(prisma);
  const d = runtime.deployment;
  if (!d.sessions) {
    console.error("auth:owner needs BAWTHUB_AUTH_SESSIONS=enroll (or on) with BAWTHUB_AUTH_URL set");
    return 2;
  }
  const [command, ...rest] = args;
  switch (command) {
    case "adopt": {
      const [entityId, ...name] = rest;
      if (!entityId) break;
      const result = await adoptOwner(await runtime.getAuth(), prisma, {
        entityId,
        name: name.join(" "),
        profileExists: (id) => userDirectory.has(id),
      });
      console.log(`Owner is ${result.entityId} (${result.created ? "account created" : "account already existed"}); first-run setup is done.`);
      return 0;
    }
    case "links": {
      if (!d.enroll) {
        console.error("Enroll links work only with BAWTHUB_AUTH_SESSIONS=enroll");
        return 2;
      }
      const count = rest[0] ? Number(rest[0]) : 1;
      const { urls, expiresAt } = await issueEnrollLinks(prisma, d.baseURL, count);
      console.log(`${urls.length} one-use link(s), valid ${ENROLL_LINK_TTL_S / 60} min (until ${expiresAt.toISOString()}). Open one per device, then add a passkey:`);
      for (const url of urls) console.log(url);
      return 0;
    }
    case "passkeys": {
      const { entityId, passkeys } = await ownerPasskeys(prisma);
      console.log(`${passkeys.length} passkey(s) for owner ${entityId}:`);
      for (const p of passkeys) {
        console.log([p.id, p.name ?? "(unnamed)", p.deviceType, p.backedUp ? "synced" : "device-bound", p.aaguid ?? "-", p.createdAt?.toISOString() ?? "-"].join("\t"));
      }
      return 0;
    }
    case "remove-passkey": {
      if (!rest[0]) break;
      const removed = await removeOwnerPasskey(prisma, rest[0]);
      console.log(removed ? `Removed passkey ${rest[0]}.` : `No owner passkey ${rest[0]}.`);
      return removed ? 0 : 1;
    }
    case "revoke-links": {
      console.log(`Revoked ${await revokeEnrollLinks(prisma)} unused enroll link(s).`);
      return 0;
    }
    case "password": {
      const { email } = await setOwnerPassword(prisma, await readLine());
      console.log(`Password changed. Sign in at ${d.baseURL} with ${email} and the new password.`);
      console.log("Every browser and phone was signed out. Passkeys, chats and settings are unchanged.");
      return 0;
    }
  }
  console.error(USAGE);
  return 2;
}

// The server package is CommonJS, so no top-level await here.
void (async () => {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof EnrollError) {
      console.error(`auth:owner: ${err.message}`);
    } else {
      console.error(`auth:owner failed: ${(err as Error).message}`);
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
})();
