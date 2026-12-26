import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { TagUsedBy } from "../(app)/(dashboard)/tools/bot-tags/_components/TagUsedBy";
import {
  INACTIVE_CONSEQUENCE,
  assignableBots,
  botSettingsHref,
  confirmCopy,
  needsConfirm,
  protectsRetainedData,
  RETAINED_PRIVACY_NOTE,
  TAG_WRITE_ATTEMPTS,
  setBotTagAssignment,
  tagSetChanged,
  type TagAssignmentApi,
} from "./botTagAssignment";
import type { BotTag } from "@/lib/api-types";
import { ApiError } from "@/lib/apiClient";
import type { BotRecord } from "@/lib/useBots";

// Fixture bots only; no real bot's tags are read or written.
const bot = (slug: string, name: string): BotRecord => ({ slug, name, color: null, avatar: null } as unknown as BotRecord);
const alpha = bot("fixture-alpha", "Alpha");
const beta = bot("fixture beta/1", "Beta");
const gamma = bot("fixture-gamma", "Gamma");

const tag = (over: Partial<BotTag>): BotTag => ({
  slug: "reviewer", name: "Reviewer", description: "Reviews code.", kind: "role",
  capabilities: [], system: false, used_by: [], ...over,
});

function mockApi(tags: string[] | null) {
  const calls: Array<{ slug: string; payload: { tags: string[]; expected_tags: string[]; updated_by?: string } }> = [];
  const api: TagAssignmentApi = {
    getBotProfile: async () => ({ tags }),
    patchBotProfile: async (slug, payload) => { calls.push({ slug, payload }); return { tags: payload.tags }; },
  };
  return { api, calls };
}

test("bot chip href opens the bot's settings with an encoded slug", () => {
  assert.equal(botSettingsHref("fixture-alpha"), "/bots?bot=fixture-alpha");
  assert.equal(botSettingsHref("fixture beta/1"), "/bots?bot=fixture%20beta%2F1");
});

test("Add bot offers only bots that don't carry the tag", () => {
  const uses = [{ bot: "fixture-alpha", has_profile: true }, { bot: "gone", has_profile: false }];
  assert.deepEqual(assignableBots([alpha, beta, gamma], uses).map((b) => b.slug), ["fixture beta/1", "fixture-gamma"]);
});

test("add and remove go through patchBotProfile with the bot's full current tag set", async () => {
  const add = mockApi(["private", "reviewer"]);
  await setBotTagAssignment(add.api, { bot: "fixture-alpha", tag: "builder", on: true, updatedBy: "tester" });
  assert.deepEqual(add.calls, [{ slug: "fixture-alpha", payload: { tags: ["builder", "private", "reviewer"], expected_tags: ["private", "reviewer"], updated_by: "tester" } }]);

  const remove = mockApi(["builder", "reviewer"]);
  await setBotTagAssignment(remove.api, { bot: "fixture-alpha", tag: "reviewer", on: false });
  assert.deepEqual(remove.calls, [{ slug: "fixture-alpha", payload: { tags: ["builder"], expected_tags: ["builder", "reviewer"] } }]);
});

test("unreadable tags refuse to write rather than clobbering the set", async () => {
  const { api, calls } = mockApi(null);
  await assert.rejects(setBotTagAssignment(api, { bot: "fixture-alpha", tag: "reviewer", on: true }), /couldn't be read/);
  assert.equal(calls.length, 0);
});

// A fake server that honours expected_tags the way the PATCH does: a stale
// set is a 409 tags_changed carrying the live set, and nothing is written.
function casServer(initial: string[]) {
  let stored = [...initial].sort();
  const same = (a: string[], b: string[]) => [...new Set(a)].sort().join() === [...new Set(b)].sort().join();
  const patches: string[][] = [];
  const api: TagAssignmentApi = {
    getBotProfile: async () => ({ tags: [...stored] }),
    patchBotProfile: async (_slug, payload) => {
      patches.push(payload.expected_tags);
      if (!same(payload.expected_tags, stored)) {
        throw new ApiError("stale", 409, { code: "tags_changed", message: "fixture's tags changed", current_tags: [...stored] });
      }
      stored = [...payload.tags].sort();
      return { tags: [...stored] };
    },
  };
  return { api, patches, get stored() { return stored; } };
}

test("two adds from one read both land and keep private (Codex r1 B1)", async () => {
  const server = casServer(["private"]);
  await Promise.all([
    setBotTagAssignment(server.api, { bot: "fixture-alpha", tag: "builder", on: true }),
    setBotTagAssignment(server.api, { bot: "fixture-alpha", tag: "reviewer", on: true }),
  ]);
  assert.deepEqual(server.stored, ["builder", "private", "reviewer"]);
  assert.equal(server.patches.length, 3, "the loser retried once against the live set");
});

test("a concurrent remove isn't undone by a stale add", async () => {
  const server = casServer(["private", "reviewer"]);
  const stale = { ...server.api, getBotProfile: async () => ({ tags: ["private", "reviewer"] }) };
  await setBotTagAssignment(server.api, { bot: "fixture-alpha", tag: "private", on: false });
  await setBotTagAssignment(stale, { bot: "fixture-alpha", tag: "builder", on: true });
  assert.deepEqual(server.stored, ["builder", "reviewer"]);
});

test("retries are bounded and other errors surface untouched", async () => {
  let calls = 0;
  const churn: TagAssignmentApi = {
    getBotProfile: async () => ({ tags: [] }),
    patchBotProfile: async () => {
      calls++;
      throw new ApiError("stale", 409, { code: "tags_changed", message: "m", current_tags: [`t${calls}`] });
    },
  };
  await assert.rejects(setBotTagAssignment(churn, { bot: "b", tag: "x", on: true }), /stale/);
  assert.equal(calls, TAG_WRITE_ATTEMPTS);

  calls = 0;
  const broken: TagAssignmentApi = {
    getBotProfile: async () => ({ tags: [] }),
    patchBotProfile: async () => { calls++; throw new ApiError("Unknown tag", 422, "Unknown tag"); },
  };
  await assert.rejects(setBotTagAssignment(broken, { bot: "b", tag: "x", on: true }), /Unknown tag/);
  assert.equal(calls, 1);
});

test("the editor's conflict check reads only a typed tags_changed 409", () => {
  const hit = tagSetChanged(new ApiError("x", 409, { code: "tags_changed", message: "Alpha's tags changed", current_tags: ["private"] }));
  assert.deepEqual(hit, { message: "Alpha's tags changed", currentTags: ["private"] });
  assert.equal(tagSetChanged(new ApiError("x", 409, "System tags can't be edited")), null);
  assert.equal(tagSetChanged(new ApiError("x", 422, { code: "tags_changed", current_tags: [] })), null);
  assert.equal(tagSetChanged(new Error("network")), null);
});

test("behaviour tags confirm; role tags don't", () => {
  for (const slug of ["private", "inactive", "no_global_search"]) assert.equal(needsConfirm(tag({ slug, kind: "behavior" })), true);
  assert.equal(needsConfirm(tag({})), false);
});

test("adding inactive shows the bot editor's consequence copy", () => {
  const copy = confirmCopy(tag({ slug: "inactive", name: "Inactive", kind: "behavior" }), "Alpha", true);
  assert.ok(copy.includes(INACTIVE_CONSEQUENCE));
});

// gcTime Infinity: no GC timers, so the runner exits on its own (Codex r1 B2).
const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
test.after(() => client.clear());
const render = (t: BotTag, bots: BotRecord[]) => renderToStaticMarkup(
  createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null,
      createElement(TagUsedBy, {
        tag: t, bots: new Map(bots.map((b) => [b.slug, b])), allBots: bots, busy: false,
        onAssign: () => {}, onRemoveOrphan: () => {},
      }))));

test("assigned chips link to settings, carry a remove button and an Add bot picker", () => {
  const html = render(tag({ used_by: [{ bot: "fixture beta/1", has_profile: true }] }), [alpha, beta]);
  assert.match(html, /href="\/bots\?bot=fixture%20beta%2F1"/);
  assert.match(html, /aria-label="Remove Reviewer from Beta"/);
  assert.match(html, /aria-label="Add Reviewer to a bot"/);
});

test("profile-less privacy assignments collapse into one chip that says history is protected (TASK-2044, TASK-2401)", () => {
  const gone = [{ bot: "gone", has_profile: false }, { bot: "gone2", has_profile: false }];
  const privacy = render(tag({ slug: "private", name: "Private", kind: "behavior", used_by: gone }), [alpha]);
  assert.match(privacy, /\+2 retired bots \(history protected\)/);
  assert.match(privacy, /aria-expanded="false"/);
  assert.doesNotMatch(privacy, />gone</, "collapsed until opened");
  assert.ok(privacy.includes(RETAINED_PRIVACY_NOTE.replaceAll("'", "&#x27;")));
  const role = render(tag({ used_by: [gone[0]!] }), [alpha]);
  assert.match(role, /\+1 retired bot</);
  assert.doesNotMatch(role, /history protected/);
  assert.equal(protectsRetainedData("no_global_search"), true);
  assert.equal(protectsRetainedData("inactive"), false);
});

test("Tags page text is readable: no chip or label below 13px", () => {
  const html = render(tag({ used_by: [{ bot: "fixture-alpha", has_profile: true }, { bot: "gone", has_profile: false }] }), [alpha, gamma]);
  const css = readFileSync(new URL("../typography.css", import.meta.url), "utf8");
  const roles = [...html.matchAll(/\btext-(caption|label|body|reading|title|subtitle|heading|display)\b/g)].map((m) => m[1]);
  assert.ok(roles.length > 0, "chips and labels use the shared type scale");
  for (const role of new Set(roles)) {
    const definition = css.match(new RegExp(`--text-${role}: max\\(var\\(--minimum-text-size, 12px\\), ([\\d.]+)px, [\\d.]+rem\\)`));
    assert.ok(definition, `text-${role} has a floor-aware definition`);
    assert.ok(Number(definition[1]) >= 13, `text-${role} defaults to ${definition[1]}px`);
  }
  const sizes = [...html.matchAll(/text-\[([\d.]+)px\]/g)].map((m) => Number(m[1]));
  assert.ok(sizes.every((px) => px >= 13), `found ${sizes.join(",")}px`);
  assert.doesNotMatch(html, /\btext-xs\b/);
});
