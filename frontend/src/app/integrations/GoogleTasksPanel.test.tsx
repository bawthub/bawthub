import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GoogleTasksPanel, { ListRow, lastRunLabel } from "./GoogleTasksPanel";
import { googleTasksMessage, type GoogleTasksList } from "./googleTasksApi";
import type { IntegrationDescriptor } from "./api";

const item: IntegrationDescriptor = {
  id: "google-tasks", label: "Google Tasks", description: "", requirements: "", setup_url: "",
  auth_method: "oauth_redirect", configured: true, scopes: [], admin_scopes: [], limitations: "",
  reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "test.apps.googleusercontent.com", redirect_uri: "", has_client_secret: true },
  connection: { connected: true, account: "user@example.com", status: "connected", connected_at: null },
};
const source = { id: "s1", enabled: true, mode: "DELIVER" as const, deliveryBotId: null, projectId: null, baselined: true,
  running: false, lastRunAt: null, lastRunResult: null, imported: 3, importable: 2 };
const list = (over: Partial<GoogleTasksList> = {}): GoogleTasksList => ({ tasklistId: "l1", title: "Inbox", missing: false, source, ...over });
// Clearing the client drops its cache-collection timers, which would keep the test process alive.
const render = (node: React.ReactNode) => {
  const client = new QueryClient();
  try { return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>); }
  finally { client.clear(); }
};

test("an enabled delivering list shows mode, bot, project, import existing and the missing-bot hint", () => {
  const html = render(<ListRow list={list()} disabled={false} />);
  for (const text of ["Import and deliver", "Delivery bot", "No project", "Import existing", "Choose a bot; until then", "3 imported", "Not synced yet"]) {
    assert.ok(html.includes(text), text);
  }
});

test("a disabled list shows only its toggle; an unbaselined list explains the first sync", () => {
  const off = render(<ListRow list={list({ source: { ...source, enabled: false } })} disabled={false} />);
  assert.doesNotMatch(off, /Delivery bot|Import existing/);
  const fresh = render(<ListRow list={list({ source: { ...source, baselined: false, mode: "IMPORT_ONLY" } })} disabled={false} />);
  assert.match(fresh, /first sync records what&#x27;s already/);
  assert.doesNotMatch(fresh, /Import existing/);
});

test("layout uses container variants only", () => {
  const html = render(<GoogleTasksPanel item={item} returnTo="/tools/settings/integrations" onChanged={async () => {}} />)
    + render(<ListRow list={list()} disabled={false} />);
  assert.match(html, /@container/);
  assert.match(html, /@\[36rem\]:grid-cols-3/);
  assert.doesNotMatch(html, /(?:^|[\s"])(?:sm|md|lg|xl|2xl):/);
});

test("connected panel offers Sync now, Reconnect and Disconnect; unconfigured shows the OAuth client form", () => {
  const html = render(<GoogleTasksPanel item={item} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  for (const text of ["Sync now", "Reconnect", "Disconnect", "Connected as user@example.com"]) assert.ok(html.includes(text), text);
  Object.assign(globalThis, { window: { location: { origin: "https://bawthub.example.com" } } });
  const setup = render(<GoogleTasksPanel item={{ ...item, configured: false, client: { ...item.client, has_client_secret: false }, connection: { ...item.connection, connected: false } }} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.match(setup, /Save OAuth client/);
  assert.match(setup, /google-tasks\/callback/);
});

const delegable = { ...item, auth_methods: ["oauth_web", "service_account_delegation"], workspace_sources: ["google-keep"],
  workspace_admin_scopes: ["https://www.googleapis.com/auth/tasks.readonly"] };

test("a delegation-capable install offers both sign-in methods; a saved workspace key opens the Workspace path", () => {
  const off = { ...delegable, configured: false, client: { ...item.client, has_client_secret: false }, connection: { ...item.connection, connected: false } };
  const html = render(<GoogleTasksPanel item={off} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  for (const text of ["Sign in with Google", "Workspace service account"]) assert.ok(html.includes(text), text);
  const ws = render(<GoogleTasksPanel item={{ ...off, workspace: { configured: true, subject: "user@example.com" } } as IntegrationDescriptor} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.match(ws, /Verify Tasks access/);
  assert.match(ws, /tasks\.readonly/);
  assert.doesNotMatch(ws, /Save OAuth client/);
});

test("a delegated connection hides Reconnect and the OAuth form, and shows the Workspace details", () => {
  const conn = { ...delegable, workspace: { configured: true, subject: "user@example.com" },
    connection: { ...item.connection, auth_method: "service_account_delegation" } } as IntegrationDescriptor;
  const html = render(<GoogleTasksPanel item={conn} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.ok(html.includes("Workspace connection"));
  assert.doesNotMatch(html, /Reconnect|Save OAuth client|Danger zone/);
  assert.ok(html.includes("Sync now"));
});

test("an OAuth-only install shows no method switch", () => {
  const html = render(<GoogleTasksPanel item={{ ...item, connection: { ...item.connection, connected: false } }} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.doesNotMatch(html, /Workspace service account/);
});

test("last-run labels and bounded error messages", () => {
  const now = Date.parse("2026-11-18T12:00:00Z");
  assert.equal(lastRunLabel("2026-11-18T11:55:00Z", "ok", now), "Synced 5 min ago");
  assert.match(lastRunLabel("2026-11-18T10:00:00Z", "tasks_rate_limited", now), /^Failed 2 h ago: Google's Tasks rate limit/);
  assert.match(googleTasksMessage("bot_not_eligible"), /can't take delivered tasks/);
  assert.match(googleTasksMessage("unknown_code"), /failed/i);
});
