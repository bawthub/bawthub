import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import React, { act } from "react";

const win = new Window({ url: "https://hub.example.test/users?user=alex&tab=account" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  history: { configurable: true, value: win.history },
  localStorage: { configurable: true, value: win.localStorage },
  sessionStorage: { configurable: true, value: win.sessionStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  Node: { configurable: true, value: win.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
  respond(String(input instanceof Request ? input.url : input), init)) as typeof fetch;

let DeleteAccountSection: typeof import("./DeleteAccountSection").default;
let DeletedAccountGate: typeof import("@/app/auth/DeletedAccountGate").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  notifyManager.setScheduler(queueMicrotask);
  ({ default: DeleteAccountSection } = await import("./DeleteAccountSection"));
  ({ default: DeletedAccountGate } = await import("@/app/auth/DeletedAccountGate"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.happyDOM.close());

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const text = () => document.body.textContent ?? "";

async function open(t: TestContext, state: object, remove: () => Response | Promise<Response>) {
  const sent: Record<string, unknown>[] = [];
  respond = (url, init) => {
    if (url.includes("/profiles")) return Response.json({ profiles: [{ entity_type: "user", entity_id: "alex", display_name: "Alex Example" }] });
    if (url !== "/api/account/deletion") return Response.json({});
    if (init?.method !== "POST") return Response.json({ id: "alex", confirm: "password", lastAdmin: false, others: true, connections: false, ...state });
    sent.push(JSON.parse(String(init.body)));
    return remove();
  };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  });
  await act(async () => root.render(
    <QueryClientProvider client={client}><DeletedAccountGate><DeleteAccountSection userId="alex" email={null} /></DeletedAccountGate></QueryClientProvider>));
  await act(async () => host.querySelector("button")!.click());
  await settle();
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const submit = async (value?: string) => {
    if (value !== undefined) {
      const input = dialog()!.querySelector<HTMLInputElement>("input:not([hidden])")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
      });
    }
    await act(async () => {
      dialog()!.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    await settle();
  };
  const problem = () => dialog()?.querySelector('[role="alert"]')?.textContent;
  const action = () => dialog()?.querySelector('[type="submit"]')?.textContent;
  return { sent, dialog, submit, problem, action };
}

test("says what this deletion involves, and nothing that doesn't apply", async (t) => {
  const { dialog } = await open(t, { lastAdmin: true, others: false, connections: true }, () => Response.json({}));
  assert.match(dialog()!.textContent!, /Alex Example alex/);
  assert.match(text(), /only administrator/);
  assert.match(text(), /Your email, calendar and Google connections/);
  assert.doesNotMatch(text(), /Other people's profiles/);
});

test("a wrong password, a halfway stop and then the end", async (t) => {
  const answers = [
    () => Response.json({ error: "That password isn't right.", code: "wrong_password", partial: false }, { status: 403 }),
    () => Response.json({ error: "Some of your data is deleted, but not all of it.", code: "erase_timeout", partial: true }, { status: 503 }),
    () => Response.json({ error: "That password isn't right.", code: "wrong_password", partial: false }, { status: 403 }),
    () => Response.json({ deleted: true, next: "setup" }),
  ];
  const { sent, submit, problem, action, dialog } = await open(t, {}, () => answers.shift()!());
  await submit();
  assert.equal(problem(), "Enter your password. Nothing was deleted.");
  assert.deepEqual(sent, []);
  await submit("nope");
  assert.equal(problem(), "That password isn't right. Nothing was deleted.");
  await submit("secret");
  assert.equal(problem(), "Some of your data is deleted, but not all of it.");
  assert.equal(action(), "Finish deleting");
  await submit();
  assert.equal(problem(), "Deletion is incomplete. Enter your password to finish.");
  await submit("nope");
  assert.equal(problem(), "That password isn't right. Nothing more was deleted.");
  await submit("secret");
  assert.deepEqual(sent.at(-1), { id: "alex", password: "secret" });
  assert.equal(dialog(), null);
  assert.match(text(), /Your account is deleted.*A setup code is required.*Set up this server again/);
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Set up this server again")!.click());
  assert.equal(win.location.pathname, "/");
  assert.doesNotMatch(text(), /Your account is deleted/);
});

test("a typed id must match, and no answer never claims nothing was deleted", async (t) => {
  const { sent, submit, problem } = await open(t, { confirm: "handle" }, () => Promise.reject(new TypeError("Failed to fetch")));
  await submit("alexa");
  assert.equal(problem(), "That doesn't match alex. Nothing was deleted.");
  assert.deepEqual(sent, []);
  await submit("alex");
  assert.match(problem()!, /some of your data may be deleted/);
  assert.doesNotMatch(problem()!, /Nothing was deleted/);
});
