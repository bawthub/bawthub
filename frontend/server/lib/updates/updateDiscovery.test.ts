import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECK_INTERVAL_MS, applyUpdateCheck, checkForUpdates, currentUpdateCheck, parseStoredCheck,
  resetUpdateDiscoveryForTests, runScheduledCheck, type DiscoveryDeps, type StoredCheck,
} from "./updateDiscovery";

const release = (tag: string) => ({
  tag_name: tag, name: tag, body: "", draft: false, prerelease: tag.includes("-rc."), immutable: true,
});

function deps(over: Partial<DiscoveryDeps> & { feed?: unknown; status?: number } = {}) {
  const notified: string[] = [];
  let announced = 0;
  let fetches = 0;
  // The database: outlives a "restart" (resetUpdateDiscoveryForTests).
  let stored: StoredCheck | null = null;
  const d: DiscoveryDeps = {
    fetch: (async () => {
      fetches++;
      return new Response(JSON.stringify(over.feed ?? [release("v0.1.157")]), { status: over.status ?? 200 });
    }) as typeof fetch,
    installedVersion: () => "0.1.156",
    readChannel: async () => "stable",
    readAutoCheck: async () => true,
    readStored: async () => stored,
    writeStored: async (check) => { stored = check; },
    claim: async (previous, next) => {
      if (JSON.stringify(previous) !== JSON.stringify(stored)) return false;
      stored = next;
      return true;
    },
    recipients: async () => ["owner", "partner"],
    notify: async (entityId, r, channel) => { notified.push(`${entityId}:${channel}:${r.version}`); },
    announce: async () => { announced++; },
    now: () => new Date("2026-12-01T00:00:00Z"),
    ...over,
  };
  return { d, notified, fetches: () => fetches, announced: () => announced, stored: () => stored };
}

test("a newer release notifies each default recipient once per check", async () => {
  resetUpdateDiscoveryForTests();
  const { d, notified } = deps();
  const check = await checkForUpdates(d);
  assert.equal(check.status, "update_available");
  assert.deepEqual(notified, ["owner:stable:0.1.157", "partner:stable:0.1.157"]);
  assert.deepEqual(await currentUpdateCheck(d), check);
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

test("presses at the same moment share one feed read; a later press asks again", async () => {
  resetUpdateDiscoveryForTests();
  const { d, fetches } = deps();
  await Promise.all([checkForUpdates(d), checkForUpdates(d)]);
  assert.equal(fetches(), 1);
  await checkForUpdates(d);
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
  await checkForUpdates(d);
  assert.equal(announced(), 1, "same result: no event");
  await checkForUpdates({ ...d, fetch: (async () => new Response(JSON.stringify([release("v0.1.158")]))) as typeof fetch });
  assert.equal(announced(), 2);
});

test("a failed announce doesn't fail the check", async () => {
  resetUpdateDiscoveryForTests();
  const check = await checkForUpdates(deps({ announce: async () => { throw new Error("llm-bawt down"); } }).d);
  assert.equal(check.status, "update_available");
});

const HOUR = 60 * 60 * 1000;
const clock = (start = Date.parse("2026-12-01T00:00:00Z")) => {
  let t = start;
  return { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
};

test("restarts through a day ask the feed once; the next day asks again", async () => {
  const time = clock();
  const { d, fetches, notified } = deps({ now: time.now });
  for (let hour = 0; hour < 24; hour++) {
    resetUpdateDiscoveryForTests();
    assert.equal(await runScheduledCheck(d), CHECK_INTERVAL_MS - hour * HOUR, "waits for the rest of the day");
    time.advance(HOUR);
  }
  assert.equal(fetches(), 1);
  assert.ok(notified.length >= 2, "a restart still applies the stored result");
  await runScheduledCheck(d);
  assert.equal(fetches(), 2);
});

test("a failed check or a crash while asking still counts as the day's check", async () => {
  resetUpdateDiscoveryForTests();
  const failed = deps({ status: 500 });
  await runScheduledCheck(failed.d);
  await runScheduledCheck(failed.d);
  assert.equal(failed.fetches(), 1);

  const crashed = deps();
  await assert.rejects(runScheduledCheck({ ...crashed.d, writeStored: async () => { throw new Error("killed"); } }));
  await runScheduledCheck(crashed.d);
  assert.equal(crashed.fetches(), 1);
});

test("two servers on one database ask once between them", async () => {
  resetUpdateDiscoveryForTests();
  const { d, fetches } = deps();
  await Promise.all([runScheduledCheck(d), runScheduledCheck(d)]);
  assert.equal(fetches(), 1);
});

test("Check now counts too: the automatic check waits a day after it", async () => {
  resetUpdateDiscoveryForTests();
  const time = clock();
  const { d, fetches } = deps({ now: time.now });
  await checkForUpdates(d);
  time.advance(23 * HOUR);
  await runScheduledCheck(d);
  assert.equal(fetches(), 1);
});

test("turned off, nothing asks the feed except the button", async () => {
  resetUpdateDiscoveryForTests();
  const { d, fetches } = deps({ readAutoCheck: async () => false });
  await runScheduledCheck(d);
  const opened = await currentUpdateCheck(d);
  await applyUpdateCheck(d);
  assert.equal(fetches(), 0);
  assert.equal(opened.status, "not_checked");
  assert.equal(opened.checkedAt, null);
  assert.equal(opened.autoCheck, false);
  assert.equal((await checkForUpdates(d)).status, "update_available");
  assert.equal(fetches(), 1);
});

test("switching channel and updating reuse the stored check", async () => {
  resetUpdateDiscoveryForTests();
  const { d, fetches } = deps({ feed: [release("v0.1.157"), release("v0.1.158-rc.1")] });
  await checkForUpdates(d);
  const preview = await applyUpdateCheck({ ...d, readChannel: async () => "preview" });
  assert.equal(preview.latest?.version, "0.1.158-rc.1");
  assert.equal((await currentUpdateCheck({ ...d, installedVersion: () => "0.1.157" })).status, "up_to_date");
  assert.equal(fetches(), 1);
});

test("an unreadable stored check counts as none", () => {
  for (const value of [null, "", "{", "null", '{"checkedAt":"soon"}']) assert.equal(parseStoredCheck(value), null);
});
