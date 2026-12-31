import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { AWAY_API, AWAY_PAGE, awayStatus, type AwayShared, type AwayView } from "@/lib/awayAccess";
import { createAwayAccess, homeAddress } from "../lib/awayAccess";
import type { AppEnv } from "../lib/env";
import { setRequestUser, type UserVia } from "../lib/identity/requestUser";
import { routeGuard } from "../middleware/routeGuard";
import { createServiceAuth } from "../middleware/serviceAuth";
import { createAwayRoutes } from "./away";

const LINK = "https://login.tailscale.com/a/secret123";
const ROUTE = "192.168.1.20/32";

function fixture(via: UserVia = "proxy") {
  const state = {
    settings: new Map<string, string>(), sent: [] as AwayShared[], address: "192.168.1.20" as string | null, down: false,
    container: { system: "linux", computer: "home-pc", state: "absent", sign_in_url: null as string | null, shared: [] as string[], approved: [] as string[] },
  };
  const access = createAwayAccess({
    read: async () => {
      if (state.down) throw new Error("unavailable");
      return { status: 200, body: state.container };
    },
    publish: async (view) => { state.sent.push(view); },
    resolve: async () => state.address,
    origin: () => "https://hub.example.test:8443",
    readSetting: async (key) => state.settings.get(key) ?? null,
    writeSetting: async (key, value) => { state.settings.set(key, value); },
    deleteSetting: async (key) => { state.settings.delete(key); },
    now: () => new Date("2026-01-02T03:04:05Z"),
  });
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.use("/api/*", async (c, next) => {
    setRequestUser(c, { id: "operator-1", via, email: null });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createAwayRoutes(access));
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => app.request(`${AWAY_API}${path}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const view = async () => await (await send("GET", "")).json() as AwayView;
  return { state, access, send, view };
}

test("a bot-led setup follows the container, not what anyone says", async (t) => {
  const { state, access, send, view } = fixture();
  t.after(access.stop);
  assert.equal(awayStatus(await view()), "off");
  await send("PUT", "/setup", { botId: "jo", step: "prepare" });
  assert.equal(awayStatus(await view()), "starting");
  // Saying it is done changes nothing while the container isn't there.
  await send("PUT", "/setup", { botId: "jo", step: "check" });
  assert.equal(awayStatus(await view()), "starting");

  Object.assign(state.container, { state: "sign_in", sign_in_url: LINK, shared: [ROUTE] });
  assert.equal(awayStatus(await view()), "sign_in");
  Object.assign(state.container, { state: "running", sign_in_url: null });
  assert.equal(awayStatus(await view()), "approve");
  state.container.approved = [ROUTE];
  assert.equal(awayStatus(await view()), "check");
  await send("PUT", "/setup", { botId: "jo", step: "phone" });
  assert.equal(awayStatus(await view()), "phone");
  await send("POST", "/check", { path: "bot" });
  const done = await view();
  assert.equal(awayStatus(done), "works");
  assert.deepEqual([done.setup, done.lastCheck], [null, { at: "2026-01-02T03:04:05.000Z", path: "bot", route: ROUTE }]);
});

test("a setup started from a chat or a terminal is finished on the page, unless the person ended it", async (t) => {
  const { state, access, send, view } = fixture();
  t.after(access.stop);
  Object.assign(state.container, { state: "sign_in", sign_in_url: LINK, shared: [ROUTE] });
  const found = await view();
  assert.deepEqual([awayStatus(found), found.setup?.path, found.setup?.botId], ["sign_in", "bot", null]);

  await send("DELETE", "/setup");
  assert.equal(awayStatus(await view()), "off", "the bot is still turning it off");
  state.container.state = "absent";
  assert.equal(awayStatus(await view()), "off");
  state.container.state = "sign_in";
  assert.equal(awayStatus(await view()), "sign_in", "started again");

  // Their own VPN passed while it waited: that is what they use.
  await send("POST", "/check", { path: "vpn" });
  assert.equal(awayStatus(await view()), "works");
});

test("after a pass, a changed address, a lost sign-in and a stopped container each show", async (t) => {
  const { state, access, send, view } = fixture();
  t.after(access.stop);
  Object.assign(state.container, { state: "running", shared: [ROUTE], approved: [ROUTE] });
  await send("POST", "/check", { path: "bot" });
  state.address = "192.168.1.34";
  assert.equal(awayStatus(await view()), "changed");
  state.address = "192.168.1.20";
  state.container.approved = [];
  assert.equal(awayStatus(await view()), "approve");
  Object.assign(state.container, { state: "sign_in", sign_in_url: LINK });
  assert.equal(awayStatus(await view()), "sign_in");
  state.container.state = "stopped";
  assert.equal(awayStatus(await view()), "broken");
  state.container.state = "absent";
  assert.equal(awayStatus(await view()), "off");
  // Not being able to look is not a failure of the VPN.
  state.down = true;
  assert.equal(awayStatus(await view()), "works");
});

test("a VPN of their own isn't tied to one address", async () => {
  const { state, send, view } = fixture();
  await send("POST", "/check", { path: "vpn" });
  state.address = "192.168.1.34";
  assert.equal(awayStatus(await view()), "works");
});

test("the sign-in link leaves only by an admin's own press", async (t) => {
  const { state, access, send } = fixture();
  t.after(access.stop);
  Object.assign(state.container, { state: "sign_in", sign_in_url: LINK, shared: [ROUTE] });
  const saved = await send("PUT", "/setup", { botId: "jo", step: "prepare" });
  assert.ok(!(await saved.text()).includes("secret123"));
  assert.ok(!(await (await send("GET", "")).text()).includes("secret123"));
  assert.ok(state.sent.length > 0 && !JSON.stringify(state.sent).includes("secret123"));
  const go = await send("GET", "/sign-in");
  assert.deepEqual([go.status, go.headers.get("Location"), go.headers.get("Cache-Control")], [302, LINK, "no-store"]);
  assert.equal((await send("GET", "/sign-in", undefined, { "x-agent-bot-id": "jo" })).status, 403);
  for (const other of [null, "https://login.tailscale.com.example.test/a/x", "javascript:alert(1)"]) {
    state.container.sign_in_url = other;
    assert.equal((await send("GET", "/sign-in")).headers.get("Location"), AWAY_PAGE);
  }
});

test("a picked user can set it up by hand but can't open the sign-in page", async () => {
  const { send, view } = fixture("picker");
  const { canManage, canSignIn } = await view();
  assert.deepEqual([canManage, canSignIn], [true, false]);
  assert.equal((await send("PUT", "/setup", { botId: null, step: "share" })).status, 200);
  assert.equal(awayStatus(await view()), "share");
  assert.equal((await send("GET", "/sign-in")).status, 403);
  await send("DELETE", "/setup");
  assert.equal(awayStatus(await view()), "off");
});

test("a bot can't change it, and odd requests are refused", async () => {
  const { send, state } = fixture();
  const bot = { "x-agent-bot-id": "jo" };
  assert.equal((await send("PUT", "/setup", { botId: "jo", step: "prepare" }, bot)).status, 403);
  assert.equal((await send("POST", "/check", { path: "bot" }, bot)).status, 403);
  for (const body of [null, {}, { botId: "jo" }, { step: "prepare" }, { botId: "Not a slug", step: "prepare" }, { botId: null, step: "done" }]) {
    assert.equal((await send("PUT", "/setup", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await send("POST", "/check", { path: "public" })).status, 400);
  assert.equal(state.settings.size, 0);
});

test("a bot can set it up only where a home address can be shared", async () => {
  const { state, view } = fixture();
  assert.equal((await view()).botSetup, true);
  state.address = null;
  assert.equal((await view()).botSetup, false);
  state.address = "192.168.1.20";
  Object.assign(state.container, { system: "mac", computer: "docker-desktop" });
  const mac = await view();
  assert.deepEqual([mac.botSetup, mac.computer], [false, ""]);
});

test("only a home network's own address counts, not the container's", () => {
  const own = { eth0: [{ address: "172.18.0.5", cidr: "172.18.0.5/16", family: "IPv4", netmask: "255.255.0.0", mac: "", internal: false }] };
  for (const [address, found] of [["192.168.1.20", true], ["10.0.2.2", true], ["172.20.1.1", true], ["172.18.0.9", false],
    ["127.0.0.1", false], ["100.64.0.1", false], ["203.0.113.5", false], [null, false]] as const) {
    assert.equal(homeAddress(address, own as never), found ? address : null, String(address));
  }
});
