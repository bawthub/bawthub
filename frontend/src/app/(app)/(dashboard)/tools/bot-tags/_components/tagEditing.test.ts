import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "@/lib/apiClient";
import { toolsApi } from "@/app/tools/api";
import { formatCapabilities, parseCapabilities, tagPatch } from "./capabilities";
import { instructionLength, loadInstructions } from "./tagInstructions";
import { draftFrom, planTagSave, removeTagEverywhere, runTagSave, slugFromName, type TagPanelBase, type TagRemoveApi, type TagSaveApi, type TagSavePlan } from "./tagPanelState";

const base = { slug: "fixture_tag", name: "Fixture", description: "Does things.", capabilities: ["alpha", "beta"] };

test("capabilities parse from commas or spaces, keep order and drop repeats", () => {
  assert.deepEqual(parseCapabilities(" alpha, beta  gamma,,alpha "), ["alpha", "beta", "gamma"]);
  assert.deepEqual(parseCapabilities("   "), []);
  assert.equal(formatCapabilities(["alpha", "beta"]), "alpha, beta");
  assert.deepEqual(parseCapabilities(formatCapabilities(["alpha", "beta"])), ["alpha", "beta"]);
});

test("an edit patches only what changed, and a new slug is a rename", () => {
  assert.deepEqual(tagPatch(base, { ...base }), {});
  assert.deepEqual(tagPatch(base, { ...base, slug: "fixture_renamed" }), { slug: "fixture_renamed" });
  assert.deepEqual(tagPatch(base, { ...base, capabilities: ["beta", "alpha"] }), { capabilities: ["beta", "alpha"] });
  assert.deepEqual(tagPatch(base, { ...base, capabilities: [] }), { capabilities: [] });
  assert.deepEqual(tagPatch(base, { ...base, name: "Other", description: "" }), { name: "Other", description: "" });
});

test("only a 404 loads as missing instructions; any other failure stays an error", async (t) => {
  const calls: unknown[] = [];
  const fail = (status: number) => t.mock.method(toolsApi, "getPrompt", async (...args: unknown[]) => {
    calls.push(args);
    throw new ApiError(`HTTP ${status}`, status, null);
  });
  fail(404);
  assert.deepEqual(await loadInstructions("role.fixture_tag"), { body: "", missing: true });
  assert.deepEqual(calls[0], ["role.fixture_tag", { exact: true }]);
  t.mock.restoreAll();
  fail(503);
  await assert.rejects(loadInstructions("role.fixture_tag"), (err: unknown) => err instanceof ApiError && err.status === 503);
  t.mock.restoreAll();
  t.mock.method(toolsApi, "getPrompt", async () => ({ body: "saved text" }) as never);
  assert.deepEqual(await loadInstructions("role.fixture_tag"), { body: "saved text", missing: false });
});

test("the counter counts code points, as the server's limit does", () => {
  assert.equal(instructionLength("ab"), 2);
  assert.equal(instructionLength("🙂🙂"), 2);
  assert.equal("🙂🙂".length, 4);
});

const saved: TagPanelBase = { tag: { ...base, prompt_key: "role.fixture_tag" }, instructions: "Be precise.", instructionsMissing: false };

test("an untouched panel has nothing to save", () => {
  const plan = planTagSave(saved, draftFrom(saved));
  assert.equal(plan.dirty, false);
  assert.equal(plan.invalid, "No changes.");
  assert.equal(plan.instructions, null);
  assert.deepEqual(plan.patch, {});
});

test("one Save covers identity and instructions; a new slug is a rename", () => {
  const plan = planTagSave(saved, { ...draftFrom(saved), slug: " Fixture_Renamed ", instructions: "Be brief." });
  assert.deepEqual(plan.patch, { slug: "fixture_renamed" });
  assert.deepEqual(plan.instructions, { action: "save", body: "Be brief." });
  assert.equal(plan.invalid, null);
});

test("blanking saved instructions clears them; blank with none saved writes nothing", () => {
  assert.deepEqual(planTagSave(saved, { ...draftFrom(saved), instructions: "  " }).instructions, { action: "clear" });
  const none: TagPanelBase = { tag: { ...base, prompt_key: null }, instructions: "", instructionsMissing: false };
  assert.equal(planTagSave(none, { ...draftFrom(none), name: "Other" }).instructions, null);
});

test("a missing prompt row is rewritten on Save even when the text is unchanged", () => {
  const missing: TagPanelBase = { ...saved, instructions: "", instructionsMissing: true };
  const plan = planTagSave(missing, { ...draftFrom(missing), instructions: "Restore me." });
  assert.deepEqual(plan.instructions, { action: "save", body: "Restore me." });
});

test("a new tag needs a slug and a name, and is dirty once anything is typed", () => {
  const fresh: TagPanelBase = { tag: null, instructions: "", instructionsMissing: false };
  assert.equal(planTagSave(fresh, draftFrom(fresh)).dirty, false);
  assert.equal(planTagSave(fresh, { ...draftFrom(fresh), name: "Researcher" }).invalid, "Slug is required.");
  const ok = planTagSave(fresh, { ...draftFrom(fresh), slug: "researcher", name: "Researcher", capabilities: "research, summarize" });
  assert.equal(ok.invalid, null);
  assert.deepEqual(ok.identity.capabilities, ["research", "summarize"]);
});

test("instructions over the server limit block Save", () => {
  const plan = planTagSave(saved, { ...draftFrom(saved), instructions: "x".repeat(20_001) });
  assert.equal(plan.invalid, "Instructions are over the limit.");
});

test("a new tag's slug must be one the server accepts", () => {
  const fresh: TagPanelBase = { tag: null, instructions: "", instructionsMissing: false };
  const draft = { ...draftFrom(fresh), name: "Researcher" };
  assert.match(planTagSave(fresh, { ...draft, slug: "my-tag" }).invalid ?? "", /^Slug:/);
  assert.match(planTagSave(fresh, { ...draft, slug: "9lives" }).invalid ?? "", /^Slug:/);
  assert.equal(planTagSave(fresh, { ...draft, slug: "my_tag2" }).invalid, null);
  assert.match(planTagSave(fresh, { ...draft, slug: "ok", capabilities: "x".repeat(65) }).invalid ?? "", /capability/);
});

test("the suggested slug follows the server pattern", () => {
  assert.equal(slugFromName("Code Reviewer"), "code_reviewer");
  assert.equal(slugFromName("  2nd-Opinion! "), "nd_opinion");
  assert.equal(slugFromName("!!!"), "");
  assert.ok(/^[a-z][a-z0-9_]{0,63}$/.test(slugFromName("A".repeat(80))));
});

function recorder(fail?: keyof TagSaveApi) {
  const calls: string[] = [];
  const step = (name: keyof TagSaveApi) => async (...args: unknown[]) => {
    calls.push(`${name}:${JSON.stringify(args[0])}`);
    if (name === fail) throw new Error(`${name} refused`);
  };
  const api: TagSaveApi = { create: step("create"), update: step("update"), saveTools: step("saveTools"), saveInstructions: step("saveInstructions"), clearInstructions: step("clearInstructions") };
  return { api, calls };
}

const renameAndRewrite: TagSavePlan = planTagSave(saved, { ...draftFrom(saved), slug: "fixture_renamed", instructions: "Be brief." });

test("Save writes details first, then instructions on the new slug", async () => {
  const { api, calls } = recorder();
  assert.deepEqual(await runTagSave(saved, renameAndRewrite, api), { ok: true, slug: "fixture_renamed" });
  assert.deepEqual(calls, ['update:"fixture_tag"', 'saveInstructions:"fixture_renamed"']);
});

test("a details failure writes nothing else and keeps the old slug", async () => {
  const { api, calls } = recorder("update");
  const result = await runTagSave(saved, renameAndRewrite, api);
  assert.deepEqual(result, { ok: false, slug: "fixture_tag", failed: "details", detailsSaved: false, error: "update refused" });
  assert.equal(calls.length, 1);
});

test("an instructions failure reports the details as saved, on the new slug", async () => {
  const { api } = recorder("saveInstructions");
  assert.deepEqual(await runTagSave(saved, renameAndRewrite, api),
    { ok: false, slug: "fixture_renamed", failed: "instructions", detailsSaved: true, error: "saveInstructions refused" });
});

test("instructions are saved against the text the dialog opened with, and a newer one is reported", async () => {
  let sent: unknown[] = [];
  const { api } = recorder();
  const refused = new ApiError("Changed", 409, { code: "prompt_changed", current_body: "Theirs.", updated_by: "byte", updated_at: null });
  const result = await runTagSave(saved, renameAndRewrite, { ...api, saveInstructions: async (...args) => { sent = args; throw refused; } });
  assert.deepEqual(sent, ["fixture_renamed", "Be brief.", saved.instructions]);
  assert.deepEqual(result, {
    ok: false, slug: "fixture_renamed", failed: "instructions", detailsSaved: true, newerInstructions: "Theirs.",
    error: "byte saved a newer version, so yours wasn't saved. Your text is still here. Save again to replace theirs.",
  });
});

test("after a partial save, only the failed part is still dirty", () => {
  const draft = { ...draftFrom(saved), slug: "fixture_renamed", instructions: "Be brief." };
  const after: TagPanelBase = { ...saved, tag: { ...saved.tag!, slug: "fixture_renamed" } };
  const plan = planTagSave(after, draft);
  assert.deepEqual(plan.patch, {});
  assert.deepEqual(plan.instructions, { action: "save", body: "Be brief." });
});

test("TASK-4141: ready tools save between details and instructions, as a change rather than a whole list", async () => {
  const base: TagPanelBase = { ...saved, tools: ["alpha_tool", "beta_tool"] };
  const plan = planTagSave(base, { ...draftFrom(base), slug: "fixture_renamed", instructions: "Be brief.", tools: ["beta_tool", "gamma_tool"] });
  assert.deepEqual(plan.tools, { add: ["gamma_tool"], remove: ["alpha_tool"] });
  const ok = recorder();
  await runTagSave(base, plan, ok.api);
  assert.deepEqual(ok.calls, ['update:"fixture_tag"', 'saveTools:"fixture_renamed"', 'saveInstructions:"fixture_renamed"']);
  const refused = recorder("saveTools");
  assert.deepEqual(await runTagSave(base, plan, refused.api),
    { ok: false, slug: "fixture_renamed", failed: "tools", detailsSaved: true, error: "saveTools refused" });
  assert.equal(refused.calls.length, 2); // the instructions wait for the next Save
  // Untouched, or put back as it was, is no change.
  assert.equal(planTagSave(base, draftFrom(base)).dirty, false);
  assert.equal(planTagSave(base, { ...draftFrom(base), tools: ["beta_tool", "alpha_tool"] }).dirty, false);
});

test("a new tag is created before its instructions", async () => {
  const fresh: TagPanelBase = { tag: null, instructions: "", instructionsMissing: false };
  const plan = planTagSave(fresh, { ...draftFrom(fresh), slug: "researcher", name: "Researcher", instructions: "Dig." });
  const { api, calls } = recorder();
  assert.deepEqual(await runTagSave(fresh, plan, api), { ok: true, slug: "researcher" });
  assert.equal(calls[0].startsWith("create:"), true);
  assert.equal(calls[1], 'saveInstructions:"researcher"');
});

// TASK-1525 r1 Blocker: a profile-less unassignment lands, a later write
// fails, and the retry still names that bot. The retry must get through.
test("delete after a partial failure reports what landed, and a retry from stale used_by finishes", async () => {
  const tag = {
    slug: "fixture_tag",
    used_by: [{ bot: "orphan_bot", has_profile: false }, { bot: "profile_bot", has_profile: true }],
  } as Parameters<typeof removeTagEverywhere>[0];
  const assigned = new Set(["orphan_bot", "profile_bot"]);
  let failProfile = true;
  const calls: string[] = [];
  const api: TagRemoveApi = {
    unassignOrphan: async (slug, bot) => {
      calls.push(`orphan:${bot}`);
      if (!assigned.delete(bot)) throw new ApiError("Tag not found", 404, null);
    },
    unassignProfile: async (bot) => {
      calls.push(`profile:${bot}`);
      if (failProfile) throw new ApiError("HTTP 409", 409, null);
      assigned.delete(bot);
    },
    deleteTag: async (slug) => {
      calls.push(`delete:${slug}`);
      if (assigned.size) throw new ApiError("still assigned", 409, null);
    },
  };

  const first = await removeTagEverywhere(tag, api);
  assert.deepEqual(first, { ok: false, unassigned: ["orphan_bot"], error: "HTTP 409" });
  assert.deepEqual([...assigned], ["profile_bot"]);

  failProfile = false;
  const retry = await removeTagEverywhere(tag, api);
  assert.deepEqual(retry, { ok: true, unassigned: ["orphan_bot", "profile_bot"] });
  assert.deepEqual(calls, ["orphan:orphan_bot", "profile:profile_bot", "orphan:orphan_bot", "profile:profile_bot", "delete:fixture_tag"]);
});

test("delete stops on a non-404 orphan failure without deleting the tag", async () => {
  const deleted: string[] = [];
  const result = await removeTagEverywhere(
    { slug: "fixture_tag", used_by: [{ bot: "orphan_bot", has_profile: false }] } as Parameters<typeof removeTagEverywhere>[0],
    {
      unassignOrphan: async () => { throw new ApiError("HTTP 503", 503, null); },
      unassignProfile: async () => undefined,
      deleteTag: async (slug) => { deleted.push(slug); },
    },
  );
  assert.deepEqual(result, { ok: false, unassigned: [], error: "HTTP 503" });
  assert.deepEqual(deleted, []);
});

test("TASK-1971: a color pick patches only color, Auto clears it, and unchanged color is no write", () => {
  const colored: TagPanelBase = { tag: { ...base, prompt_key: null, color: "teal" }, instructions: "", instructionsMissing: false };
  assert.equal(draftFrom(colored).color, "teal");
  assert.equal(planTagSave(colored, draftFrom(colored)).invalid, "No changes.");
  assert.deepEqual(planTagSave(colored, { ...draftFrom(colored), color: "rose" }).patch, { color: "rose" });
  assert.deepEqual(planTagSave(colored, { ...draftFrom(colored), color: "" }).patch, { color: null });
  const auto: TagPanelBase = { tag: { ...base, prompt_key: null }, instructions: "", instructionsMissing: false };
  assert.equal(planTagSave(auto, draftFrom(auto)).dirty, false);  // absent color = Auto, not a change
  const fresh: TagPanelBase = { tag: null, instructions: "", instructionsMissing: false };
  const plan = planTagSave(fresh, { ...draftFrom(fresh), slug: "researcher", name: "Researcher", color: "lime" });
  assert.equal(plan.identity.color, "lime");
});
