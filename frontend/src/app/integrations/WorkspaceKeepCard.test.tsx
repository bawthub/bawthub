import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import WorkspaceKeepCard from "./WorkspaceKeepCard";
import type { IntegrationDescriptor } from "./api";

const item: IntegrationDescriptor = {
  id: "google-keep", label: "Google Keep · Workspace", description: "", requirements: "", setup_url: "",
  auth_method: "service_account_delegation", configured: true, scopes: ["https://www.googleapis.com/auth/keep"],
  admin_scopes: [], limitations: "", reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "legacy.apps.googleusercontent.com", redirect_uri: "", has_client_secret: true },
  workspace: { configured: true, client_id: "123456789", client_email: "fixture-service@workspace.example.test", subject: "operator@example.com" },
  workspace_admin_scopes: ["https://www.googleapis.com/auth/keep"],
  connection: { connected: false, account: null, status: "disconnected", connected_at: null },
};

test("Workspace card presents delegation setup rather than browser OAuth", () => {
  const html = renderToStaticMarkup(<WorkspaceKeepCard item={item} onChanged={async () => {}} />);
  assert.match(html, /Workspace domains only/);
  assert.match(html, /123456789/);
  assert.match(html, /Verify Keep access/);
  assert.match(html, /domain-wide authority/);
  assert.doesNotMatch(html, /Continue with Google|legacy.apps.googleusercontent.com/);
});

test("Unconfigured Workspace card requests a key and target without echoing old secrets", () => {
  const html = renderToStaticMarkup(<WorkspaceKeepCard item={{ ...item, workspace: { configured: false } }} onChanged={async () => {}} />);
  assert.match(html, /Workspace user email/);
  assert.match(html, /Service-account JSON key/);
  assert.match(html, /Save Workspace configuration/);
  assert.match(html, /Do not paste it into chat/);
});
