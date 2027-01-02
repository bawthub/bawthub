import assert from "node:assert/strict";
import test from "node:test";
import { kernelHost } from "../lib/kernelHost";
import { createBugReportHostRoutes } from "./bug-report-host";

const ask = async (read: () => Promise<{ status: number; body: unknown }>, version?: string) => {
  const reply = await createBugReportHostRoutes(read, () => version).request("/api/bug-reports/host");
  return await reply.json() as unknown;
};

test("a report names the release, the computer's own system and how BawtHub is installed", async () => {
  const body = { allowed: false, changed_at: null, changed_by: null, decided: false, requests: [], host: { system: "mac", computer: "desk", account: "sam" } };
  assert.deepEqual(await ask(async () => ({ status: 200, body }), "v1.2.3"), { version: "1.2.3", platform: `mac-${process.arch}`, install: "docker" });
});

test("a report can still be written when nobody can say what computer this is", async () => {
  const system = kernelHost?.system ?? "linux";
  assert.deepEqual(await ask(async () => { throw new Error("down"); }), { version: "dev", platform: `${system}-${process.arch}`, install: "docker" });
});
