// TASK-4325: screens that read a bot's backend settings don't ask for them for someone who isn't an admin.
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

let access = { isAdmin: false, checked: true };
let reads: string[] = [];
const words = { ADMIN_ONLY_NOTE: "note", ADMIN_ONLY_VALUE: "Only an admin can see this.", ADMIN_ONLY_SETTINGS: "Only an admin can see this bot's settings.", ADMIN_ONLY_SHORT: "Admin only" };
mock.module("@/lib/useIsAdmin", { namedExports: { ...words, useIsAdmin: () => access.isAdmin, useAdminCheck: () => access } });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: { agent_backend: "claude-code" } }) } });
const stats = { summary_count: 0, message_count: 0, total_count: 0, approx_tokens: 0, oldest_timestamp: null, newest_timestamp: null };
const read = (name: string, value: unknown) => async () => { reads.push(name); return value; };
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  getConfigSchema: read("schema", { settings: {} }),
  getContextSeed: read("seed", { bot_id: "sample", model: "sample-model", budget: null, budget_tokens: null, sizing: null, messages: [], stats }),
  getEffectiveConfig: read("effective", { bot_type: "agent", model_alias: "sample-model", model_type: "agent",
    prompt: { total_chars: 1, section_count: 0, sections: [] }, settings: [], flags: [], downstream_augmentation: [] }),
  getRuntimeSettings: read("settings", { settings: [] }),
} } });

beforeEach(() => { access = { isAdmin: false, checked: true }; reads = []; });
const noop = () => {};
async function show(element: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const view = await mountTest(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return view;
}

const screens = {
  "the Context tab": async () => {
    const { default: Panel } = await import("../../settings/context/BotContextPanel");
    return { element: <Panel slug="sample" name="Sample" included={null} />, says: /Context budget: Only an admin can see this\..*Admin only/ };
  },
  "the /new preview": async () => {
    const { default: Modal } = await import("../../settings/context/_components/SeedPreviewModal");
    return { element: <Modal slug="sample" open onClose={noop} />, says: /Context budget: Only an admin can see this\..*Admin only/ };
  },
  "the config inspector": async () => {
    const { default: Drawer } = await import("./EffectiveConfigDrawer");
    return { element: <Drawer slug="sample" open onClose={noop} />, says: /Only an admin can see this bot's settings\./ };
  },
};
for (const [name, load] of Object.entries(screens)) {
  test(`${name} says what is admin-only without asking for it; an admin's still loads it`, async () => {
    const { element, says } = await load();
    const view = await show(element);
    assert.ok(!reads.includes("effective"));
    assert.match(document.body.textContent!, says);
    await view.unmount();
    access = { isAdmin: true, checked: false };
    const waiting = await show(element);
    assert.ok(!reads.includes("effective"), "waits for the admin check");
    await waiting.unmount();
    access = { isAdmin: true, checked: true };
    await show(element);
    assert.ok(reads.includes("effective"));
  });
}

test("the chat menu's cache row is admin-only text, with a picker only for an admin", async () => {
  const { default: Control } = await import("@/app/chat/PromptCacheTtlControl");
  const view = await show(<Control botSlug="sample" />);
  assert.equal(view.host.textContent, "CacheAdmin only");
  assert.deepEqual(reads, []);
  await view.unmount();
  access = { isAdmin: true, checked: true };
  assert.ok((await show(<Control botSlug="sample" />)).host.querySelector("button"));
});
