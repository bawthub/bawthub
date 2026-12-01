// Server-only: the one Prisma client lives in server/lib/prisma.ts. This
// re-export keeps the "@/lib/prisma" path for src modules that run on the
// server (uploads-server) without opening a second client and pool.
export { prisma } from "../../server/lib/prisma";
