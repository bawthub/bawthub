import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OAuthIntegrationPanel from "./OAuthIntegrationPanel";
import type { IntegrationDescriptor } from "./api";

(globalThis as { window?: unknown }).window ??= { location: { origin: "https://app.example.com" } };

const youtube: IntegrationDescriptor = {
  id: "youtube", label: "YouTube", description: "", requirements: "Sign in with the channel owner.",
  setup_url: "https://developers.google.com/youtube", auth_method: "oauth_redirect", configured: true,
  scopes: [], admin_scopes: [], limitations: "Uploads are always private.",
  setup_steps: ["Enable YouTube Data API v3.", "Add the callback URL."],
  reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "id.apps.googleusercontent.com", redirect_uri: "https://app.example.com/api/chat/proxy/v1/integrations/youtube/callback", has_client_secret: true },
  connection: { connected: false, account: null, status: "disconnected", connected_at: null },
};

test("YouTube shows its own setup steps and callback, not Keep's delegation guide", () => {
  const html = renderToStaticMarkup(<OAuthIntegrationPanel item={youtube} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.match(html, /Enable YouTube Data API v3/);
  assert.match(html, /integrations\/youtube\/callback/);
  assert.match(html, /Continue with Google/);
  assert.doesNotMatch(html, /domain-wide delegation|Keep/);
});

test("A connected YouTube channel hides the setup steps and offers Reconnect YouTube", () => {
  const item = { ...youtube, connection: { ...youtube.connection, connected: true, status: "connected", account: "Sample Channel" } };
  const html = renderToStaticMarkup(<OAuthIntegrationPanel item={item} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.match(html, /Connected · Sample Channel/);
  assert.match(html, /Reconnect YouTube/);
  assert.doesNotMatch(html, /Enable YouTube Data API v3/);
});

test("An unconfigured YouTube client defaults the redirect to its own callback", () => {
  const item = { ...youtube, configured: false, client: { client_id: "", redirect_uri: "", has_client_secret: false } };
  const html = renderToStaticMarkup(<OAuthIntegrationPanel item={item} returnTo="/tools/settings/integrations" onChanged={async () => {}} />);
  assert.match(html, /value="https:\/\/app.example.com\/api\/chat\/proxy\/v1\/integrations\/youtube\/callback"/);
});
