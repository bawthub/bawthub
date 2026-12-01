import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CredentialIntegrationCard from "./CredentialIntegrationCard";
import type { IntegrationDescriptor } from "./api";

const base: IntegrationDescriptor = {
  id: "unraid", label: "Unraid", description: "", requirements: "", setup_url: "", auth_method: "credentials",
  configured: false, scopes: [], admin_scopes: [], limitations: "", reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "", redirect_uri: "", has_client_secret: false },
  connection: { connected: false, account: null, status: "disconnected", connected_at: null },
  fields: [
    { name: "url", label: "Server URL", kind: "url", required: true, placeholder: "https://unraid.example", value: "" },
    { name: "api_key", label: "API key", kind: "secret", required: true, placeholder: "", set: false },
  ],
  requires_one_of: [],
};

test("Unconfigured card asks for every required field and offers no removal", () => {
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={base} onChanged={async () => {}} />);
  assert.match(html, /Server URL/);
  assert.match(html, /API key/);
  assert.equal(html.match(/required=""/g)?.length, 2);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /Remove Unraid/);
});

test("Configured card shows the saved URL, marks the key saved and lets it be left blank", () => {
  const item: IntegrationDescriptor = {
    ...base, configured: true,
    connection: { ...base.connection, connected: true, status: "connected" },
    fields: [
      { name: "url", label: "Server URL", kind: "url", required: true, placeholder: "", value: "https://unraid.example" },
      { name: "api_key", label: "API key", kind: "secret", required: true, placeholder: "", set: true },
    ],
  };
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={item} onChanged={async () => {}} />);
  assert.match(html, /value="https:\/\/unraid.example"/);
  assert.match(html, /Saved/);
  assert.match(html, /Leave blank to keep the saved value/);
  // Only the URL stays required; the stored key may be left blank.
  assert.equal(html.match(/required=""/g)?.length, 1);
  assert.match(html, /Remove Unraid/);
});

test("A connection managed elsewhere shows a notice instead of the form", () => {
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={{ ...base, managed_elsewhere: true }} onChanged={async () => {}} />);
  assert.match(html, /set up another way/);
  assert.doesNotMatch(html, /<form|<input|Remove Unraid/);
});

test("Either-or fields are explained", () => {
  const item: IntegrationDescriptor = {
    ...base, id: "azure-speech", label: "Azure Speech",
    fields: [
      { name: "region", label: "Region", kind: "text", required: false, placeholder: "", value: "" },
      { name: "endpoint", label: "Endpoint URL", kind: "url", required: false, placeholder: "", value: "" },
      { name: "key", label: "Key", kind: "secret", required: true, placeholder: "", set: false },
    ],
    requires_one_of: ["region", "endpoint"],
  };
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={item} onChanged={async () => {}} />);
  assert.match(html, /at least one of: Region or Endpoint URL/);
  assert.match(html, /Region \(optional\)/);
});
