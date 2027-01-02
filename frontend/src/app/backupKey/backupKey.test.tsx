/** TASK-5096: saving the recovery file, from Setup's and Settings' shared panel and Home's reminder. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach, type TestContext } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { BackupKeyPanel } from "./BackupKeyPanel";
import { BackupKeyReminder } from "./BackupKeyReminder";
import { PreferencesContext } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { BACKUP_KEY_PAGE, backupKeyBlocker, useBackupKey, type BackupKeyStatus } from "./useBackupKey";

const SAMPLE = "sample-recovery-contents";
const status = (more: Partial<BackupKeyStatus> = {}): BackupKeyStatus =>
  ({ available: true, canDownload: true, reason: null, confirmedAt: null, required: false, ...more });
const file = (id: string) => new Response(SAMPLE, { headers: {
  "content-type": "text/plain", "content-disposition": 'attachment; filename="bawthub-recovery.txt"', "X-Backup-Key-Download": id,
} });
const refused = (code: number, error: string) => Response.json({ error }, { status: code });

let now: BackupKeyStatus;
let isAdmin: boolean;
let download: () => Response;
let confirm: () => Response;
let sent: { url: string; body: unknown }[];
let saved: { name: string; blob: Blob }[];
const urls = new Map<string, Blob>();

const nativeCreate = URL.createObjectURL, nativeRevoke = URL.revokeObjectURL;
beforeEach(() => {
  now = status();
  isAdmin = true;
  let id = 0;
  download = () => file(`one-use-${++id}`);
  confirm = () => Response.json({ confirmedAt: "2026-01-02T12:00:00Z" });
  sent = [];
  saved = [];
  urls.clear();
  resetShellInfoForTests();
  delete (win as unknown as { Capacitor?: unknown }).Capacitor;
  URL.createObjectURL = (blob) => { const url = `blob:sample/${urls.size}`; urls.set(url, blob as Blob); return url; };
  URL.revokeObjectURL = (url) => { urls.delete(url); };
  win.HTMLAnchorElement.prototype.click = function click(this: { download: string; href: string }) {
    if (this.download) saved.push({ name: this.download, blob: urls.get(this.href)! });
  };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/admin-access") return Response.json({ isAdmin });
    if (init?.method === "POST") sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (url === "/api/backup-key") return Response.json(now);
    if (url === "/api/backup-key/download") return download();
    if (url === "/api/backup-key/confirm") return confirm();
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
test.after(() => { URL.createObjectURL = nativeCreate; URL.revokeObjectURL = nativeRevoke; });

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };

function Panel() {
  const { data } = useBackupKey(true);
  return data ? <BackupKeyPanel status={data} /> : null;
}

async function open(t: TestContext, ui = <Panel />) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>));
  await settle();
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  return {
    host, client, button,
    text: () => host.textContent ?? "",
    tap: async (label: string) => {
      const found = button(label);
      assert.ok(found && !found.disabled, `${label} can be pressed`);
      await act(async () => found.click());
      await settle();
    },
  };
}

const DOWNLOAD = "Download the recovery file", CONFIRM = "I’ve saved it somewhere safe";

test("the file is downloaded first, and only saying it is saved locks the backups", async (t) => {
  const ui = await open(t);
  assert.match(ui.text(), /can’t recover it.*lost for good, chats included/);
  assert.match(ui.text(), /Older backups aren’t locked.*second copies/);
  assert.ok(!ui.button(CONFIRM));
  await ui.tap(DOWNLOAD);
  assert.deepEqual(saved.map((f) => f.name), ["bawthub-recovery.txt"]);
  assert.equal(await saved[0].blob.text(), SAMPLE);
  assert.deepEqual(sent, [{ url: "/api/backup-key/download", body: null }]);
  assert.match(ui.text(), /anyone who copies a new backup can read it/);
  assert.match(ui.text(), /Check that you can find bawthub-recovery\.txt where you saved it/);
  assert.doesNotMatch(ui.text(), /Save to Files/, "only where the share sheet opens");
  await ui.tap(CONFIRM);
  assert.deepEqual(sent[1], { url: "/api/backup-key/confirm", body: { downloadId: "one-use-1" } });
  assert.match(ui.text(), /Saved on January 2, 2026/);
  assert.doesNotMatch(ui.text(), /anyone who copies a new backup can read it/);
  assert.match(ui.text(), /Older backups aren’t locked/, "older copies stay a warning");
});

test("what is in the file never reaches the page, the cache, browser storage or a log", async (t) => {
  const logged: unknown[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, level, (...args: unknown[]) => { logged.push(...args); });
  const ui = await open(t);
  await ui.tap(DOWNLOAD);
  await ui.tap(CONFIRM);
  const cached = JSON.stringify(ui.client.getQueryCache().getAll().map((query) => query.state));
  for (const place of [document.body.innerHTML, cached, JSON.stringify({ ...win.localStorage }), JSON.stringify({ ...win.sessionStorage }), logged.map(String).join()]) {
    assert.ok(!place.includes(SAMPLE));
  }
  await new Promise((done) => setTimeout(done, 1100));
  assert.equal(urls.size, 0, "the browser's copy is let go");
});

for (const [name, answer, words] of [
  ["a used or expired download", () => refused(409, "Unknown download"), /no longer valid. Download the file again/],
  ["an app that can't be reached", () => refused(503, "BawtHub isn't answering."), /isn't answering/],
] as const) test(`${name} can't be confirmed, and starts over from the download`, async (t) => {
  const ui = await open(t);
  await ui.tap(DOWNLOAD);
  confirm = answer;
  await ui.tap(CONFIRM);
  assert.match(ui.text(), words);
  assert.ok(!ui.button(CONFIRM));
  confirm = () => Response.json({ confirmedAt: "2026-01-02T12:00:00Z" });
  await ui.tap(DOWNLOAD);
  await ui.tap(CONFIRM);
  assert.deepEqual(sent.at(-1)?.body, { downloadId: "one-use-2" });
  assert.match(ui.text(), /Saved on/);
});

test("a confirmation whose answer was lost shows as saved once the server is asked", async (t) => {
  const ui = await open(t);
  await ui.tap(DOWNLOAD);
  confirm = () => { now = status({ confirmedAt: "2026-01-02T12:00:00Z" }); throw new TypeError("Failed to fetch"); };
  await ui.tap(CONFIRM);
  assert.match(ui.text(), /Saved on January 2, 2026/);
});

test("a failed second download takes the first one's confirmation away", async (t) => {
  const ui = await open(t);
  await ui.tap(DOWNLOAD);
  download = () => refused(403, "Sign in with your password or passkey first.");
  await ui.tap("Download again");
  assert.match(ui.text(), /Sign in with your password or passkey first/);
  assert.ok(!ui.button(CONFIRM));
  assert.equal(saved.length, 1);
});

test("once saved it can be downloaded again, with nothing left to confirm", async (t) => {
  now = status({ confirmedAt: "2026-01-02T12:00:00Z" });
  const ui = await open(t);
  await ui.tap("Download again");
  assert.equal(saved.length, 1);
  assert.ok(!ui.button(CONFIRM));
  assert.match(ui.text(), /Saved on/);
});

test("where it can't be downloaded here, the server's reason stands in for the button", async (t) => {
  now = status({ canDownload: false, reason: "Run the sample command in a terminal." });
  const ui = await open(t);
  assert.match(ui.text(), /Run the sample command in a terminal/);
  assert.equal(ui.host.querySelectorAll("button").length, 0);
});

test("Setup waits for the file wherever it can be saved, or the server insists", () => {
  assert.equal(backupKeyBlocker(undefined), "");
  assert.match(backupKeyBlocker(status()) ?? "", /Save the recovery file/);
  assert.match(backupKeyBlocker(status({ canDownload: false, required: true })) ?? "", /Save the recovery file/);
  assert.equal(backupKeyBlocker(status({ canDownload: false })), null);
  assert.equal(backupKeyBlocker(status({ available: false, canDownload: false })), null);
  assert.equal(backupKeyBlocker(status({ confirmedAt: "2026-01-02T12:00:00Z", required: false })), null);
});

test("the Android app saves the file to the phone; an app that can't says so", async (t) => {
  const calls: { method: string; options: Record<string, unknown> }[] = [];
  let capabilities = ["download"];
  (win as unknown as { Capacitor: unknown }).Capacitor = {
    addListener: () => ({ remove() {} }),
    nativePromise: async (_plugin: string, method: string, options: Record<string, unknown>) => {
      if (method === "info") return { capabilities };
      calls.push({ method, options });
      return {};
    },
  };
  const ui = await open(t);
  await ui.tap(DOWNLOAD);
  assert.equal(calls[0].method, "download");
  assert.equal(calls[0].options.name, "bawthub-recovery.txt");
  assert.equal(atob(String(calls[0].options.data)), SAMPLE);
  assert.equal(calls[0].options.url, undefined, "a link would need a second download id");
  assert.ok(ui.button(CONFIRM));
  capabilities = [];
  resetShellInfoForTests();
  await ui.tap("Download again");
  assert.match(ui.text(), /This version of the app can't save files/);
  assert.ok(!ui.button(CONFIRM));
});

test("closing the iPhone's share sheet saves nothing", async (t) => {
  (win as unknown as { Capacitor: unknown }).Capacitor = { addListener: () => ({ remove() {} }), nativePromise: async () => ({}) };
  Object.assign(win.navigator, { canShare: () => true, share: async () => { throw Object.assign(new Error("closed"), { name: "AbortError" }); } });
  t.after(() => { Object.assign(win.navigator, { canShare: undefined, share: undefined }); });
  const ui = await open(t);
  assert.match(ui.text(), /Choose Save to Files\. Don’t send it to anyone/, "said before the sheet opens");
  await ui.tap(DOWNLOAD);
  assert.match(ui.text(), /The file wasn’t saved/);
  assert.ok(!ui.button(CONFIRM));
});

test("Settings highlights the second step without confirming for the user", async (t) => {
  const ui = await open(t, <BackupKeyPanel inSettings status={now} />);
  await ui.tap(DOWNLOAD);
  assert.match(ui.text(), /Step 2 of 2: Confirm before you leave/);
  assert.ok(ui.button(CONFIRM));
  assert.equal(sent.length, 1);
});

test("Home only reminds admins with enabled nightly backups and respects account dismissal", async (t) => {
  const stored = new Map<string, unknown>();
  function Home() {
    const [, redraw] = React.useReducer((n: number) => n + 1, 0);
    return <PreferencesContext.Provider value={{
      get: <T,>(key: string, fallback: T) => stored.has(key) ? stored.get(key) as T : fallback,
      set: (key, value) => { stored.set(key, value); redraw(); },
      remove: () => {}, setEntry: () => {}, owner: null, loadError: false, loading: false,
      initialize: async () => { throw new Error("not used"); },
    }}><BackupKeyReminder /></PreferencesContext.Provider>;
  }
  const fetch = globalThis.fetch;
  let report: { enabled: boolean } | null = null;
  globalThis.fetch = async (input, init) => String(input) === "/api/backup-key/nightly" ? Response.json({ report }) : fetch(input, init);
  const shown = async () => { const ui = await open(t, <Home />); return ui.host.querySelector("a")?.getAttribute("href") ?? null; };
  assert.equal(await shown(), null);
  report = { enabled: false };
  assert.equal(await shown(), null);
  report = { enabled: true };
  const first = await open(t, <Home />);
  const dismiss = first.host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
  assert.ok(dismiss);
  await act(async () => dismiss.click());
  assert.equal(first.text(), "");
  assert.equal(stored.get(ACCOUNT_PREF_KEYS.backupReminderHidden), true);
  assert.equal(await shown(), null);
  stored.clear();
  assert.equal(await shown(), BACKUP_KEY_PAGE);
  now = status({ canDownload: false, reason: "Run the sample command in a terminal." });
  assert.equal(await shown(), BACKUP_KEY_PAGE);
  now = status({ confirmedAt: "2026-01-02T12:00:00Z" });
  assert.equal(await shown(), null);
  now = status({ available: false });
  assert.equal(await shown(), null);
  now = status();
  isAdmin = false;
  assert.equal(await shown(), null);
});
