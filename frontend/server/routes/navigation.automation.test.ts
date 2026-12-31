import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

const saves: string[] = [];
let app: Hono<AppEnv>;

class Unused extends Error {}

before(async () => {
  mock.module("../lib/navigation/store", { namedExports: {
    listNavigationRevisions: async () => [],
    listPages: async () => [{ path: "/tasks", label: "Tasks", description: "" }],
    loadNavigationPayload: async (entity: string) => ({ entity, catalog: [], customDestinations: [], shortcuts: [] }),
    NavigationPermissionError: Unused,
    NavigationRevisionNotFoundError: Unused,
    NavigationVersionConflictError: Unused,
    resetNavigationMenu: async () => { saves.push("reset"); return {}; },
    restoreNavigationRevision: async () => { saves.push("restore"); return {}; },
    saveNavigationFavorites: async () => { saves.push("favorites"); return {}; },
    saveNavigationMenu: async () => { saves.push("menu"); return {}; },
    saveNavigationShortcuts: async () => { saves.push("shortcuts"); return {}; },
  } });
  const { navigationRoutes } = await import("./navigation");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "navigation-test-user", email: null, via: "picker" });
    await next();
  });
  app.route("/", navigationRoutes);
});

test("a bot-driven browser reads navigation but can't save over it (TASK-3314)", async () => {
  const bot = { cookie: "bawthub-automation=1", "content-type": "application/json" };
  const read = await app.request("/api/preferences/navigation", { headers: bot });
  assert.equal(read.status, 200);
  assert.equal((await read.json() as { entity: string }).entity, "navigation-test-user");

  const favorites = await app.request("/api/preferences/navigation/favorites", {
    method: "PUT", headers: bot, body: JSON.stringify({ favorites: [] }),
  });
  assert.equal(favorites.status, 403);
  const reset = await app.request("/api/preferences/navigation/reset", { method: "POST", headers: bot, body: "{}" });
  assert.equal(reset.status, 403);
  assert.deepEqual(saves, []);

  const person = await app.request("/api/preferences/navigation/favorites", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ favorites: [] }),
  });
  assert.equal(person.status, 200);
  assert.deepEqual(saves, ["favorites"]);
});

test("a headless browser without the cookie is still treated as bot-driven (TASK-3314)", async () => {
  const before = saves.length;
  const shortcuts = await app.request("/api/preferences/navigation/shortcuts", {
    method: "PUT",
    headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/149.0.0.0 Safari/537.36" },
    body: JSON.stringify({ shortcuts: [] }),
  });
  assert.equal(shortcuts.status, 403);
  assert.equal(saves.length, before);
});

test("shortcuts still save when one opens a page this install lacks the feature for", async () => {
  const before = saves.length;
  const response = await app.request("/api/preferences/navigation/shortcuts", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ shortcuts: [{ id: "voices", chord: "alt+KeyV", target: { kind: "DESTINATION", destinationKey: "voice.voices" }, enabled: true, source: "USER" }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(saves.length, before + 1);
});

test("the pages are listed by name for a call that opens one (TASK-4746)", async () => {
  const pages = await app.request("/api/preferences/navigation/pages");
  assert.deepEqual(await pages.json(), { pages: [{ path: "/tasks", label: "Tasks", description: "" }] });
});
