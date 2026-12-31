/** TASK-4753: only the first Home waits for its lists, never longer than a second. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAppStore } from "@/lib/useAppStore";

mock.module("@/lib/preferences", { namedExports: { usePreferences: () => ({ loading: false }) } });
let useFirstHome: typeof import("./useFirstHome").useFirstHome;
before(async () => { ({ useFirstHome } = await import("./useFirstHome")); });

const Home = ({ read }: { read: boolean }) => <p>{useFirstHome(read) ? "waiting" : "shown"}</p>;
const open = async (read: boolean, client = new QueryClient()) => {
  const at = (now: boolean) => <QueryClientProvider client={client}><Home read={now} /></QueryClientProvider>;
  const { host, rerender, unmount } = await mountTest(at(read));
  return { text: () => host.textContent, read: () => rerender(at(true)), unmount };
};
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ selectedUser: "ann" });
});

test("lists slower than the longest wait still make the next Home show at once", async () => {
  const first = await open(false);
  assert.equal(first.text(), "waiting");
  await wait(1100);
  assert.equal(first.text(), "shown", "a slow server never keeps Home hidden");
  await first.read();
  await wait(20);
  await first.unmount();
  assert.equal((await open(false)).text(), "shown");
});

test("a Home left before its lists were read, or whose read failed, is still the first", async () => {
  const left = await open(false);
  await wait(1100);
  await left.unmount();

  const client = new QueryClient();
  await client.prefetchQuery({ queryKey: ["home", "list"], queryFn: () => Promise.reject(new Error("down")), retry: false });
  const failed = await open(true, client);
  await wait(20);
  assert.equal(failed.text(), "shown");
  await failed.unmount();
  client.clear();

  const again = await open(false);
  assert.equal(again.text(), "waiting");
  await again.read();
  await wait(20);
  assert.equal(again.text(), "shown");
});
