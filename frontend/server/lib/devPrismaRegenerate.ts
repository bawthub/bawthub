/**
 * Dev only (TASK-1498): regenerate a stale Prisma client before the server
 * loads it. When main changes prisma/schema.prisma, the hot-reloading
 * container would otherwise start on the old client and answer every /api/*
 * with the drift 503 (TASK-1697) until someone ran `prisma generate`.
 *
 * Compares the schema with the copy Prisma writes next to the generated
 * client, so it runs before `@prisma/client` is imported. Generates the
 * client only; it never touches the database (committed migrations are applied
 * separately, with `prisma migrate deploy`). Production's client is baked into its
 * image, so the strict drift gate still applies there.
 */

import { readFileSync } from "node:fs";
import { schemaShape, shapeDrift } from "./prismaClientDrift";

export type PreflightResult = "skipped" | "current" | "regenerated" | "failed";

export interface PreflightDeps {
  nodeEnv: string | undefined;
  schemaPath: string;
  /** The schema copy beside the generated client; null when it can't be located. */
  generatedSchemaPath: string | null;
  /** Runs `prisma generate`; returns whether it succeeded. */
  generate: () => boolean;
  log: (message: string) => void;
  read?: (path: string) => string;
}

export function regeneratePrismaClientOnDrift(deps: PreflightDeps): PreflightResult {
  if (deps.nodeEnv === "production") return "skipped";
  const read = deps.read ?? ((p: string) => readFileSync(p, "utf8"));
  let drift: string[];
  try {
    const generated = deps.generatedSchemaPath ? read(deps.generatedSchemaPath) : "";
    drift = deps.generatedSchemaPath
      ? shapeDrift(schemaShape(read(deps.schemaPath)), schemaShape(generated))
      : ["no generated client found"];
  } catch (err) {
    drift = [`cannot compare schemas: ${(err as Error).message}`];
  }
  if (drift.length === 0) return "current";
  deps.log(`[prisma] client is out of date with schema.prisma (${drift.slice(0, 3).join("; ")}); running prisma generate (client only, no database change)`);
  if (deps.generate()) {
    deps.log("[prisma] regenerated the client from schema.prisma");
    return "regenerated";
  }
  deps.log("[prisma] prisma generate FAILED; /api/* will answer 503 until the client is regenerated");
  return "failed";
}
