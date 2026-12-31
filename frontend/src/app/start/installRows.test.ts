import assert from "node:assert/strict";
import { test } from "node:test";
import { hardwareRows, jobsRow, modelUse, searchRow, signInRow, voiceRow } from "./installRows";

const plan = modelUse({ display_name: "Sample Model", access_path_key: "claude-code", access_vendor: "anthropic", auth_mechanism: "oauth", engine_kind: null } as never);
const key = modelUse({ display_name: "Sample Model", access_path_key: "openai-api", access_vendor: "openai", auth_mechanism: "api_key", engine_kind: null } as never);
const local = modelUse({ display_name: "Small Model", access_path_key: "ollama", access_vendor: "local", auth_mechanism: "none", engine_kind: "ollama" } as never);

test("the model row says what an answer costs", () => {
  assert.equal(plan.paid, "your Claude plan");
  assert.match(key.paid ?? "", /account$/);
  assert.equal(local.paid, null);
  assert.equal(local.row.detail, "Free to use, through Ollama");
});

test("a report's cost names what pays for it", () => {
  const by = (access_vendor: string, access_path_key: string, engine_kind: string | null = null) =>
    modelUse({ display_name: "Sample Model", access_path_key, access_vendor, auth_mechanism: "api_key", engine_kind } as never).report;
  assert.equal(plan.report, "Each report is one short request on your Claude plan.");
  assert.equal(key.report, "Each report is one short request, billed to your OpenAI account.");
  assert.equal(by("openrouter", "openrouter"), "Each report is one short request, paid from your OpenRouter credit.");
  assert.equal(by("kimi", "kimi-coding"), "Each report is one short request on your Kimi For Coding plan.");
  assert.equal(local.report, "Reports run on this computer, so they cost nothing.");
  assert.equal(by("local", "llama-server"), "Reports run on your own hardware, so they cost nothing.");
});

test("hardware rows show only what the installer read", () => {
  assert.deepEqual(hardwareRows({}, plan), []);
  const rows = hardwareRows({ system: "Linux", memory_gb: 32, disk_free_gb: 200, graphics: "Sample Card", graphics_memory_gb: 12, graphics_usable: true }, plan);
  assert.deepEqual(rows.map((row) => row.value), ["Linux, 32 GB memory", "Sample Card, 12 GB"]);
  assert.match(rows[1].detail ?? "", /without using your Claude plan/);
  // A card Docker can't reach is no use to a bot.
  assert.equal(hardwareRows({ system: "Linux", graphics: "Sample Card" }, plan)[1].value, "None that BawtHub can use");
});

test("a row that isn't known yet isn't shown", () => {
  assert.equal(voiceRow(undefined), null);
  assert.equal(searchRow(undefined), null);
  assert.equal(signInRow(null), null);
  assert.equal(searchRow(null)?.value, "Off");
  assert.equal(searchRow("duckduckgo")?.detail, "No key needed");
});

test("an Ollama Cloud model isn't called free or on this computer", () => {
  const cloud = modelUse({ display_name: "Big Model", model_key: "big", upstream_model_id: "big:cloud", access_path_key: "ollama", access_vendor: "local", auth_mechanism: "none", engine_kind: "ollama" });
  assert.equal(cloud.local, false);
  assert.deepEqual(cloud.row, { name: "Model", value: "Big Model, on your Ollama account", detail: "Runs on Ollama Cloud" });
  assert.equal(cloud.report, "Each report is one short request on your Ollama account.");
});

test("the background jobs row names the real model and how it is reached, or offers to add one", () => {
  const on = (route: object) => jobsRow({ state: "ready", stale: false, ref: "small", endpoint: { display_name: "Small Model", ...route } as never }, true)?.value;
  assert.equal(on({ access_path_key: "openrouter", access_vendor: "openrouter", auth_mechanism: "api-key", engine_kind: null }), "On, using Small Model through your OpenRouter key");
  assert.equal(on({ access_path_key: "ollama", access_vendor: "local", auth_mechanism: "none", engine_kind: "ollama" }), "On, using Small Model on this computer");
  const off = { state: "ready", stale: false, ref: "", endpoint: undefined } as const;
  assert.equal(jobsRow(off, true)?.value, "Off");
  assert.equal(jobsRow(off, true)?.link?.href, "/settings/models");
  assert.equal(jobsRow(off, false)?.link, undefined, "only an admin can add one");
  assert.match(jobsRow({ ...off, ref: "gone@openrouter" }, true)?.detail ?? "", /isn’t available/);
  assert.equal(jobsRow({ ...off, state: "loading" }, true), null);
  assert.equal(jobsRow({ ...off, stale: true }, true), null, "a failed refresh never says Off");
});
