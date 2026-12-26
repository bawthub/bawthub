import type { Prisma } from "@prisma/client";
import { isHousePreview } from "../isHousePreview";
import { prisma } from "../prisma";

/**
 * A one-time change to data an older release saved. Convert the stored rows
 * here once instead of converting them on every read. Return false when it
 * can't finish yet (a service it needs is down): what it wrote is kept and
 * the next call runs it again.
 */
export type DataChange = (tx: Prisma.TransactionClient) => Promise<boolean | void>;

// Settled per process, so a caller can await a change before every read.
const settled = new Map<string, Promise<void>>();

/**
 * Runs `change` once per install. Its writes and the DataChange row that
 * records its name commit together, under a lock, so two servers on one
 * database never both apply it. A failure rejects and the next call retries.
 * To repeat or extend a change that has shipped, add one under a new name.
 * A house preview works on the main site's data and leaves this to it.
 */
export function applyOnce(name: string, change: DataChange): Promise<void> {
  if (isHousePreview()) return Promise.resolve();
  const running = settled.get(name);
  if (running) return running;
  const run = apply(name, change).then((done) => { if (!done) settled.delete(name); }, (error: unknown) => {
    settled.delete(name);
    throw error;
  });
  settled.set(name, run);
  return run;
}

async function apply(name: string, change: DataChange): Promise<boolean> {
  if (await prisma.dataChange.findUnique({ where: { name } })) return true;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('DataChange'), hashtext(${name}))`;
    if (await tx.dataChange.findUnique({ where: { name } })) return true;
    if ((await change(tx)) === false) return false;
    await tx.dataChange.create({ data: { name } });
    console.log(`[data] applied one-time change ${name}`);
    return true;
  }, { maxWait: 60_000, timeout: 60_000 });
}
