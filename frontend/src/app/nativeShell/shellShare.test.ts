import assert from "node:assert/strict";
import test from "node:test";
import { useChatUiStore } from "@/app/chat/useChatUiStore";
import { applyShellShare, sharePath, withSharedText } from "./shellShare";

// The chat store persists drafts (debounced); give it somewhere to write.
const memory = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  },
});

test("a share opens the chosen bot, else the last one", () => {
  assert.equal(sharePath("dash", null), "/chat/dash");
  assert.equal(sharePath("a b", "k1"), "/chat/a%20b?shared=k1");
  assert.equal(sharePath(null, "k1"), "/chat?shared=k1");
});

test("shared text lands on its own line after the draft", () => {
  assert.equal(withSharedText("", "https://example.com"), "https://example.com");
  assert.equal(withSharedText("look at this  \n", "https://example.com"), "look at this\nhttps://example.com");
});

test("text goes to the bot's composer and the app opens its chat", async () => {
  const paths: string[] = [];
  useChatUiStore.getState().setDraft("dash", "");
  await applyShellShare({ bot: null, text: " https://example.com ", files: [] }, "dash", (p) => paths.push(p));
  assert.deepEqual(paths, ["/chat/dash"]);
  assert.equal(useChatUiStore.getState().byBot.dash?.draft, "https://example.com");
});

test("a bot shortcut with nothing shared just opens that chat; an empty share does nothing", async () => {
  const paths: string[] = [];
  await applyShellShare({ bot: "nova" }, "dash", (p) => paths.push(p));
  await applyShellShare({}, "dash", (p) => paths.push(p));
  assert.deepEqual(paths, ["/chat/nova"]);
});
