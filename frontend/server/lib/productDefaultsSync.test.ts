import assert from "node:assert/strict";
import test from "node:test";
import { buildProductDefaults, renderProductDefaults } from "../../scripts/sync-product-defaults";
import { PRODUCT_DEFAULTS, SYNCED_ACCOUNT_PREFERENCE_KEYS, SYNCED_GLOBAL_PREFERENCE_KEYS } from "@/lib/productDefaults";

// Fixed "current defaults" for the build tests, so they don't break whenever
// the reference install's live favorites or menus change the generated file.
const CURRENT = {
  ...PRODUCT_DEFAULTS,
  favorites: [{ id: "fav-all", target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?updated=all" } }],
  menus: {
    ...PRODUCT_DEFAULTS.menus,
    main: { items: [{ id: "main-avatar", target: { kind: "DESTINATION", destinationKey: "avatar" }, label: "Avatar", activePath: "/avatar" }] },
  },
} as unknown as typeof PRODUCT_DEFAULTS;

test("synced keys come from the snapshot; unknown and unsaved keys do not (TASK-2936)", () => {
  const next = buildProductDefaults({
    account: { "chat-tool-wrap": "false", "bawthub-selected-bot": "\"sample\"", "chat-show-timeline": "not json" },
    global: { "tool-header-outline": "false" },
  }, CURRENT);
  assert.equal(next.accountPreferences["chat-tool-wrap"], false);
  assert.equal(next.accountPreferences["bawthub-selected-bot"], undefined);
  assert.equal(next.accountPreferences["chat-show-timeline"], CURRENT.accountPreferences["chat-show-timeline"]);
  assert.equal(next.globalPreferences["tool-header-outline"], false);
  assert.deepEqual(next.menus, CURRENT.menus);
  assert.deepEqual(next.favorites, CURRENT.favorites);
});

test("personal favorites and menu links stay out of the defaults", () => {
  const next = buildProductDefaults({
    favorites: JSON.stringify([
      { id: "fav-board", target: { kind: "DESTINATION", destinationKey: "tasks.board" } },
      { id: "fav-bot", target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: "sample" } } },
    ]),
    menus: {
      tools: {
        seenKeys: [],
        items: [
          { id: "t-board", menuKey: "tools", parentId: null, kind: "DESTINATION", destinationKey: "tasks.board", sortOrder: 0 },
          { id: "t-custom", menuKey: "tools", parentId: null, kind: "CUSTOM", customId: "c1", sortOrder: 1 },
        ],
      },
    },
  }, CURRENT);
  assert.deepEqual(next.favorites.map((favorite) => favorite.id), ["fav-board"]);
  assert.ok(next.menus.tools.items.some((item) => item.id === "t-board"));
  assert.ok(next.menus.tools.items.every((item) => item.target.kind === "DESTINATION" && !item.target.params));
});

test("only approved fields leave the reference install; values must have the right shape", () => {
  const next = buildProductDefaults({
    account: { "chat-tool-wrap": "\"yes\"", "chat-action-tile-order-v2": JSON.stringify(["new-chat", "has space"]) },
    favorites: JSON.stringify([{
      id: "fav-board", label: "private.example.test",
      target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?q=private.example.test", hash: "#private" },
    }, {
      id: "fav-all", target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?updated=all" },
    }, {
      id: "fav-project", target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?q=private-project-name" },
    }]),
    menus: {
      main: {
        seenKeys: [],
        items: [{
          id: "m-tasks", menuKey: "main", parentId: null, kind: "DESTINATION", destinationKey: "tasks",
          label: "see https://private.example.test", activePath: "/x?token=1", layout: { shortcutId: "not-a-child" }, sortOrder: 0,
        }, {
          id: "m-project", menuKey: "main", parentId: null, kind: "DESTINATION", destinationKey: "repos",
          label: "Private Project Name", activePath: "/private/project-name", sortOrder: 1,
        }, {
          id: "m-avatar", menuKey: "main", parentId: null, kind: "DESTINATION", destinationKey: "avatar",
          label: "Avatar", activePath: "/avatar", sortOrder: 2,
        }],
      },
    },
  }, CURRENT);
  assert.equal(next.accountPreferences["chat-tool-wrap"], CURRENT.accountPreferences["chat-tool-wrap"]);
  assert.deepEqual(next.accountPreferences["chat-action-tile-order-v2"], CURRENT.accountPreferences["chat-action-tile-order-v2"]);
  assert.deepEqual(next.favorites, [
    { id: "fav-board", target: { kind: "DESTINATION", destinationKey: "tasks.board" } },
    { id: "fav-all", target: { kind: "DESTINATION", destinationKey: "tasks.board", search: "?updated=all" } },
    { id: "fav-project", target: { kind: "DESTINATION", destinationKey: "tasks.board" } },
  ]);
  const tasks = next.menus.main.items.find((item) => item.id === "m-tasks") as unknown as Record<string, unknown>;
  assert.equal(tasks.label, undefined);
  assert.equal(tasks.activePath, undefined);
  assert.equal(tasks.shortcutId, undefined);
  const project = next.menus.main.items.find((item) => item.id === "m-project") as unknown as Record<string, unknown>;
  assert.equal(project.label, undefined);
  assert.equal(project.activePath, undefined);
  const avatar = next.menus.main.items.find((item) => item.id === "m-avatar") as unknown as Record<string, unknown>;
  assert.equal(avatar.label, "Avatar");
  assert.equal(avatar.activePath, "/avatar");
  assert.doesNotMatch(renderProductDefaults(next), /private/i);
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
