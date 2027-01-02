/**
 * Delete a person everywhere (TASK-4766), once routes/account-deletion.ts has
 * confirmed it is them.
 *
 * In one transaction, one person at a time:
 *   1. disconnect the install's mail, calendar and Google accounts, when
 *      nobody is left who could
 *   2. remove their rows here, have llm-bawt erase its half, remove what
 *      arrived meanwhile, then settle who owns the install
 *
 * Their sign-in is removed by the same commit that ends the work, so a
 * deletion that stops halfway leaves them signed in to run it again; every
 * step is safe to repeat.
 */

import type { Prisma, PrismaClient } from "@prisma/client";
import { removeDeletedPersonRows } from "../deletedPersonRows";
import { sweepAssetIds } from "../mediaReferences";
import { OWNER_ROW, reopenOwnerSetup, type BootstrapDeps } from "./bootstrap";
import { BROWSER_CHECK_ENTITY_ID } from "./browserCheck";
import { ErasureFailed, PERSONAL_CONNECTIONS, type PersonErasureClient } from "./personErasure";

const SWEEP_BUDGET_MS = 60_000;
const TRANSACTION_MS = 240_000;
/** Tries at the last commit, once llm-bawt has already erased its half. */
const FINISH_ATTEMPTS = 3;

export class DeletionFailed extends Error {
  constructor(
    /** Something was deleted, or may have been. */
    readonly partial: boolean,
    readonly code: string,
    /** What to tell the person instead of the usual text. */
    readonly reason?: string,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "DeletionFailed";
  }
}

export interface DeletionDeps {
  db: Pick<PrismaClient, "$transaction">;
  erasure: PersonErasureClient;
  setup: Pick<BootstrapDeps, "newCode" | "now" | "log" | "presetCode">;
  /** Owner setup is how the next owner signs in here; without sign-in its code isn't announced. */
  signIn: boolean;
}

export interface Deleted {
  /** Nobody is left to run the install, so its connections went too. */
  last: boolean;
  /** No admin is left: owner setup is open again. */
  reopened: boolean;
  /** Who owns the install now, when it was them and another admin stays. */
  newOwner: string | null;
}

/** Other accounts that can run this install. */
export const otherAdmins = (entityId: string) => ({
  role: "admin",
  entityId: { notIn: [entityId, BROWSER_CHECK_ENTITY_ID] },
  OR: [{ banned: null }, { banned: false }],
}) satisfies Prisma.AuthUserWhereInput;

export async function deletePerson(
  deps: DeletionDeps,
  entityId: string,
  /** Whether nobody would be left to run the install, asked once anyone else's deletion is over. */
  isLast: (tx: Prisma.TransactionClient) => Promise<boolean>,
): Promise<Deleted> {
  let began = false;
  try {
    let erased = false;
    let last = false;
    const remove = () => deps.db.$transaction(async (tx) => {
      // Two last admins deleting at once would each count the other as staying.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account-deletion'))`;
      if (!last && await isLast(tx)) {
        last = true;
        for (const integration of PERSONAL_CONNECTIONS) {
          if (await deps.erasure.disconnect(integration)) began = true;
        }
      }
      await removeDeletedPersonRows(tx, entityId);
      if (!erased) {
        // With their own rows gone, whatever still shows a file is someone's card.
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${SWEEP_BUDGET_MS}`);
        const { ids } = await sweepAssetIds(tx, Date.now() + SWEEP_BUDGET_MS);
        await deps.erasure.erase(entityId, ids);
        erased = began = true;
        await removeDeletedPersonRows(tx, entityId);
      }
      return { last, ...await settleOwner(tx, deps.setup, entityId) };
    }, { timeout: TRANSACTION_MS, maxWait: 10_000 });

    for (let attempt = 1; ; attempt++) {
      try {
        const { tell, ...done } = await remove();
        if (deps.signIn) tell();
        return done;
      } catch (err) {
        if (!erased || attempt === FINISH_ATTEMPTS) throw err;
        console.error(`[account-deletion] finishing failed, trying again: ${(err as Error).name}`);
      }
    }
  } catch (err) {
    const upstream = err instanceof ErasureFailed ? err : null;
    throw new DeletionFailed(began || Boolean(upstream?.began), upstream?.code ?? "database_failed", upstream?.reason, { cause: err });
  }
}

/** Under the setup row's lock, so a claim or a reset can't change it meanwhile. */
async function settleOwner(
  tx: Prisma.TransactionClient, setup: DeletionDeps["setup"], entityId: string,
): Promise<Omit<Deleted, "last"> & { tell: () => void }> {
  const nothing = { reopened: false, newOwner: null, tell: () => {} };
  const [row] = await tx.$queryRaw<{ state: string; entityId: string | null }[]>`
    SELECT state::text AS state, "entityId" FROM "AuthBootstrap" WHERE id = ${OWNER_ROW} FOR UPDATE`;
  if (row?.state !== "done") return nothing;
  const next = await tx.authUser.findFirst({
    where: otherAdmins(entityId), orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { entityId: true },
  });
  if (!next) return { reopened: true, newOwner: null, tell: await reopenOwnerSetup(tx, setup) };
  if (row.entityId !== entityId) return nothing;
  await tx.authBootstrap.update({ where: { id: OWNER_ROW }, data: { entityId: next.entityId } });
  return { ...nothing, newOwner: next.entityId };
}
