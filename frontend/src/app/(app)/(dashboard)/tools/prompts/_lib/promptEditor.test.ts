import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { PromptRecord } from "@/app/tools/api";
import {
  createEditorState,
  matchesPrompt,
  parseDelimitedList,
  parseMetadataInput,
  parseVariablesInput,
  promptSourceLabel,
  promptSyncClass,
  promptSyncLocked,
  sortPrompts,
} from "./promptEditor";

const prompt = (overrides: Partial<PromptRecord>): PromptRecord =>
  ({ key: "k", title: "", category: "", source: "code_default", body: "", ...overrides }) as PromptRecord;

test("sortPrompts orders by category, title, key without mutating input", () => {
  const items = [
    prompt({ key: "b", category: "z" }),
    prompt({ key: "a", category: "a", title: "T" }),
    prompt({ key: "c", category: "a", title: "S" }),
  ];
  assert.deepEqual(sortPrompts(items).map((item) => item.key), ["c", "a", "b"]);
  assert.deepEqual(items.map((item) => item.key), ["b", "a", "c"]);
});

test("createEditorState maps defaults and metadata", () => {
  const blank = createEditorState(prompt({}));
  assert.equal(blank.format, "plain_text");
  assert.equal(blank.metadataText, "{}");
  assert.equal(blank.requiredVarsText, "");
  const full = createEditorState(
    prompt({ required_vars: ["a", "b"], metadata: { x: 1 }, format: "json_instruction" }),
  );
  assert.equal(full.requiredVarsText, "a, b");
  assert.equal(full.metadataText, JSON.stringify({ x: 1 }, null, 2));
  assert.equal(full.changeNote, "");
});

test("parseDelimitedList splits commas and newlines", () => {
  assert.deepEqual(parseDelimitedList(" a, b\n\nc ,"), ["a", "b", "c"]);
});

test("parseMetadataInput accepts objects only", () => {
  assert.deepEqual(parseMetadataInput("  {} "), { metadata: null, error: null });
  assert.deepEqual(parseMetadataInput('{"a":1}'), { metadata: { a: 1 }, error: null });
  assert.equal(parseMetadataInput("[1]").error, "Metadata must be a JSON object.");
  assert.equal(parseMetadataInput("{").error, "Metadata must be valid JSON.");
});

test("parseVariablesInput stringifies values", () => {
  assert.deepEqual(parseVariablesInput(""), { variables: undefined, error: null });
  assert.deepEqual(parseVariablesInput('{"s":"x","n":2,"b":true,"z":null,"o":{"k":1}}').variables, {
    s: "x",
    n: "2",
    b: "true",
    z: "",
    o: JSON.stringify({ k: 1 }, null, 2),
  });
  assert.equal(parseVariablesInput("[]").error, "Preview variables must be a JSON object.");
  assert.equal(parseVariablesInput("{").error, "Preview variables must be valid JSON.");
});

test("matchesPrompt searches key, title, category and source", () => {
  const item = prompt({ key: "memory.extract", title: "Extract", category: "Memory" });
  assert.equal(matchesPrompt(item, ""), true);
  assert.equal(matchesPrompt(item, "memory"), true);
  assert.equal(matchesPrompt(item, "code_default"), true);
  assert.equal(matchesPrompt(item, "nope"), false);
});

test("retired prompts are flagged and point at their replacement", async () => {
  const { isRetiredPrompt, retiredPromptMessage } = await import("./promptEditor");
  const retired = prompt({ key: "memory.extraction.fact" });
  retired.deprecated = true;
  retired.replaced_by = "memory.extraction.fact.sourced";
  assert.equal(isRetiredPrompt(retired), true);
  assert.equal(isRetiredPrompt(prompt({ key: "live" })), false);
  assert.equal(isRetiredPrompt(null), false);
  assert.equal(
    retiredPromptMessage(retired),
    "Retired and no longer used. Edit memory.extraction.fact.sourced instead.",
  );
  assert.equal(retiredPromptMessage({ replaced_by: null }), "Retired and no longer used.");
});

test("private categories cannot become portable through explicit metadata", () => {
  assert.equal(promptSyncClass('{"sync":"product"}', "persona"), "install");
  assert.equal(promptSyncClass('{"sync":"product"}', "INSTALL"), "install");
});

// TASK-2228: mirrors prompt_sync.classify's key and scope exclusions too.
test("persona.* keys and non-global scopes are install-only whatever the metadata", () => {
  assert.equal(promptSyncClass('{"sync":"product"}', "agents", "Persona.vex"), "install");
  assert.equal(promptSyncClass('{"sync":"product"}', "agents", "agents.global_prompt", false), "install");
  assert.equal(promptSyncClass("{}", "agents", "agents.global_prompt"), "product");
  assert.equal(promptSyncLocked("agents", "persona.nova"), true);
  assert.equal(promptSyncLocked("agents", "agents.global_prompt"), false);
});

test("provenance distinguishes managed DB defaults from tenant overrides without guessing for old servers", () => {
  assert.equal(promptSourceLabel(prompt({ source: "db_override", provenance: "product_default" })), "Product default");
  assert.equal(promptSourceLabel(prompt({ provenance: "tenant_override" })), "Tenant override");
  assert.equal(promptSourceLabel(prompt({ source: "db_override" })), "Stored prompt");
  assert.equal(promptSourceLabel(prompt({ source: "code_default" })), "Product default");
});

test("prompt sync class defaults to product; explicit class applies to public categories", async () => {
  const { promptSyncClass, withPromptSyncClass } = await import("./promptEditor");
  assert.equal(promptSyncClass("{}", "agents"), "product");
  assert.equal(promptSyncClass("{}", "persona"), "install");
  assert.equal(promptSyncClass('{"sync":"install"}', "agents"), "install");
  const next = withPromptSyncClass('{"default_sha256":"abc"}', "install");
  assert.deepEqual(JSON.parse(next ?? ""), { default_sha256: "abc", sync: "install" });
  assert.equal(withPromptSyncClass("{bad", "product"), null);
});

test("TASK-2227: new prompt refuses an existing key instead of upserting over it", async () => {
  const { newPromptKeyError } = await import("./promptEditor");
  const prompts = [{ key: "chat.system" }, { key: "memory.extract" }];
  assert.match(newPromptKeyError("chat.system", prompts) ?? "", /already exists/);
  assert.equal(newPromptKeyError("chat.new", prompts), null);
  assert.equal(newPromptKeyError("", prompts), "Key is required.");
  assert.notEqual(newPromptKeyError("chat.new", null), null);
});
