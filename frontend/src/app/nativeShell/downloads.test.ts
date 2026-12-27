import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { Window } from "happy-dom";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { connectDownloads } from "./downloads";

/** A download link opens the iPhone app's share sheet (TASK-4251), or saves to Android's Downloads (TASK-4262). */
const window = new Window({ url: "http://localhost/chat/nova" });
let shared: File[] = [];
let shareError: string | null = null;
const navigator = {
  canShare: () => true,
  share: async ({ files }: { files: File[] }) => {
    if (shareError) throw Object.assign(new Error(shareError), { name: shareError });
    shared.push(...files);
  },
};
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: navigator },
});

const shell = { nativePromise: async () => ({}), addListener: () => ({ remove() {} }) };
const page = window as unknown as { Capacitor?: unknown };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function click(href: string, download: string | null): boolean {
  const link = window.document.createElement("a");
  link.href = href;
  if (download !== null) link.setAttribute("download", download);
  // A bubble keeps its links' clicks to itself.
  link.addEventListener("click", (e) => e.stopPropagation());
  const label = window.document.createElement("span");
  link.append(label);
  window.document.body.append(link);
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  label.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  shared = [];
  shareError = null;
  resetShellInfoForTests();
  window.happyDOM.setURL("http://localhost/chat/nova"); // a link left alone may have moved it
  page.Capacitor = shell;
  useNotificationStore.getState().clear();
  globalThis.fetch = (async () => new Response("notes", {
    headers: { "content-type": "text/plain", "content-disposition": "attachment; filename*=UTF-8''my%20notes.txt" },
  })) as typeof fetch;
});

test("a download link shares its file under its name", async (t) => {
  t.after(connectDownloads());
  assert.equal(click("/api/chat/uploads/a/original", "report.txt"), true);
  await settle();
  assert.deepEqual(shared.map((f) => f.name), ["report.txt"]);
  assert.equal(await shared[0].text(), "notes");
});

test("without a name on the link, the server's name is used", async (t) => {
  t.after(connectDownloads());
  click("/api/chat/uploads/a/original", "");
  await settle();
  assert.deepEqual(shared.map((f) => f.name), ["my notes.txt"]);
});

test("other links, other sites and browsers are left alone", async (t) => {
  const stop = connectDownloads();
  assert.equal(click("/tasks/all", null), false);
  assert.equal(click("https://files.example.com/a.zip", "a.zip"), false);
  stop();
  delete page.Capacitor;
  t.after(connectDownloads());
  assert.equal(click("/api/chat/uploads/a/original", "report.txt"), false);
  await settle();
  assert.equal(shared.length, 0);
});

test("when iOS wants a fresh tap, a notice offers one", async (t) => {
  t.after(connectDownloads());
  shareError = "NotAllowedError";
  click("/api/chat/uploads/a/original", "big.zip");
  await settle();
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(notice.action?.label, "Save");
  shareError = null;
  notice.action?.onClick?.();
  await settle();
  assert.deepEqual(shared.map((f) => f.name), ["big.zip"]);
});

test("closing the sheet is silent, and a failed fetch says so", async (t) => {
  t.after(connectDownloads());
  shareError = "AbortError";
  click("/api/chat/uploads/a/original", "report.txt");
  await settle();
  assert.equal(useNotificationStore.getState().notifications.length, 0);
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
  click("/api/chat/uploads/a/original", "report.txt");
  await settle();
  assert.equal(useNotificationStore.getState().notifications[0].tone, "error");
});

/** The Android app: no share sheet, a `download` method instead. */
function android(t: { after: (fn: () => void) => void }, capabilities = ["download"]) {
  const saved: Record<string, unknown>[] = [];
  const { share, canShare } = navigator;
  Object.assign(navigator, { share: undefined, canShare: undefined });
  t.after(() => Object.assign(navigator, { share, canShare }));
  page.Capacitor = {
    ...shell,
    nativePromise: async (_plugin: string, method: string, options: Record<string, unknown>) => {
      if (method === "info") return { platform: "android", capabilities };
      if (method === "download") saved.push(options);
      return {};
    },
  };
  t.after(connectDownloads());
  return saved;
}

test("on Android the phone fetches a server file, under the server's name if the link has none", async (t) => {
  const saved = android(t);
  await settle();
  assert.equal(click("/api/chat/uploads/a/original", ""), true);
  await settle();
  assert.deepEqual(saved, [{ url: "http://localhost/api/chat/uploads/a/original", name: "my notes.txt", type: "text/plain" }]);
});

test("on Android a file the page made goes over as bytes", async (t) => {
  const saved = android(t);
  await settle();
  assert.equal(click("blob:http://localhost/1234", "clip.txt"), true);
  await settle();
  assert.deepEqual(saved, [{ name: "clip.txt", type: "text/plain", data: btoa("notes") }]);
});

test("a file the server refuses is not handed to the phone", async (t) => {
  const saved = android(t);
  await settle();
  globalThis.fetch = (async () => new Response("", { status: 401 })) as typeof fetch;
  click("/api/chat/uploads/a/original", "report.txt");
  await settle();
  assert.equal(saved.length, 0);
  assert.equal(useNotificationStore.getState().notifications[0].tone, "error");
});

test("an Android app too old to save files is left alone", async (t) => {
  android(t, ["share"]);
  await settle();
  assert.equal(click("/api/chat/uploads/a/original", "report.txt"), false);
});
