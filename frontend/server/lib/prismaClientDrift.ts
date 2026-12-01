/**
 * Startup check: the generated Prisma client must match prisma/schema.prisma
 * (TASK-1467). A schema change without `prisma generate` leaves a client that
 * lacks the new models, and every query on them fails at request time (seen
 * live: Better Auth 500'd every call over a missing `authPasskey`). The server
 * stays up in degraded mode instead: /api/* returns 503 naming the drift,
 * while the UI and health endpoint remain available.
 *
 * Compared: model names and each model's field names. Formatting, comments
 * and attributes are ignored (generate reformats its copy of the schema).
 */

import { readFileSync } from "node:fs";

export type ModelShape = Map<string, Set<string>>;

interface DmmfLike {
  datamodel: { models: ReadonlyArray<{ name: string; fields: ReadonlyArray<{ name: string }> }> };
}

const MODEL_RE = /^\s*model\s+(\w+)\s*\{\s*$/;
const FIELD_RE = /^\s*(\w+)\s+\S/;
const UNSUPPORTED_RE = /^\s*\w+\s+Unsupported\(/;

/** Models and their fields, read from schema source text. */
export function schemaShape(source: string): ModelShape {
  const shape: ModelShape = new Map();
  let current: Set<string> | null = null;
  for (const line of source.split("\n")) {
    if (current) {
      if (/^\s*\}/.test(line)) {
        current = null;
        continue;
      }
      const field = FIELD_RE.exec(line);
      // Unsupported(...) columns (pgvector) are not part of the client.
      if (field && !line.trim().startsWith("//") && !UNSUPPORTED_RE.test(line)) current.add(field[1]);
      continue;
    }
    const model = MODEL_RE.exec(line);
    if (model) {
      current = new Set();
      shape.set(model[1], current);
    }
  }
  return shape;
}

/** Models and their fields, as the generated client knows them. */
export function clientShape(dmmf: DmmfLike): ModelShape {
  return new Map(dmmf.datamodel.models.map((m) => [m.name, new Set(m.fields.map((f) => f.name))]));
}

/** Human-readable differences; empty when the client is current. */
export function shapeDrift(schema: ModelShape, client: ModelShape): string[] {
  const drift: string[] = [];
  for (const [model, fields] of schema) {
    const known = client.get(model);
    if (!known) {
      drift.push(`model ${model} is missing from the client`);
      continue;
    }
    for (const f of fields) if (!known.has(f)) drift.push(`${model}.${f} is missing from the client`);
    for (const f of known) if (!fields.has(f)) drift.push(`${model}.${f} is in the client but not the schema`);
  }
  for (const model of client.keys()) if (!schema.has(model)) drift.push(`model ${model} is in the client but not the schema`);
  return drift;
}

export class PrismaClientDrift extends Error {}

/**
 * TASK-1697: the drift message, or null when the client is current. The server
 * uses this to degrade (every /api/* answers 503 with the message, and the
 * container health check fails) instead of crash-looping behind a silent 502.
 */
export function prismaClientDriftMessage(schemaPath: string, dmmf: DmmfLike): string | null {
  try {
    assertPrismaClientCurrent(schemaPath, dmmf);
    return null;
  } catch (err) {
    if (err instanceof PrismaClientDrift) return err.message;
    throw err;
  }
}

/** Throws PrismaClientDrift when the generated client doesn't match the schema file. */
export function assertPrismaClientCurrent(schemaPath: string, dmmf: DmmfLike): void {
  let source: string;
  try {
    source = readFileSync(schemaPath, "utf8");
  } catch (err) {
    throw new PrismaClientDrift(`cannot read ${schemaPath} to check the Prisma client: ${(err as Error).message}`);
  }
  const drift = shapeDrift(schemaShape(source), clientShape(dmmf));
  if (drift.length === 0) return;
  const shown = drift.slice(0, 10).join("; ");
  const more = drift.length > 10 ? ` (+${drift.length - 10} more)` : "";
  throw new PrismaClientDrift(
    `The generated Prisma client is out of date with ${schemaPath}: ${shown}${more}. ` +
      "Run `pnpm db:generate` in frontend/ and restart the server.",
  );
}
