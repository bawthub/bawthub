import assert from "node:assert/strict";
import test from "node:test";
import { regeneratePrismaClientOnDrift, type PreflightDeps } from "./devPrismaRegenerate";

const OLD = "model AuthUser {\n  id String @id\n  email String\n}\n";
const NEW = `${OLD}model AuthPasskey {\n  id String @id\n  userId String\n}\n`;

function rig(nodeEnv: string | undefined, schema: string, generated: string | null, generateOk = true) {
  const calls = { generate: 0, logs: [] as string[] };
  const files: Record<string, string> = { "/schema.prisma": schema };
  if (generated !== null) files["/gen/schema.prisma"] = generated;
  const deps: PreflightDeps = {
    nodeEnv,
    schemaPath: "/schema.prisma",
    generatedSchemaPath: generated === null ? null : "/gen/schema.prisma",
    generate: () => {
      calls.generate += 1;
      return generateOk;
    },
    log: (m) => calls.logs.push(m),
    read: (p) => {
      if (!(p in files)) throw new Error(`ENOENT ${p}`);
      return files[p];
    },
  };
  return { deps, calls };
}

test("dev: a changed schema.prisma runs one generate, then starts normally", () => {
  const { deps, calls } = rig("development", NEW, OLD);
  assert.equal(regeneratePrismaClientOnDrift(deps), "regenerated");
  assert.equal(calls.generate, 1);
  assert.match(calls.logs.join("\n"), /AuthPasskey.*running prisma generate.*no database change/s);
  assert.match(calls.logs.at(-1) ?? "", /regenerated/);
});

test("dev: a current client does nothing", () => {
  const { deps, calls } = rig("development", NEW, `// reformatted by generate\n${NEW}`);
  assert.equal(regeneratePrismaClientOnDrift(deps), "current");
  assert.equal(calls.generate, 0);
  assert.deepEqual(calls.logs, []);
});

test("dev: a missing generated client is generated", () => {
  const { deps, calls } = rig(undefined, NEW, null);
  assert.equal(regeneratePrismaClientOnDrift(deps), "regenerated");
  assert.equal(calls.generate, 1);
});

test("dev: a failed generate is loud and leaves the drift gate in charge", () => {
  const { deps, calls } = rig("development", NEW, OLD, false);
  assert.equal(regeneratePrismaClientOnDrift(deps), "failed");
  assert.match(calls.logs.at(-1) ?? "", /FAILED.*503/);
});

test("production never regenerates; the strict drift gate still applies", () => {
  const { deps, calls } = rig("production", NEW, OLD);
  assert.equal(regeneratePrismaClientOnDrift(deps), "skipped");
  assert.equal(calls.generate, 0);
});
