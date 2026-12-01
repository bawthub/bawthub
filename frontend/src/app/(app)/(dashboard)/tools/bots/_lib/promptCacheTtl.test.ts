import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  TTL_INHERIT,
  TTL_STORED,
  describeEffectivePromptCacheTtl,
  normalizePromptCacheTtl,
  resolvePromptCacheTtl,
  storedRow,
  ttlFromSelect,
  ttlSelectValue,
} from "./promptCacheTtl";
import { toForm } from "./botForm";
import type { BotProfileDetail } from "@/app/tools/api";

const row = (value: unknown) => ({ value });

test("TASK-1636: normalize accepts only the bridge allowlist", () => {
  assert.equal(normalizePromptCacheTtl("5m"), "5m");
  assert.equal(normalizePromptCacheTtl(" 1H "), "1h");
  for (const bad of ["", "10m", "auto", null, undefined, 5, true]) {
    assert.equal(normalizePromptCacheTtl(bad), null, String(bad));
  }
});

test("TASK-1636: bot override beats global, global beats the CLI default", () => {
  assert.deepEqual(resolvePromptCacheTtl(row("1h"), row("5m")), { value: "1h", source: "bot" });
  assert.deepEqual(resolvePromptCacheTtl(null, row("5m")), { value: "5m", source: "global" });
  assert.deepEqual(resolvePromptCacheTtl(null, null), { value: null, source: "default" });
});

test("TASK-1636: any present bot row shadows global, like RuntimeSettingsResolver", () => {
  for (const v of ["10m", null, ""]) {
    const e = resolvePromptCacheTtl(row(v), row("5m"));
    assert.equal(e.value, null, JSON.stringify(v));
    assert.equal(e.source, "bot");
    assert.match(describeEffectivePromptCacheTtl(e), /Claude Code default.*this bot/);
  }
  assert.deepEqual(resolvePromptCacheTtl(null, row(null)), { value: null, source: "global", invalid: "null" });
});

test("TASK-1636: effective copy names the source", () => {
  assert.match(describeEffectivePromptCacheTtl({ value: "1h", source: "bot" }), /1h.*override/);
  assert.match(describeEffectivePromptCacheTtl({ value: "5m", source: "global" }), /5m.*global/);
  assert.match(describeEffectivePromptCacheTtl({ value: null, source: "default" }), /Claude Code default/);
});

test("TASK-1636: storedRow keeps presence for a null value", () => {
  assert.deepEqual(storedRow([{ key: "prompt_cache_ttl", value: null }], "prompt_cache_ttl"), { value: null });
  assert.equal(storedRow([], "prompt_cache_ttl"), null);
});

test("TASK-2092: toForm overrides session continuity only when the bot has its own row", () => {
  const profile = { slug: "fixture", name: "Fixture" } as unknown as BotProfileDetail;
  assert.equal(toForm(profile, "", []).history_scope_override, false);
  assert.equal(toForm(profile, "", [{ key: "history_scope", value: "none" }]).history_scope_override, true);
  assert.equal(toForm(profile, "", [{ key: "session_memory_continuity", value: false }]).history_scope_override, true);
});

test("TASK-1636: toForm keeps present 10m, null and empty rows, so Save doesn't delete them", () => {
  const profile = { slug: "b", name: "B", agent_backend_config: {} } as unknown as BotProfileDetail;
  for (const v of ["10m", null, ""]) {
    assert.deepEqual(toForm(profile, "", [{ key: "prompt_cache_ttl", value: v }]).agent_prompt_cache_ttl, { value: v });
  }
  assert.equal(toForm(profile, "", []).agent_prompt_cache_ttl, null);
});

test("TASK-1636: Select mapping never treats a stored value as Inherit", () => {
  assert.equal(ttlSelectValue(null), TTL_INHERIT);
  assert.equal(ttlSelectValue(row("5m")), "5m");
  for (const v of ["", null, "10m"]) assert.equal(ttlSelectValue(row(v)), TTL_STORED);
  const stored = row("");
  assert.equal(ttlFromSelect(TTL_STORED, stored), stored);
  assert.equal(ttlFromSelect(TTL_INHERIT, stored), null);
  assert.deepEqual(ttlFromSelect("1h", stored), row("1h"));
});
