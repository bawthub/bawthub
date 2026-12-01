// TASK-1467 slice 2b: which screen a page load shows, from the identity probe
// and (signed out) the setup state.
import assert from "node:assert/strict";
import test from "node:test";
import { CancelledError, QueryClient } from "@tanstack/react-query";
import { claimOwner, forgetSignedInData, passkeysEnabled, resolveSignInState, sessionsEnabled, takeSetupCodeFromUrl } from "./signInState";

type Reply = { status: number; body?: unknown };

function fakeFetch(replies: Record<string, Reply>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const reply = replies[url];
    if (!reply) throw new Error(`unexpected fetch ${url}`);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const AUTH = "/api/chat/auth";
const probe = (sign_in?: string) => ({ status: 200, body: { user: null, email: null, entity_id: null, ...(sign_in ? { sign_in } : {}) } });

test("sign-in off keeps the legacy identity and never asks setup", async () => {
  const { fetcher, calls } = fakeFetch({ [AUTH]: probe("off") });
  assert.deepEqual(await resolveSignInState(fetcher), { kind: "legacy" });
  assert.equal(sessionsEnabled(), false);
  assert.deepEqual(calls.map((c) => c.url), [AUTH]);
  assert.equal(calls[0].init?.cache, "no-store");
  assert.equal(passkeysEnabled(), false);
});

test("enroll keeps the legacy identity but enables passkeys (TASK-2426)", async () => {
  const { fetcher, calls } = fakeFetch({ [AUTH]: probe("enroll") });
  assert.deepEqual(await resolveSignInState(fetcher), { kind: "legacy" });
  assert.equal(sessionsEnabled(), false);
  assert.equal(passkeysEnabled(), true);
  assert.deepEqual(calls.map((c) => c.url), [AUTH]);
  await resolveSignInState(fakeFetch({ [AUTH]: probe("off") }).fetcher);
  assert.equal(passkeysEnabled(), false);
});

test("a missing, unknown or unparseable sign_in throws instead of reaching the legacy app", async () => {
  const replies: Reply[] = [
    probe(),
    { status: 200, body: { user: "prior-user", email: null, entity_id: "prior-user", sign_in: "weird" } },
    { status: 200, body: { sign_in: 1 } },
    { status: 200, body: "not an object" },
    { status: 200 },
  ];
  for (const reply of replies) {
    const { fetcher, calls } = fakeFetch({ [AUTH]: reply });
    await assert.rejects(resolveSignInState(fetcher), /unexpected response/);
    assert.deepEqual(calls.map((c) => c.url), [AUTH]);
  }
  const garbled = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(resolveSignInState(garbled), /unexpected response/);
});

test("a re-check forgets the previous account's cached data, including late replies", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  const passkeys = ["auth", "passkeys"];
  queryClient.setQueryData(passkeys, [{ id: "pk1", name: "previous account passkey" }]);
  queryClient.setQueryData(["chat", "history"], ["previous account message"]);
  let release!: (v: string[]) => void;
  const late = queryClient.fetchQuery({ queryKey: ["late"], queryFn: () => new Promise<string[]>((r) => (release = r)) });

  forgetSignedInData(queryClient);
  release(["previous account reply"]);
  await assert.rejects(late, (err: unknown) => err instanceof CancelledError);

  assert.equal(queryClient.getQueryData(passkeys), undefined);
  assert.equal(queryClient.getQueryData(["chat", "history"]), undefined);
  assert.equal(queryClient.getQueryData(["late"]), undefined);
  assert.equal(queryClient.getQueryCache().getAll().length, 0);
});

test("a live session is signed in", async () => {
  const { fetcher, calls } = fakeFetch({ [AUTH]: { status: 200, body: { user: "owner", entity_id: "owner", sign_in: "user" } } });
  assert.deepEqual(await resolveSignInState(fetcher), { kind: "signed-in" });
  assert.equal(sessionsEnabled(), true);
  assert.equal(calls.length, 1);
});

test("no session: setup until an owner exists, then sign-in", async () => {
  for (const state of ["absent", "pending", "claimed"] as const) {
    const { fetcher } = fakeFetch({ [AUTH]: probe("none"), "/api/setup/owner": { status: 200, body: { state } } });
    assert.deepEqual(await resolveSignInState(fetcher), { kind: "setup", state });
    assert.equal(sessionsEnabled(), true);
  }
  const { fetcher } = fakeFetch({ [AUTH]: probe("none"), "/api/setup/owner": { status: 200, body: { state: "done" } } });
  assert.deepEqual(await resolveSignInState(fetcher), { kind: "sign-in" });
});

test("no signing secret yet is unavailable, from either probe", async () => {
  assert.deepEqual(await resolveSignInState(fakeFetch({ [AUTH]: probe("unavailable") }).fetcher), { kind: "unavailable" });
  assert.equal(sessionsEnabled(), true);
  const { fetcher } = fakeFetch({ [AUTH]: probe("none"), "/api/setup/owner": { status: 503 } });
  assert.deepEqual(await resolveSignInState(fetcher), { kind: "unavailable" });
});

test("anything else throws instead of falling through to the app", async () => {
  await assert.rejects(resolveSignInState(fakeFetch({ [AUTH]: { status: 500 } }).fetcher), /HTTP 500/);
  await assert.rejects(
    resolveSignInState(fakeFetch({ [AUTH]: probe("none"), "/api/setup/owner": { status: 200, body: { state: "weird" } } }).fetcher),
    /unexpected response/,
  );
  await assert.rejects(resolveSignInState(fakeFetch({ [AUTH]: probe("none"), "/api/setup/owner": { status: 401 } }).fetcher), /HTTP 401/);
});

test("claimOwner posts the form and surfaces the server's message", async () => {
  const input = { code: "abc", name: "Owner", email: "owner@example.test", password: "correct horse" };
  const ok = fakeFetch({ "/api/setup/owner": { status: 201, body: { state: "done", entityId: "owner" } } });
  await claimOwner(input, ok.fetcher);
  assert.equal(ok.calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(ok.calls[0].init?.body)), input);

  const bad = fakeFetch({ "/api/setup/owner": { status: 403, body: { error: "That setup code is not valid", code: "invalid_code" } } });
  await assert.rejects(claimOwner(input, bad.fetcher), /That setup code is not valid/);
  const opaque = fakeFetch({ "/api/setup/owner": { status: 502 } });
  await assert.rejects(claimOwner(input, opaque.fetcher), /HTTP 502/);
});

test("the installer's #code fragment prefills setup once and is stripped from the address", () => {
  const replaced: string[] = [];
  const history = { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { replaced.push(String(url)); } };
  assert.equal(takeSetupCodeFromUrl({ pathname: "/setup", search: "", hash: "#code=ABCD-EFGH-JKMN-PQRS-TVWX" }, history), "ABCD-EFGH-JKMN-PQRS-TVWX");
  assert.deepEqual(replaced, ["/setup"]);
  assert.equal(takeSetupCodeFromUrl({ pathname: "/setup", search: "?a=1", hash: "#code=X&tab=2" }, history), "X");
  assert.equal(replaced[1], "/setup?a=1#tab=2");
  assert.equal(takeSetupCodeFromUrl({ pathname: "/", search: "", hash: "" }, history), "");
  assert.equal(replaced.length, 2, "no fragment, no history rewrite");
});
