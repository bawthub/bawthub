/**
 * Seed / migration script for AvatarAnimation (TASK-213).
 *
 * Behavior:
 *  1. Tries to read animations from llm-bawt's Postgres (`avatar_animations`
 *     table) if LLM_BAWT_POSTGRES_* env vars are set. Whatever it finds gets
 *     upserted into bawthub's AvatarAnimation table.
 *  2. Backfills any missing defaults from the hardcoded list below so that
 *     fresh installs end up with the canonical 15 animations.
 *
 * Idempotent — upserts by `name`. Safe to re-run.
 *
 * Usage:
 *   cd frontend && npx tsx prisma/seed-avatar-animations.ts
 */

import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { nodePgConnectionString } from "../server/lib/nodePgUrl.mjs";
import { Client as PgClient } from "pg";

// ---------------------------------------------------------------------------
// Hardcoded defaults — mirrors llm-bawt's _DEFAULT_ANIMATIONS so a fresh
// install ends up with the same 15 animations even when llm-bawt's DB is
// unreachable.
// ---------------------------------------------------------------------------

interface AnimationSeed {
  name: string;
  description: string;
  sortOrder: number;
}

const DEFAULTS: AnimationSeed[] = [
  { name: "Head Nod Yes",          description: "Use when agreeing, confirming, or saying yes",                sortOrder: 1 },
  { name: "Hard Head Nod",         description: "Use when strongly agreeing or emphasizing a point",           sortOrder: 2 },
  { name: "Lengthy Head Nod",      description: "Use when patiently listening or showing extended agreement",  sortOrder: 3 },
  { name: "Acknowledging",         description: "Use when showing you understand or are listening",            sortOrder: 4 },
  { name: "Shaking Head No",       description: "Use when disagreeing, correcting, or saying no",              sortOrder: 5 },
  { name: "Thoughtful Head Shake", description: "Use when uncertain, hedging, or saying 'it depends'",         sortOrder: 6 },
  { name: "Happy Hand Gesture",    description: "Use when excited, enthusiastic, or sharing good news",        sortOrder: 7 },
  { name: "Relieved Sigh",         description: "Use when something is resolved, fixed, or a relief",          sortOrder: 8 },
  { name: "Being Cocky",           description: "Use when confident or self-assured",                          sortOrder: 9 },
  { name: "Dismissing Gesture",    description: "Use when brushing off something unimportant",                 sortOrder: 10 },
  { name: "Sarcastic Head Nod",    description: "Use when being sarcastic or ironic",                          sortOrder: 11 },
  { name: "Annoyed Head Shake",    description: "Use when mildly frustrated or exasperated",                   sortOrder: 12 },
  { name: "Angry Gesture",         description: "Use when strongly objecting or expressing frustration",       sortOrder: 13 },
  { name: "Look Away Gesture",     description: "Use when thinking, hesitating, or considering something",     sortOrder: 14 },
  { name: "Weight Shift",          description: "Use as a neutral default when no other animation fits",       sortOrder: 15 },
];

// ---------------------------------------------------------------------------
// Bawthub Prisma client
// ---------------------------------------------------------------------------

function resolveBawthubUrl(): string {
  const raw = process.env.DATABASE_URL?.trim();
  if (raw) return raw;
  throw new Error("DATABASE_URL is required for bawthub Prisma client");
}

const adapter = new PrismaPg({ connectionString: nodePgConnectionString(resolveBawthubUrl()) });
const prisma = new PrismaClient({ adapter });

// ---------------------------------------------------------------------------
// Optional read from llm-bawt's Postgres
// ---------------------------------------------------------------------------

interface LlmBawtRow {
  name: string;
  description: string | null;
  enabled: boolean;
  sort_order: number;
}

async function readFromLlmBawt(): Promise<LlmBawtRow[] | null> {
  const host = process.env.LLM_BAWT_POSTGRES_HOST?.trim();
  const user = process.env.LLM_BAWT_POSTGRES_USER?.trim() ?? "askllm";
  const password = process.env.LLM_BAWT_POSTGRES_PASSWORD?.trim();
  const database = process.env.LLM_BAWT_POSTGRES_DATABASE?.trim() ?? "askllm";
  const port = parseInt(process.env.LLM_BAWT_POSTGRES_PORT ?? "5432", 10);

  if (!host || !password) {
    console.log("[seed-avatar-animations] LLM_BAWT_POSTGRES_* env vars not set — skipping migration, using hardcoded defaults only");
    return null;
  }

  const client = new PgClient({ host, port, user, password, database });
  try {
    await client.connect();
    const result = await client.query<LlmBawtRow>(
      `SELECT name, description, enabled, sort_order
         FROM avatar_animations
        ORDER BY sort_order, id`,
    );
    console.log(`[seed-avatar-animations] read ${result.rows.length} rows from llm-bawt (${database})`);
    return result.rows;
  } catch (err) {
    console.warn(`[seed-avatar-animations] could not read from llm-bawt: ${(err as Error).message} — falling back to defaults`);
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

interface UpsertInput {
  name: string;
  description: string | null;
  enabled: boolean;
  sortOrder: number;
}

async function main() {
  const llmBawtRows = await readFromLlmBawt();

  const byName = new Map<string, UpsertInput>();

  // Defaults first
  for (const d of DEFAULTS) {
    byName.set(d.name, {
      name: d.name,
      description: d.description,
      enabled: true,
      sortOrder: d.sortOrder,
    });
  }

  // llm-bawt rows override (so user customizations win)
  if (llmBawtRows) {
    for (const r of llmBawtRows) {
      byName.set(r.name, {
        name: r.name,
        description: r.description,
        enabled: r.enabled,
        sortOrder: r.sort_order,
      });
    }
  }

  let created = 0;
  let updated = 0;
  for (const row of byName.values()) {
    const existing = await prisma.avatarAnimation.findUnique({ where: { name: row.name } });
    if (existing) {
      await prisma.avatarAnimation.update({
        where: { name: row.name },
        data: {
          description: row.description,
          enabled: row.enabled,
          sortOrder: row.sortOrder,
        },
      });
      updated++;
    } else {
      await prisma.avatarAnimation.create({ data: row });
      created++;
    }
  }

  console.log(`[seed-avatar-animations] done — created ${created}, updated ${updated}, total ${byName.size}`);
}

main()
  .catch((err) => {
    console.error("[seed-avatar-animations] FAILED", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
