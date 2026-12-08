import assert from "node:assert/strict";
import test from "node:test";
import { checkForUpdates, lastUpdateCheck, resetUpdateDiscoveryForTests, type DiscoveryDeps } from "./updateDiscovery";

const release = (tag: string) => ({
  tag_name: tag, name: tag, body: "", draft: false, prerelease: tag.includes("-rc."), immutable: true,
});

function deps(over: Partial<DiscoveryDeps> & { feed?: unknown; status?: number } = {}) {
  const notified: string[] = [];
  let announced = 0;
  let fetches = 0;
  const d: DiscoveryDeps = {
    fetch: (async () => {
      fetches++;
      return new Response(JSON.stringify(over.feed ?? [release("v0.1.157")]), { status: over.status ?? 200 });
    }) as typeof fetch,
    installedVersion: () => "0.1.156",
    readChannel: async () => "stable",
    recipients: async () => ["owner", "partner"],
    notify: async (entityId, r, channel) => { notified.push(`${entityId}:${channel}:${r.version}`); },
    announce: async () => { announced++; },
    now: () => new Date("2026-12-01T00:00:00Z"),
    ...over,
  };
  return { d, notified, fetches: () => fetches, announced: () => announced };
}

test("a newer release notifies each default recipient once per check", async () => {
  resetUpdateDiscoveryForTests();
  const { d, notified } = deps();
  const check = await checkForUpdates(d);
  assert.equal(check.status, "update_available");
  assert.deepEqual(notified, ["owner:stable:0.1.157", "partner:stable:0.1.157"]);
  assert.equal(lastUpdateCheck(), check);
});

test("up to date, unknown version or an unreadable feed notifies nobody", async () => {
  for (const [over, status] of [
    [{ installedVersion: () => "0.1.157" }, "up_to_date"],
    [{ installedVersion: () => null }, "installed_unknown"],
    [{ status: 403 }, "unavailable"],
  ] as const) {
    resetUpdateDiscoveryForTests();
    const { d, notified } = deps(over);
    const check = await checkForUpdates(d);
    assert.equal(check.status, status);
    assert.deepEqual(notified, []);
  }
});

test("a rate-limited feed explains itself without an error field", async () => {
  resetUpdateDiscoveryForTests();
  const check = await checkForUpdates(deps({ status: 429 }).d);
  assert.match(check.feedError ?? "", /limiting requests/);
  assert.equal("error" in check, false);
});

test("concurrent checks share one feed read; a fresh check runs again", async () => {
  resetUpdateDiscoveryForTests();
  const { d, fetches } = deps();
  await Promise.all([checkForUpdates(d), checkForUpdates(d)]);
  assert.equal(fetches(), 1);
  await checkForUpdates(d, { fresh: true });
  assert.equal(fetches(), 2);
});

test("a failed notification doesn't fail the check", async () => {
  resetUpdateDiscoveryForTests();
  const check = await checkForUpdates(deps({ notify: async () => { throw new Error("db down"); } }).d);
  assert.equal(check.status, "update_available");
});

test("connected clients hear about a changed result, not a repeat", async () => {
  resetUpdateDiscoveryForTests();
  const { d, announced } = deps();
  await checkForUpdates(d);
  assert.equal(announced(), 1);
  await checkForUpdates(d, { fresh: true });
  assert.equal(announced(), 1, "same result: no event");
  await checkForUpdates({ ...d, fetch: (async () => new Response(JSON.stringify([release("v0.1.158")]))) as typeof fetch }, { fresh: true });
  assert.equal(announced(), 2);
});

test("a failed announce doesn't fail the check", async () => {
  resetUpdateDiscoveryForTests();
  const check = await checkForUpdates(deps({ announce: async () => { throw new Error("llm-bawt down"); } }).d);
  assert.equal(check.status, "update_available");
});
