import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

// TASK-1999: tool chip colors persist as one instance-wide JSON preference.
type Row = { entityId: string; key: string; value: string };
const rows: Row[] = [];
let app: Hono<AppEnv>;
const URL = "/api/preferences/tool-chip-colors";

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    userPreference: {
      findUnique: async ({ where }: { where: { entityId_key: { entityId: string; key: string } } }) =>
        rows.find(row => row.entityId === where.entityId_key.entityId && row.key === where.entityId_key.key) ?? null,
      upsert: async ({ create, update }: { create: Row; update: { value: string } }) => {
        const row = rows.find(row => row.entityId === create.entityId && row.key === create.key);
        if (row) Object.assign(row, update);
        else rows.push({ ...create });
        return row ?? create;
      },
    },
  } } });
  const { preferenceRoutes } = await import("./preferences");
  app = new Hono<AppEnv>();
  app.route("/", preferenceRoutes);
});

const put = (body: unknown) => app.request(URL, {
  method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("GET with nothing saved returns the initial set; a saved {} still means registry defaults", async () => {
  const { INITIAL_TOOL_CHIP_COLORS } = await import("@/lib/toolChipColors");
  const res = await app.request(URL);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { colors: INITIAL_TOOL_CHIP_COLORS, outline: true });
  assert.equal(rows.length, 0);
});

test("PUT saves exact colors globally, normalized, and GET returns them", async () => {
  rows.push({ entityId: "_global", key: "tool-chip-colors", value: "{}" });
  const res = await put({ colors: {
    tasks: { text: "#A3C2FF", bg: "0, 0, 64" }, shell: { text: "16, 185, 129" }, read: { bg: "rgb(1,2,3)" },
    // The original text-only string form is still accepted.
    ops: "#FDA4AF",
  } });
  assert.equal(res.status, 200);
  const expected = { tasks: { text: "#a3c2ff", bg: "#000040" }, shell: { text: "#10b981" }, read: { bg: "#010203" }, ops: { text: "#fda4af" } };
  assert.deepEqual(await res.json(), { colors: expected });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entityId, "_global");
  assert.equal(rows[0].key, "tool-chip-colors");
  assert.deepEqual(await (await app.request(URL)).json(), { colors: expected, outline: true });
});

test("PUT changes only the families it names; null puts one back to its default", async () => {
  await put({ colors: { shell: null, read: null, tasks: { text: "#112233" }, ops: null } });
  // Another window, which never saw the edit above, sets one of its own.
  await put({ colors: { ops: { bg: "#445566" } } });
  assert.deepEqual(await (await app.request(URL)).json(), { colors: { tasks: { text: "#112233" }, ops: { bg: "#445566" } }, outline: true });
  await put({ colors: { tasks: null, ops: null } });
  assert.deepEqual(await (await app.request(URL)).json(), { colors: {}, outline: true });
});

test("PUT rejects unknown families, invalid colors and malformed bodies without saving", async () => {
  await put({ colors: { tasks: { text: "#123456" } } });
  for (const body of [{ colors: { nope: "#123456" } }, { colors: { nope: null } }, { colors: { tasks: "#12345" } }, { colors: { tasks: "300, 0, 0" } },
    { colors: { tasks: { text: "#123456", bg: "#12" } } }, { colors: { tasks: { fill: "#123456" } } }, { colors: { tasks: {} } },
    { colors: { tasks: { bg: 5 } } }, { colors: [] }, { colors: null }, {}, null]) {
    const res = await put(body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await (await app.request(URL)).json(), { colors: { tasks: { text: "#123456" } }, outline: true });
});

test("a corrupt stored value reads as defaults, not an error", async () => {
  rows[0].value = "{not json";
  assert.deepEqual(await (await app.request(URL)).json(), { colors: {}, outline: true });
  rows[0].value = JSON.stringify({ tasks: "#abcdef", bogus: "#000000", ops: 7, read: { bg: "nope" } });
  assert.deepEqual(await (await app.request(URL)).json(), { colors: { tasks: { text: "#abcdef" } }, outline: true });
});

test("the header outline comes with the colors, on until saved off", async () => {
  const save = (enabled: boolean) => app.request("/api/preferences/tool-header-outline", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
  });
  const outline = async () => (await (await app.request(URL)).json() as { outline: boolean }).outline;
  assert.equal(await outline(), true);
  assert.equal((await save(false)).status, 200);
  assert.equal(await outline(), false);
  await save(true);
  assert.equal(await outline(), true);
});
