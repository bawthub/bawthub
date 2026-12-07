import assert from "node:assert/strict";
import test from "node:test";
import type { ConfigSchemaEntry } from "@/app/tools/api-types";
import type { ResolvedMainMenuEntry } from "@/lib/navigation/types";
import { NAVIGATION_CATALOG } from "@/lib/navigation/catalog";
import { STATIC_SETTINGS_CONTROLS } from "./staticSettingsKeywords";
import { buildSettingsIndex, searchSettings, settingsSections, unindexedSections } from "./settingsSearch";

const link = (label: string, href: string, extra: Record<string, unknown> = {}) =>
  ({ kind: "LINK", id: label, label, description: `${label} page`, href, hidden: false, external: false, children: [], ...extra }) as unknown as ResolvedMainMenuEntry;

const entry = (label: string, help: string, extra: Partial<ConfigSchemaEntry> = {}): ConfigSchemaEntry => ({
  type: "int", applies_to: ["chat"], storage: "runtime_setting", label, help, default: null, legacy_keys: [], ui_widget: "", ...extra,
});

const menu = [
  link("Context", "/settings/context"),
  { kind: "GROUP", id: "g", label: "Ops", children: [link("Automation", "/ops/automation"), link("Hidden", "/x", { hidden: true })] } as unknown as ResolvedMainMenuEntry,
  link("Tuning", "/bots/tuning"),
  link("Appearance", "/settings/appearance"),
];
const schema = {
  history_tokens: entry("Raw history token budget", "Tokens of recent raw conversation"),
  extraction_model: entry("Memory extraction model", "Model for extraction", { ui_widget: "model" }),
  timeout_seconds: entry("Agent turn timeout (s)", "Seconds before an agent turn is cancelled"),
  include_summaries: entry("Include summaries", "request flag", { storage: "request_flag" }),
};

test("sections flatten groups and drop hidden entries", () => {
  assert.deepEqual(settingsSections(menu).map((s) => s.label), ["Context", "Automation", "Tuning", "Appearance"]);
});

test("index routes settings to the page that edits them and skips request flags", () => {
  const index = buildSettingsIndex(settingsSections(menu), schema, [{ key: "example.importance_threshold", description: "Minimum importance" }, { key: "timeout_seconds", description: "dup" }]);
  const byKey = Object.fromEntries(index.filter((e) => e.key).map((e) => [e.key, e]));
  assert.equal(byKey.history_tokens.href, "/settings/context");
  assert.equal(byKey.extraction_model.href, "/ops/automation");
  assert.equal(byKey.timeout_seconds.sectionLabel, "Tuning");
  assert.equal(byKey["example.importance_threshold"].href, "/bots/tuning");
  assert.equal(byKey.include_summaries, undefined);
  assert.equal(index.filter((e) => e.key === "timeout_seconds").length, 1);
});

test("unindexed sections are those with no settings", () => {
  const sections = settingsSections(menu);
  const index = buildSettingsIndex(sections, schema, []);
  assert.deepEqual(unindexedSections(sections, index).map((s) => s.label), ["Appearance"]);
});

test("search requires every term, matches keys and help, ranks label hits first", () => {
  const index = buildSettingsIndex(settingsSections(menu), schema, []);
  assert.deepEqual(searchSettings(index, ""), []);
  assert.deepEqual(searchSettings(index, "history token").map((e) => e.key), ["history_tokens"]);
  assert.deepEqual(searchSettings(index, "timeout seconds").map((e) => e.key), ["timeout_seconds"]);
  assert.equal(searchSettings(index, "cancelled")[0]?.key, "timeout_seconds");
  const model = searchSettings(index, "model");
  assert.equal(model[0]?.key, "extraction_model");
  assert.deepEqual(searchSettings(index, "zzz nothing"), []);
});

test("search matches exact underscore and dotted keys", () => {
  const index = buildSettingsIndex(settingsSections(menu), schema, [{ key: "example.importance_threshold", description: "Minimum importance" }]);
  assert.deepEqual(searchSettings(index, "history_tokens").map((e) => e.key), ["history_tokens"]);
  assert.deepEqual(searchSettings(index, "example.importance_threshold").map((e) => e.key), ["example.importance_threshold"]);
  assert.deepEqual(searchSettings(index, "importance threshold").map((e) => e.key), ["example.importance_threshold"]);
});

test("static page controls are searchable and clear the not-indexed flag", () => {
  const sections = settingsSections(menu);
  const appearance = sections.find((s) => s.label === "Appearance")!;
  const index = buildSettingsIndex(sections, schema, [], {
    [appearance.href]: [{ label: "Bot colors", detail: "Color for each bot" }],
  });
  assert.deepEqual(unindexedSections(sections, index), []);
  const hit = searchSettings(index, "bot colors")[0];
  assert.equal(hit?.label, "Bot colors");
  assert.equal(hit?.href, appearance.href);
  assert.equal(hit?.sectionLabel, "Appearance");
});

test("every static control list targets a real Settings destination", () => {
  for (const href of Object.keys(STATIC_SETTINGS_CONTROLS)) {
    assert.ok(NAVIGATION_CATALOG.some((d) => d.path === href), href);
    assert.ok(STATIC_SETTINGS_CONTROLS[href]!.length > 0, href);
  }
});

test("Guidance, MCP servers and Host access controls are indexed (TASK-2903)", () => {
  for (const href of ["/settings/guidance", "/settings/mcp-servers", "/settings/host-access"]) {
    assert.ok((STATIC_SETTINGS_CONTROLS[href]?.length ?? 0) > 0, href);
  }
});
