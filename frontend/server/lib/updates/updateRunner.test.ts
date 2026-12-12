import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkName, parseRunnerStatus, readNameService, readUpdateRunner, requestRename, requestUpgrade, staleRun, UpgradeRefused,
} from "./updateRunner";

function runnerDir({ installed = true, status }: { installed?: boolean; status?: object } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "update-runner-"));
  for (const sub of ["public", "spool/incoming", "spool/requests"]) mkdirSync(path.join(dir, sub), { recursive: true });
  if (installed) writeFileSync(path.join(dir, "public", "runner.json"), '{"schema":"bawthub.update-runner/v1","platform":"systemd"}\n');
  if (status) writeFileSync(path.join(dir, "public", "status.json"), JSON.stringify({ schema: "bawthub.update-runner/v1", ...status }));
  return dir;
}

const recent = () => new Date(Date.now() - 60_000).toISOString();

test("no mount or no runner.json: not available, and a request is refused", async () => {
  assert.deepEqual(await readUpdateRunner(null), { available: false, pending: false, last: null });
  const dir = runnerDir({ installed: false });
  assert.equal((await readUpdateRunner(dir)).available, false);
  await assert.rejects(requestUpgrade("0.1.161", dir), (e) => e instanceof UpgradeRefused && e.status === 503);
});

test("a request writes only the version, atomically, and then reads as pending", async () => {
  const dir = runnerDir();
  const view = await requestUpgrade("0.1.161", dir);
  assert.equal(view.pending, true);
  const names = readdirSync(path.join(dir, "spool", "requests"));
  assert.equal(names.length, 1);
  assert.deepEqual(readdirSync(path.join(dir, "spool", "incoming")), []);
  assert.equal(readFileSync(path.join(dir, "spool", "requests", names[0]), "utf8"), "0.1.161\n");
  assert.equal((await readUpdateRunner(dir)).pending, true);
  // A second click while the first waits is refused.
  await assert.rejects(requestUpgrade("0.1.161", dir), (e) => e instanceof UpgradeRefused && e.status === 409);
});

test("only release versions are accepted", async () => {
  const dir = runnerDir();
  for (const bad of ["latest", "0.1", "0.1.161; rm -rf /", "../0.1.161", "v0.1.161"]) {
    await assert.rejects(requestUpgrade(bad, dir), (e) => e instanceof UpgradeRefused && e.status === 400);
  }
  assert.deepEqual(readdirSync(path.join(dir, "spool", "requests")), []);
});

test("a running update blocks another unless it is stale", async () => {
  const live = runnerDir({ status: { state: "running", version: "0.1.161", started_at: recent() } });
  await assert.rejects(requestUpgrade("0.1.161", live), (e) => e instanceof UpgradeRefused && e.status === 409);
  const stale = runnerDir({ status: { state: "running", version: "0.1.161", started_at: "2026-01-01T00:00:00Z" } });
  assert.equal((await requestUpgrade("0.1.161", stale)).pending, true);
  assert.equal(staleRun({ state: "running", action: "update", name: null, version: null, startedAt: null, finishedAt: null, message: null, log: null }), true);
});

test("status.json is validated, not trusted", () => {
  assert.equal(parseRunnerStatus("not json"), null);
  assert.equal(parseRunnerStatus(JSON.stringify({ schema: "other", state: "updated" })), null);
  assert.equal(parseRunnerStatus(JSON.stringify({ schema: "bawthub.update-runner/v1", state: "exploded" })), null);
  const s = parseRunnerStatus(JSON.stringify({
    schema: "bawthub.update-runner/v1", state: "rolled_back", version: "<script>", message: "went back", log: "/x/update.log", receipt: { outcome: "update_failed" },
  }));
  assert.equal(s?.state, "rolled_back");
  assert.equal(s?.version, null);
  assert.equal(s?.message, "went back");
});

// TASK-3040: changing this computer's managed address through the same runner.
function managedDir(api = "https://names.example.test") {
  const dir = runnerDir();
  writeFileSync(path.join(dir, "public", "runner.json"), JSON.stringify({ schema: "bawthub.update-runner/v1", platform: "systemd", lan_name_api: api }));
  return dir;
}

test("a rename writes `rename LABEL` only for a managed address and a plain label", async () => {
  await assert.rejects(requestRename("hub", runnerDir()), (e) => e instanceof UpgradeRefused && e.status === 503);
  const dir = managedDir();
  for (const bad of ["Hub", "hub; id", "../x", "i-hub", "xn-hub", "a--b", "ab", "hub-"]) {
    await assert.rejects(requestRename(bad, dir), (e) => e instanceof UpgradeRefused && e.status === 400);
  }
  assert.equal((await requestRename("hub", dir)).pendingAction, "rename");
  assert.equal((await readUpdateRunner(dir)).pendingAction, "rename");
  const [name] = readdirSync(path.join(dir, "spool", "requests"));
  assert.equal(readFileSync(path.join(dir, "spool", "requests", name), "utf8"), "rename hub\n");
  await assert.rejects(requestUpgrade("0.1.161", dir), (e) => e instanceof UpgradeRefused && e.status === 409);
});

test("the name service URL comes only from a valid runner.json value", async () => {
  assert.equal(await readNameService(null), null);
  assert.equal(await readNameService(runnerDir()), null);
  assert.equal(await readNameService(managedDir("http://names.example.test")), null);
  assert.equal(await readNameService(managedDir("https://names.example.test/x?y")), null);
  assert.equal(await readNameService(managedDir()), "https://names.example.test");
});

test("a renamed status carries the new address, validated", () => {
  const s = parseRunnerStatus(JSON.stringify({
    schema: "bawthub.update-runner/v1", state: "renamed", action: "rename", name: "https://hub.names.example.test:8443",
  }));
  assert.equal(s?.state, "renamed");
  assert.equal(s?.action, "rename");
  assert.equal(s?.name, "https://hub.names.example.test:8443");
  const bad = parseRunnerStatus(JSON.stringify({ schema: "bawthub.update-runner/v1", state: "renamed", action: "rename", name: "javascript:alert(1)" }));
  assert.equal(bad?.name, null);
  assert.equal(parseRunnerStatus(JSON.stringify({ schema: "bawthub.update-runner/v1", state: "updated" }))?.action, "update");
});

test("availability asks the service and never throws", async () => {
  const urls: string[] = [];
  const reply = (body: object, status = 200) => (async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  assert.deepEqual(await checkName("hub", "https://n.example.test", reply({ label: "hub", name: "hub.example.test", available: true })),
    { label: "hub", available: true, name: "hub.example.test", reason: null });
  assert.equal(urls[0], "https://n.example.test/v1/names/hub");
  assert.equal((await checkName("hub", "https://n.example.test", reply({ available: false, reason: "taken" }))).reason, "taken");
  assert.equal((await checkName("hub", "https://n.example.test", reply({}, 500))).reason, "unavailable");
  assert.equal((await checkName("hub", "https://n.example.test", (async () => { throw new Error("down"); }) as typeof fetch)).reason, "unavailable");
  assert.equal((await checkName("Bad Name", "https://n.example.test", reply({ available: true }))).reason, "invalid");
  assert.equal(urls.length, 3);
});
