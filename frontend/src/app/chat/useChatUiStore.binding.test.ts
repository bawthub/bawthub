import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { useChatUiStore } from "./useChatUiStore";

const { setDraft, bindDraft } = useChatUiStore.getState();
const binding = () => useChatUiStore.getState().byBot.scout?.binding;

test("a draft's command keeps its action until its name is gone from the draft", () => {
  const model = { name: "model", actionId: "model" as const };
  setDraft("scout", "/model ");
  bindDraft("scout", model);
  setDraft("scout", "/model opus");
  assert.equal(binding(), model);
  setDraft("scout", "");
  setDraft("scout", "/model ");
  assert.equal(binding(), null, "typed again, it is whatever the list says");
  setDraft("scout", "hello");
  bindDraft("scout", model);
  assert.equal(binding(), null, "a draft that doesn't start with it can't be bound");
});

test("the message under a command follows edits to it", () => {
  const { keepUnder } = useChatUiStore.getState();
  const under = () => useChatUiStore.getState().byBot.scout?.under;
  setDraft("scout", "/ late notes");
  keepUnder("scout", "late notes");
  setDraft("scout", "/side why late notes");
  assert.equal(under(), "late notes");
  setDraft("scout", "/side why late notes, more");
  assert.equal(under(), "late notes, more");
  setDraft("scout", "/side why ate notes, more");
  assert.equal(under(), "ate notes, more");
  setDraft("scout", "/side who ate it");
  assert.equal(under(), "who ate it", "an edit across both leaves nothing to tell them apart");
  setDraft("scout", "late notes");
  assert.equal(under(), null);
});
