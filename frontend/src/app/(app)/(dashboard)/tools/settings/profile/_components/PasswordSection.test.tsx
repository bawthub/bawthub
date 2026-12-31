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
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
// Better Auth's client keeps the fetch it finds when it loads, so that one has to reach each test's stub.
let respond: (url: string, init?: RequestInit) => Response;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
  respond(String(input instanceof Request ? input.url : input), init)) as typeof fetch;
let PasswordSection: typeof import("./PasswordSection").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  notifyManager.setScheduler(queueMicrotask);
  ({ default: PasswordSection } = await import("./PasswordSection"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.happyDOM.close());

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function render(t: TestContext, provider: string, change: () => Response = () => Response.json({ token: "t", user: {} })) {
  const sent: Record<string, unknown>[] = [];
  respond = (url, init) => {
    if (url.endsWith("/api/auth/list-accounts")) return Response.json([{ id: "a", providerId: provider }]);
    assert.ok(url.endsWith("/api/auth/change-password"), url);
    sent.push(JSON.parse(String(init?.body)));
    return change();
  };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  });
  await act(async () => root.render(<QueryClientProvider client={client}><PasswordSection email="alex@example.test" /></QueryClientProvider>));
  await settle();
  const press = async (label: string) => {
    const found = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
    assert.ok(found, `Expected button: ${label}`);
    await act(async () => found.click());
  };
  const fill = async (values: string[]) => {
    const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    assert.equal(inputs.length, 3);
    for (const [i, value] of values.entries()) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(inputs[i], value);
        inputs[i].dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
      });
    }
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    await settle();
  };
  return { host, sent, press, fill };
}

test("changes the password, signs out other browsers and clears the form", async (t) => {
  const { host, sent, press, fill } = await render(t, "credential");
  await press("Change password");
  await fill(["old-password", "new-password", "new-password"]);
  assert.deepEqual(sent, [{ currentPassword: "old-password", newPassword: "new-password", revokeOtherSessions: true }]);
  assert.match(host.querySelector('[role="status"]')?.textContent ?? "", /Password changed/);
  assert.ok(host.querySelector("form") === null);
});

test("two different new passwords are never sent", async (t) => {
  const { host, sent, press, fill } = await render(t, "credential");
  await press("Change password");
  await fill(["old-password", "new-password", "new-passwrod"]);
  assert.deepEqual(sent, []);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /don't match/);
});

test("a wrong current password says so and keeps the form open", async (t) => {
  const { host, press, fill } = await render(t, "credential",
    () => Response.json({ code: "INVALID_PASSWORD", message: "Invalid password" }, { status: 400 }));
  await press("Change password");
  await fill(["wrong-password", "new-password", "new-password"]);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /current password isn't right/);
  assert.ok(host.querySelector("form"));
});

test("an account without a password is told how to get one", async (t) => {
  const { host } = await render(t, "test-provider");
  assert.ok(host.querySelector("button") === null);
  assert.match(host.textContent ?? "", /bh reset-password/);
});
