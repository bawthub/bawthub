// TASK-1662: BawtHub's Unraid integration is read-only. These tests are
// the ratchet: refusals happen before any network call, every fixed query
// passes the guard, and no second path to Unraid's /graphql can come back.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  UNRAID_FETCH_TIMEOUT_MS,
  UNRAID_QUERIES,
  UnraidQueryRefused,
  assertReadOnlyDocument,
  runUnraidQuery,
  type UnraidQueryName,
} from "./unraidGraphql";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, "..", "..");
const CONFIG = { url: "http://unraid.test", apiKey: "k".repeat(16) } as const;

test("refuses mutations, subscriptions and anything not a plain query", () => {
  const refused = [
    "mutation StopContainer { docker { stop { id } } }",
    'mutation StartContainer($id: PrefixedID!) { docker { start(id: $id) { id } } }',
    "subscription Live { docker { containers { id } } }",
    "query Ok { docker { containers { id } } } mutation Bad { docker { stop { id } } }",
    "query A { info { os { platform } } } query B { docker { containers { id } } }",
    "{ docker { containers { id } } }",
    "query Ok { docker { stop(id: 1) { id } } }",
    'query Ok { info { os { platform } } } # mutation',
    "query Ok { info { os { platform }",
    "fragment F on Docker { id } query Ok { docker { ...F } }",
    "",
    "not graphql at all",
  ];
  for (const document of refused) {
    assert.throws(() => assertReadOnlyDocument(document), UnraidQueryRefused, document);
  }
});

test("every fixed query passes the read-only guard", () => {
  const names = Object.keys(UNRAID_QUERIES);
  assert.ok(names.length > 0);
  assert.ok(Object.isFrozen(UNRAID_QUERIES));
  for (const name of names) {
    assert.doesNotThrow(() => assertReadOnlyDocument(UNRAID_QUERIES[name as UnraidQueryName]), name);
  }
});

test("runUnraidQuery sends only the named fixed document, never caller text", async () => {
  const sent: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      runUnraidQuery(CONFIG, "mutation X { docker { stop { id } } }" as UnraidQueryName),
      UnraidQueryRefused,
    );
    await assert.rejects(runUnraidQuery(CONFIG, "__proto__" as UnraidQueryName), UnraidQueryRefused);
    assert.deepEqual(sent, [], "refused queries must not reach the network");

    await runUnraidQuery(CONFIG, "docker");
    assert.deepEqual(sent, [JSON.stringify({ query: UNRAID_QUERIES.docker })]);
  } finally {
    globalThis.fetch = original;
  }
});

test("TASK-2211: a hung Unraid API times out instead of waiting for undici's default", async () => {
  assert.equal(UNRAID_FETCH_TIMEOUT_MS, 10_000);
  const original = globalThis.fetch;
  let signal: AbortSignal | undefined;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    // Never answers on its own; only the caller's signal ends it.
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
    });
  }) as typeof fetch;
  try {
    const started = Date.now();
    await assert.rejects(runUnraidQuery(CONFIG, "docker", { timeoutMs: 25 }), /did not respond within/);
    assert.ok(signal, "fetch must receive an abort signal");
    assert.ok(Date.now() - started < 2_000);
  } finally {
    globalThis.fetch = original;
  }
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "generated") continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|mts)$/.test(entry) && !/\.test\.(ts|tsx|mts)$/.test(entry)) out.push(path);
  }
  return out;
}

test("ratchet: unraidGraphql.ts is the only source that talks to a /graphql endpoint", () => {
  const offenders: string[] = [];
  for (const file of [...sourceFiles(join(FRONTEND, "server")), ...sourceFiles(join(FRONTEND, "src"))]) {
    const rel = relative(FRONTEND, file);
    if (rel === join("server", "lib", "unraidGraphql.ts")) continue;
    const text = readFileSync(file, "utf8");
    if (/\/graphql\b/.test(text)) offenders.push(`${rel}: references /graphql`);
    if (/\bmutation\s+[A-Za-z_]\w*\s*[({]/.test(text)) offenders.push(`${rel}: GraphQL mutation document`);
  }
  assert.deepEqual(offenders, []);
});

test("ratchet: no Unraid route forwards a request body or accepts a query", async () => {
  const { dockerUnraidRoutes } = await import("../routes/docker-unraid");
  const unraid = dockerUnraidRoutes.routes.filter((r) => r.path.startsWith("/api/unraid"));
  assert.ok(unraid.length > 0);
  assert.deepEqual(unraid.filter((r) => /graphql|query/i.test(r.path)).map((r) => `${r.method} ${r.path}`), []);
});
