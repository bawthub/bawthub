import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useMailbox } from "./mailbox";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; useNotificationStore.setState({ notifications: [], history: [] }); });

/** The hook only hands out callbacks, so one render is enough to get them. */
function mailbox(status = "opened") {
  globalThis.fetch = (async () => Response.json({ id: "pg_1", title: "Report", status })) as typeof fetch;
  let box!: ReturnType<typeof useMailbox>;
  const Probe = () => { box = useMailbox(); return null; };
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)));
  return box;
}
const item = { id: "pg_1", title: "Report" };
const notices = () => useNotificationStore.getState().notifications;

test("restoring right after a delete drops the delete's Undo and doesn't count it as a repeat", async () => {
  const box = mailbox();
  await box.act(item, "trash");
  assert.equal(notices()[0].action?.label, "Undo");
  await box.act(item, "restore");
  assert.deepEqual(notices().map((n) => [n.message, n.action, n.count]), [["Restored: Report", undefined, 1]]);
});

test("an item deleted forever in another window is not reported as archived", async () => {
  assert.equal(await mailbox("expired").act(item, "archive"), false);
  assert.deepEqual(notices().map((n) => n.message), ["Couldn't update \"Report\"."]);
});

test("a server error the app already reported gets no second notice; a refusal does", async () => {
  const box = mailbox();
  const answer = (status: number) => { globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch; };
  answer(500);
  assert.equal(await box.act(item, "archive"), false);
  assert.deepEqual(notices(), []);
  answer(403);
  assert.equal(await box.act(item, "archive"), false);
  assert.deepEqual(notices().map((n) => n.message), ["Couldn't update \"Report\"."]);
});
