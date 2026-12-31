import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import React, { act, useRef, type KeyboardEvent } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testChat } from "../../appActions/testChat";

// `/msg` typed over a message already in the box: both hooks, in the Composer's key order.

const bot = (slug: string, name: string) => ({ slug, name, agent_backend: "claude-code", tags: [] });
const BOTS = [bot("scout", "Scout"), bot("alpha", "Alpha"), bot("beta", "Beta")];
const sent: string[] = [];
const opened: string[] = [];
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: BOTS }), isAgentBot: () => true } });
mock.module("@/lib/botTags", { namedExports: { isPrivateBot: () => false } });
mock.module("@/lib/preferences", { namedExports: { usePreference: () => [{}, () => {}] } });
mock.module("../../useNavigateToBot", { namedExports: { useNavigateToBot: () => () => {} } });
mock.module("../stream/chatStreamActions", { namedExports: { useChatStreamActions: () => ({}) } });
mock.module("../stream/privateAttachments", { namedExports: { sendsInlineAttachments: () => false } });
mock.module("../useViewerAuthor", { namedExports: { useViewerAuthor: () => null } });
mock.module("./recipientPane", { namedExports: { recipientPaneOpen: () => true } });
mock.module("./directReplies", { namedExports: { useDirectReplies: { getState: () => ({ track: () => {} }) } } });
mock.module("@/app/appActions/appActionStore", { namedExports: {
  runAppAction: (id: string, { text }: { text: string }) => { opened.push(`${id}: ${text}`); },
} });
mock.module("./sendDirectMessage", { namedExports: {
  sendDirectMessage: async ({ recipient, body }: { recipient: { slug: string }; body: string }) => {
    sent.push(`${recipient.slug}: ${body}`);
    return { ok: true, recipient, messageId: "m1" };
  },
  sendToAll: async () => { throw new Error("not expected"); },
} });

let createRoot: typeof import("react-dom/client").createRoot;
let store: typeof import("../useChatUiStore");
let useComposerSlash: typeof import("../useComposerSlash").useComposerSlash;
let useDirectMessage: typeof import("./useDirectMessage").useDirectMessage;
after(() => win.close());
before(async () => {
  globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win) as unknown as typeof requestAnimationFrame;
  globalThis.fetch = async () => new Response("[]", { status: 503 });
  ({ createRoot } = await import("react-dom/client"));
  store = await import("../useChatUiStore");
  ({ useComposerSlash } = await import("../useComposerSlash"));
  ({ useDirectMessage } = await import("./useDirectMessage"));
});

interface Bar {
  value: string;
  dm: ReturnType<typeof useDirectMessage>;
  slash: ReturnType<typeof useComposerSlash>;
  type(value: string): void;
  enter(): void;
}

async function mount(start: string) {
  sent.length = opened.length = 0;
  store.useChatUiStore.setState({ byBot: {} });
  store.useChatUiStore.getState().setDraft("scout", start);
  const bar = {} as Bar;
  const chat = testChat();
  function Host() {
    const [value, setDraft] = store.useChatDraft("scout");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const dm = useDirectMessage({
      draft: value, draftKey: "scout", setDraft, selectedBot: "scout", selectedUser: "sample-user",
      attachments: [], clearAttachments: () => {}, injectUserPrefix: false, textareaRef,
    });
    const slash = useComposerSlash({
      chat, draftKey: "scout", inputValue: value, setInputValue: setDraft, readDraft: () => store.getChatDraft("scout"),
      textareaRef, handleSend: (text) => { sent.push(`own chat: ${text ?? value}`); }, dmActive: dm.active,
    });
    Object.assign(bar, {
      value, dm, slash,
      type: (next: string) => { setDraft(next); slash.onDraftEdited(); dm.onDraftEdited(); },
      enter: () => {
        const e = { key: "Enter", preventDefault() {} } as KeyboardEvent;
        if (!dm.handleKeyDown(e)) slash.handleKeyDown(e);
      },
    });
    return <textarea ref={textareaRef} value={value} readOnly />;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><Host /></QueryClientProvider>));
  return { bar, close: async () => { await act(async () => root.unmount()); client.clear(); } };
}

const MESSAGE = "Alpha needs another check";

for (const name of ["m", "msg"]) {
  test(`/${name} over a message that starts with a bot's name asks who it's for and sends nothing`, async () => {
    const { bar, close } = await mount(MESSAGE);
    await act(async () => bar.slash.toggleSlashMenu());
    await act(async () => bar.type(`/${name} ${MESSAGE}`));
    assert.equal(bar.dm.parsed.kind, "picking");
    await act(async () => { await bar.dm.send(); });
    assert.deepEqual([sent, bar.value], [[], `/${name} ${MESSAGE}`]);

    await act(async () => bar.type(`/${name} be ${MESSAGE}`));
    await act(async () => bar.enter());
    assert.deepEqual([sent, bar.value], [[], `/${name} beta ${MESSAGE}`]);
    // Still that message after an edit to it.
    await act(async () => bar.type(`/${name} beta ${MESSAGE}!`));
    await act(async () => bar.enter());
    assert.deepEqual([sent, bar.value], [[`beta: ${MESSAGE}!`], ""]);
    await close();
  });
}

test("Enter on the first row opens Message bots with the message and leaves it in the box", async () => {
  const { bar, close } = await mount(MESSAGE);
  await act(async () => bar.slash.toggleSlashMenu());
  await act(async () => bar.type(`/msg ${MESSAGE}`));
  await act(async () => bar.enter());
  assert.deepEqual([sent, opened, bar.value], [[], [`message-bots: ${MESSAGE}`], MESSAGE]);
  await close();
});

test("taking the recipient back off never addresses the message's first word", async () => {
  const { bar, close } = await mount(MESSAGE);
  await act(async () => bar.slash.toggleSlashMenu());
  await act(async () => bar.type(`/msg beta ${MESSAGE}`));
  await act(async () => bar.type(`/msg  ${MESSAGE}`));
  assert.deepEqual(bar.dm.parsed, { kind: "picking", trigger: "msg", query: "", rest: MESSAGE });
  await act(async () => bar.dm.clearRecipient());
  assert.equal(bar.value, MESSAGE);
  await close();
});

test("/msg alpha hello typed from scratch still sends", async () => {
  const { bar, close } = await mount("");
  await act(async () => bar.type("/msg alpha hello"));
  await act(async () => bar.enter());
  assert.deepEqual([sent, bar.value], [["alpha: hello"], ""]);
  await close();
});
