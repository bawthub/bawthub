import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const claims: unknown[] = [];
mock.module("@/lib/auth/authClient", {
  namedExports: {
    PASSWORDS_DIFFER: "The two passwords don't match.",
    signInWithPassword: async () => null,
    signInWithPasskey: async () => null,
    listOidcProviders: async () => [],
    startOidc: async () => null,
  },
});
mock.module("@/lib/auth/signInState", { namedExports: { takeSetupCodeFromUrl: () => "", claimOwner: async (claim: unknown) => { claims.push(claim); } } });
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh() {} } });
after(() => win.happyDOM.close());

test("setup creates the owner only when both passwords match", async () => {
  const { OwnerSetupForm } = await import("./SignInScreens");
  const { createRoot } = await import("react-dom/client");
  let done = 0;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<OwnerSetupForm onDone={() => { done += 1; }} />));
  const type = (id: string, value: string) => act(async () => {
    const input = document.getElementById(id)!;
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  const submit = () => act(async () => {
    document.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
  });
  // A password manager fills every field marked as a new password.
  assert.equal(document.querySelectorAll('input[type="password"][autocomplete="new-password"]').length, 2);

  await type("setup-code", "code");
  await type("setup-name", "Alex");
  await type("setup-email", "alex@example.test");
  await type("setup-password", "long-password");
  await type("setup-confirm", "long-pasword");
  await submit();
  assert.match(document.body.textContent ?? "", /don't match/);
  assert.deepEqual(claims, []);

  await type("setup-confirm", "long-password");
  await submit();
  assert.deepEqual(claims, [{ code: "code", name: "Alex", email: "alex@example.test", password: "long-password" }]);
  assert.equal(done, 1);
  await act(async () => root.unmount());
});
