// TASK-3195: Tuning v2 shows every setting and where its value comes from.

import assert from "node:assert/strict";
import test from "node:test";
import type { ConfigSchemaEntry } from "@/lib/api-types";
import { applyRecordChange } from "@/app/tools/runtimeSettings";
import {
  buildSettings,
  filterCounts,
  filterSettings,
  formatValue,
  isChanged,
  groupSettings,
  parseEdit,
  rowView,
  visibleSettings,
  type SettingRecord,
} from "./tuningModel";

const entry = (over: Partial<ConfigSchemaEntry>): ConfigSchemaEntry => ({
  type: "json",
  applies_to: [],
  storage: "runtime_setting",
  label: "",
  help: "",
  default: null,
  legacy_keys: [],
  group: "Claude Code agents",
  ...over,
});

const schema: Record<string, ConfigSchemaEntry> = {
  preloaded_things: entry({ label: "Claude Code preloaded things", default: { default: ["tasks_board"] } }),
  history_tokens: entry({ type: "int", applies_to: ["chat", "agent"], label: "Raw history token budget", default: 16000, group: "Conversation & memory" }),
  working_memory_enabled: entry({ type: "bool", applies_to: ["agent"], label: "Working memory", default: true, group: "Conversation & memory" }),
  mcp_always_loaded_tools: entry({ label: "Shared ready tools" }),
  own_ready_tools: entry({ label: "A bot's ready tools" }),
  include_summaries: entry({ type: "bool", storage: "request_flag" }),
};
const groups = ["Conversation & memory", "Claude Code agents", "System & URLs"];
const curated = [{ key: "agent.dispatch_url_override", description: "Dispatch URL", placeholder: '""' }];
const records: SettingRecord[] = [
  { scope_type: "global", scope_id: "*", key: "history_tokens", value: 24000 },
  { scope_type: "bot", scope_id: "dash", key: "working_memory_enabled", value: false },
  { scope_type: "bot", scope_id: "scout", key: "working_memory_enabled", value: false },
  { scope_type: "bot", scope_id: "dash", key: "own_ready_tools", value: { add: ["web_search"], off: [] } },
];
const settings = buildSettings(records, schema, curated, groups);
const get = (key: string) => settings.find((s) => s.key === key)!;

test("every runtime setting shows in group order; request flags and the ready-tool lists don't", () => {
  assert.deepEqual(settings.map((s) => s.key), [
    "history_tokens", "working_memory_enabled", "preloaded_things", "agent.dispatch_url_override",
  ]);
  assert.deepEqual(groupSettings(settings).map((g) => g.group), groups);
});

test("all-bots view: default, changed, and bot overrides", () => {
  assert.deepEqual(rowView(get("preloaded_things"), null), { source: "default", value: { default: ["tasks_board"] } });
  assert.deepEqual(rowView(get("history_tokens"), null), { source: "changed", value: 24000 });
  assert.deepEqual(get("working_memory_enabled").overrides.map((o) => o.bot), ["dash", "scout"]);
});

test("a bot's view: its own value, inherited, or default; global-only hidden", () => {
  assert.deepEqual(rowView(get("working_memory_enabled"), "dash"), { source: "own", value: false });
  assert.deepEqual(rowView(get("history_tokens"), "dash"), { source: "inherited", value: 24000 });
  assert.equal(rowView(get("working_memory_enabled"), "nova").source, "default");
  assert.deepEqual(visibleSettings(settings, "dash").map((s) => s.key), ["history_tokens", "working_memory_enabled"]);
});

test("filters and counts", () => {
  assert.deepEqual(filterCounts(settings, null), { all: 4, changed: 1, overrides: 1 });
  assert.deepEqual(filterCounts(visibleSettings(settings, "nova"), "nova"), { all: 2, changed: 1, overrides: 0 });
  assert.deepEqual(filterSettings(settings, null, "all", "preloaded").map((s) => s.key), ["preloaded_things"]);
  assert.deepEqual(filterSettings(settings, null, "all", "preloaded_th").map((s) => s.key), ["preloaded_things"]);
  assert.deepEqual(filterSettings(settings, null, "overrides", "").map((s) => s.key), ["working_memory_enabled"]);
});

test("saving and removing update the cached records", () => {
  const saved = applyRecordChange(records, { scope_type: "global", scope_id: "*", key: "history_tokens", value: 8000 });
  assert.equal(buildSettings(saved, schema, curated, groups).find((s) => s.key === "history_tokens")!.global!.value, 8000);
  const removed = applyRecordChange(records, { scope_type: "bot", scope_id: "dash", key: "working_memory_enabled", removed: true });
  assert.equal(removed.length, 3);
});

test("editing parses by kind", () => {
  assert.deepEqual(parseEdit("number", "12"), { ok: true, value: 12 });
  assert.equal(parseEdit("number", "x").ok, false);
  assert.equal(parseEdit("json", '{"a":1,}').ok, false);
  assert.deepEqual(parseEdit("list", ["a"]), { ok: true, value: ["a"] });
  assert.equal(formatValue(false, "bool"), "Off");
  assert.equal(formatValue(["a", "b"], "list"), "a, b");
});

test("a saved value equal to its default is not counted as changed", () => {
  const same = applyRecordChange(records, { scope_type: "global", scope_id: "*", key: "history_tokens", value: schema.history_tokens!.default });
  const s = buildSettings(same, schema, curated, groups).find((x) => x.key === "history_tokens")!;
  assert.equal(isChanged(s), false);
  assert.equal(rowView(s, null).source, "default");
});

test("lists and list maps show as a summary", () => {
  assert.equal(formatValue(["a", "b", "c", "d", "e"], "list"), "a, b, c +2 more");
  assert.equal(formatValue({ default: ["a", "b"], coder: ["c"] }, "json"), "default: 2 items · coder: 1 item");
});

test("choice keys read as plain labels", async () => {
  const { choiceLabel, formatValue } = await import("./tuningModel");
  assert.equal(choiceLabel("reset_retain_history"), "Reset retain history");
  assert.equal(choiceLabel("http://x_y"), "http://x_y");
  assert.equal(formatValue("gpt_4o", "string" as never), "Gpt 4o");
  assert.equal(formatValue("plain", "string" as never), "plain");
});
