import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { HealthCheckResult, SystemHealthPayload } from "@/lib/systemHealth";
import SystemOverview from "./SystemOverview";
import { buildSystemSections, partCounts } from "./systemSections";
import { formatUptime } from "./SystemRows";

const check = (overrides: Partial<HealthCheckResult> = {}): HealthCheckResult => ({
  id: null, slug: "svc", name: "Service", group: "Core", kind: "service",
  critical: true, status: "ok", reason: null, latencyMs: 4, since: null, ...overrides,
});
const provider = (id: string, state: "ok" | "unconfigured" | "warning" = "ok", overrides: Partial<HealthCheckResult> = {}) => check({
  slug: `provider.${id}`, name: id, group: "Providers", kind: "provider",
  reason: state === "unconfigured" ? "Not configured" : null,
  provider: { id, label: id, state, detail: null, expires_at: null, last_refresh_at: null, fix: null, endpoint: false },
  ...overrides,
});

const CHECKS: HealthCheckResult[] = [
  check({ slug: "llm-bawt.app", name: "llm-bawt app", containers: [{ name: "app", state: "running", health: null, startedAt: null, restartCount: 2 }] }),
  check({ slug: "llm-bawt.internals", name: "internals", kind: "http", partOf: "llm-bawt.app", children: [
    { name: "db", status: "ok", reason: null }, { name: "queue", status: "ok", reason: null },
  ] }),
  check({ slug: "bridge.claude-code", name: "Claude Code bridge", group: "Agent bridges" }),
  check({ slug: "web", name: "Web", group: "BawtHub" }),
  check({ slug: "orphan-part", name: "Orphan part", kind: "http", group: "Voice", partOf: "not-on-page" }),
  provider("claude"), provider("brave"), provider("vaultwarden"), provider("zai", "unconfigured"),
  check({ slug: "home.battery", name: "Battery collector", group: "Home", kind: "http", lastActivityAt: new Date(Date.now() - 40_000).toISOString() }),
  check({ slug: "vpn", name: "VPN", group: "Home", kind: "heartbeat" }),
];

const payload = (checks: HealthCheckResult[]): SystemHealthPayload => ({
  status: "ok", checkedAt: new Date().toISOString(), summary: { ok: checks.length, degraded: 0, down: 0 }, checks,
});
const render = (checks: HealthCheckResult[], servicesPage = true) => renderToStaticMarkup(
  <MemoryRouter>
    <SystemOverview payload={payload(checks)} loading={false} error={null} onRetry={() => {}} retrying={false} checking={false}
      onCheckNow={() => {}} onConfigure={() => {}} servicesPage={servicesPage} maintenance={<div data-maintenance />} />
  </MemoryRouter>,
);

test("checks are sorted by what they are, with inside checks as their container's parts", () => {
  const s = buildSystemSections(CHECKS);
  assert.deepEqual(s.containers.map((g) => g.name), ["BawtHub", "llm-bawt", "Voice"]);
  const llm = s.containers.find((g) => g.name === "llm-bawt")!;
  assert.deepEqual(llm.items.map((i) => i.check.slug), ["llm-bawt.app", "bridge.claude-code"]);
  assert.deepEqual(llm.items[0].parts.map((p) => p.slug), ["llm-bawt.internals"]);
  assert.deepEqual(partCounts(llm.items[0]), { total: 2, ok: 2 });
  assert.equal(llm.note.text, "2 restarts");
  assert.deepEqual(s.containers.find((g) => g.name === "Voice")!.items.map((i) => i.check.slug), ["orphan-part"]);
  assert.deepEqual(s.accounts.map((g) => [g.name, g.items.length]), [["AI models", 1], ["Search & news", 1], ["GitHub & vault", 1], ["Not set up", 1]]);
  assert.equal(s.accounts.at(-1)!.unconfigured, true);
  assert.deepEqual(s.watched.map((i) => i.check.slug), ["home.battery", "vpn"]);
  assert.equal(s.problems.length, 0);
});

test("all OK: every group folded to one line, no Problems box, no latency anywhere", () => {
  const html = render(CHECKS);
  assert.match(html, /All OK/);
  assert.match(html, /11 checks/);
  assert.doesNotMatch(html, /aria-label="Problems"/);
  assert.doesNotMatch(html, /aria-expanded="true"/);
  assert.doesNotMatch(html, /\d+ ms/);
  assert.match(html, /href="\/ops\/services"/);
  assert.match(html, /href="\/settings\/integrations"/);
  assert.match(html, /href="\/ops\/limits"/);
  assert.match(html, /last update/);
  assert.match(html, /data-maintenance/);
  // Unset providers read "not set up", never OK plus Not configured.
  assert.match(html, /Not set up/);
});

test("a problem shows in the Problems box with its section and opens its own group", () => {
  const failing = CHECKS.map((c) => c.slug === "llm-bawt.internals"
    ? { ...c, status: "down" as const, reason: "queue stuck", since: new Date(Date.now() - 240_000).toISOString(), children: [{ name: "queue", status: "down" as const, reason: "queue stuck" }] }
    : c);
  const html = render(failing);
  assert.match(html, /1 problem/);
  const problems = html.match(/aria-label="Problems".*?<\/section>/s)?.[0] ?? "";
  assert.match(problems, /internals/);
  assert.match(problems, /queue stuck/);
  assert.match(problems, /Containers/);
  assert.match(problems, /since/);
  assert.match(html, /data-health-group="llm-bawt"><button[^>]*aria-expanded="true"/);
  assert.match(html, /data-health-group="BawtHub"><button[^>]*aria-expanded="false"/);
});

test("formatUptime", () => {
  assert.equal(formatUptime(null), null);
  assert.equal(formatUptime(new Date(Date.now() - 3 * 3600_000).toISOString()), "3h");
});

test("a down container says how long it's been down, never its uptime; a lower-bound since is not repeated", () => {
  const started = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const failing = CHECKS.map((c) => c.slug === "llm-bawt.app"
    ? { ...c, status: "down" as const, reason: "container exited 3 minutes ago", since: new Date(Date.now() - 3 * 60_000).toISOString(),
      containers: [{ name: "app", state: "running", health: null, startedAt: started, restartCount: 0 }] }
    : c.slug === "web" ? { ...c, status: "down" as const, reason: "exited 3 minutes ago", since: new Date(Date.now() - 4 * 60_000).toISOString(), sinceAtLeast: true } : c);
  const html = render(failing);
  assert.match(html, /down 3m/);
  assert.doesNotMatch(html, /up 7d/);
  const web = html.match(/data-health-problem="web".*?<\/li>/s)?.[0] ?? "";
  assert.doesNotMatch(web, /since/);
});

test("Containers links to Services only when this install has that page", () => {
  assert.match(render(CHECKS), /href="\/ops\/services"/);
  assert.doesNotMatch(render(CHECKS, false), /href="\/ops\/services"/);
});

test("a silent heartbeat gives one time: how long since its last ping", () => {
  const since = new Date(Date.now() - 14 * 3600_000).toISOString();
  const silent = check({ slug: "backup", name: "Backup", group: "Home", kind: "heartbeat", status: "down", reason: "no ping for 45 hours (expected every 6 hours)", since });
  const html = render([silent]);
  assert.match(html, /no ping for 45 hours/);
  assert.doesNotMatch(html, /since 14h|down 14h/);
  assert.match(render([{ ...silent, reason: "no ping token yet; rotate one and give it to the sender" }]), /since 14h/);
});

test("no checks at all is not reported as All OK", () => {
  const html = render([]);
  assert.match(html, /No checks set up/);
  assert.doesNotMatch(html, /All OK/);
});

test("a muted check is marked, failing or healthy; others aren't", () => {
  const marks = (over: Partial<HealthCheckResult>) => render([check({ slug: "job", name: "Job", group: "Home", kind: "http", ...over })]).match(/>Muted</g)?.length ?? 0;
  assert.ok(marks({ status: "down", reason: "HTTP 500", muted: true }) >= 1);
  assert.equal(marks({ status: "down", reason: "HTTP 500" }), 0);
});
