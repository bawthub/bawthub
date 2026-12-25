import assert from "node:assert/strict";
import test from "node:test";
import { buildProductDefaults, renderProductDefaults } from "../../scripts/sync-product-defaults";
import { PRODUCT_DEFAULTS, SYNCED_ACCOUNT_PREFERENCE_KEYS, SYNCED_GLOBAL_PREFERENCE_KEYS } from "@/lib/productDefaults";

test("synced keys come from the snapshot; unknown and unsaved keys do not (TASK-2936)", () => {
  const next = buildProductDefaults({
    account: { "chat-tool-wrap": "false", "bawthub-selected-bot": "\"sample\"", "chat-show-timeline": "not json" },
    global: { "tool-header-outline": "false" },
  });
  assert.equal(next.accountPreferences["chat-tool-wrap"], false);
  assert.equal(next.accountPreferences["bawthub-selected-bot"], undefined);
  assert.equal(next.accountPreferences["chat-show-timeline"], PRODUCT_DEFAULTS.accountPreferences["chat-show-timeline"]);
  assert.equal(next.globalPreferences["tool-header-outline"], false);
  assert.deepEqual(next.menus, PRODUCT_DEFAULTS.menus);
  assert.deepEqual(next.favorites, PRODUCT_DEFAULTS.favorites);
});

test("menus and favorites are never copied from the reference install (TASK-3985)", async () => {
  const next = buildProductDefaults({
    favorites: "[]", menus: { home: { items: [{ id: "h", destinationKey: "tasks" }] } },
  } as Parameters<typeof buildProductDefaults>[0]);
  assert.deepEqual(next.menus, PRODUCT_DEFAULTS.menus);
  assert.deepEqual(next.favorites, PRODUCT_DEFAULTS.favorites);
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(new URL("../../scripts/product-defaults-snapshot.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /NavConfig|NavMenuItem|nav_favorites/);
});

test("a value of the wrong shape keeps the current default", () => {
  const next = buildProductDefaults({
    account: { "chat-tool-wrap": "\"yes\"", "chat-action-tile-order-v2": JSON.stringify(["new-chat", "has space"]) },
  });
  assert.equal(next.accountPreferences["chat-tool-wrap"], PRODUCT_DEFAULTS.accountPreferences["chat-tool-wrap"]);
  assert.deepEqual(next.accountPreferences["chat-action-tile-order-v2"], PRODUCT_DEFAULTS.accountPreferences["chat-action-tile-order-v2"]);
});

test("the snapshot query reads exactly the synced preference keys", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(new URL("../../scripts/product-defaults-snapshot.sql", import.meta.url), "utf8");
  const quoted = new Set([...sql.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]));
  for (const key of [...SYNCED_ACCOUNT_PREFERENCE_KEYS, ...SYNCED_GLOBAL_PREFERENCE_KEYS]) assert.ok(quoted.has(key), key);
  const listed = [...quoted].filter((key) => key.startsWith("chat-") || key.startsWith("tool-"));
  assert.deepEqual(listed.sort(), [...SYNCED_ACCOUNT_PREFERENCE_KEYS, ...SYNCED_GLOBAL_PREFERENCE_KEYS].sort());
});

test("rendering the shipped defaults reproduces the generated file", async () => {
  const { readFile } = await import("node:fs/promises");
  const shipped = await readFile(new URL("../../src/lib/productDefaults.generated.ts", import.meta.url), "utf8");
  assert.equal(renderProductDefaults(PRODUCT_DEFAULTS), shipped);
});
