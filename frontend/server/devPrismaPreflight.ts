/**
 * Side-effect import, kept FIRST in server/index.ts so it runs before any
 * module loads `@prisma/client` (TASK-1498). See lib/devPrismaRegenerate.ts.
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { regeneratePrismaClientOnDrift } from "./lib/devPrismaRegenerate";

const frontendRoot = path.resolve(import.meta.dirname ?? __dirname, "..");

function generatedSchemaPath(): string | null {
  try {
    const require = createRequire(path.join(frontendRoot, "package.json"));
    const client = require.resolve("@prisma/client");
    return require.resolve(".prisma/client/schema.prisma", { paths: [path.dirname(client)] });
  } catch {
    return null;
  }
}

regeneratePrismaClientOnDrift({
  nodeEnv: process.env.NODE_ENV,
  schemaPath: path.join(frontendRoot, "prisma/schema.prisma"),
  generatedSchemaPath: process.env.NODE_ENV === "production" ? null : generatedSchemaPath(),
  generate: () => spawnSync("pnpm", ["exec", "prisma", "generate"], { cwd: frontendRoot, stdio: "inherit" }).status === 0,
  log: (message) => console.warn(message),
});
