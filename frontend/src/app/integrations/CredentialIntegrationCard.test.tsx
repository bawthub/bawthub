import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CredentialIntegrationCard from "./CredentialIntegrationCard";
import { integrationStatus } from "./IntegrationConnections";
import type { IntegrationDescriptor } from "./api";

const base: IntegrationDescriptor = {
  id: "sample", label: "Sample", description: "", requirements: "", setup_url: "", auth_method: "credentials",
  configured: false, scopes: [], admin_scopes: [], limitations: "", reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "", redirect_uri: "", has_client_secret: false },
  connection: { connected: false, account: null, status: "disconnected", connected_at: null },
  fields: [
    { name: "url", label: "Server URL", kind: "url", required: true, placeholder: "https://sample.example", value: "" },
    { name: "api_key", label: "API key", kind: "secret", required: true, placeholder: "", set: false },
  ],
  requires_one_of: [],
};

test("Unconfigured card asks for every required field and offers no removal", () => {
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={base} onChanged={async () => {}} />);
  assert.match(html, /Server URL/);
  assert.match(html, /API key/);
  assert.equal(html.match(/required=""/g)?.length, 2);
  assert.match(html, /<input[^>]*data-secret-field=""/);
  assert.doesNotMatch(html, /type="password"/);
  assert.doesNotMatch(html, /Remove Sample/);
});

const calendar: IntegrationDescriptor = {
  ...base, id: "calendar", label: "Calendar",
  fields: [{ name: "link", label: "Private calendar link", kind: "secret", required: true, placeholder: "", set: false }],
};

test("The calendar steps use the secret address, and show until a link works", () => {
  const render = (item: IntegrationDescriptor) => renderToStaticMarkup(<CredentialIntegrationCard item={item} onChanged={async () => {}} />);
  const steps = /Secret address in iCal format/;
  const fresh = render(calendar);
  assert.match(fresh, steps);
  assert.match(fresh, /Anyone with this link can read the calendar/);
  assert.doesNotMatch(fresh, /make available to public/i);
  const connection = { ...base.connection, connected: true, status: "connected" };
  assert.doesNotMatch(render({ ...calendar, configured: true, connection }), steps);
  const broken: IntegrationDescriptor = { ...calendar, configured: true, connection: { ...connection, meta: { link_error: "calendar_link_refused" } } };
  assert.match(render(broken), steps);
  assert.match(render(broken), /doesn(&#x27;|’|')t work any more/);
  assert.equal(integrationStatus(broken).label, "Link not working");
});

test("A limit on the service is explained above its fields", () => {
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={{ ...base, limitations: "No new keys." }} onChanged={async () => {}} />);
  assert.ok(html.indexOf("No new keys.") > 0 && html.indexOf("No new keys.") < html.indexOf("<input"));
});

test("Configured card shows the saved URL, marks the key saved and lets it be left blank", () => {
  const item: IntegrationDescriptor = {
    ...base, configured: true,
    connection: { ...base.connection, connected: true, status: "connected" },
    fields: [
      { name: "url", label: "Server URL", kind: "url", required: true, placeholder: "", value: "https://sample.example" },
      { name: "api_key", label: "API key", kind: "secret", required: true, placeholder: "", set: true },
    ],
  };
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={item} onChanged={async () => {}} />);
  assert.match(html, /value="https:\/\/sample.example"/);
  assert.match(html, /Saved/);
  assert.match(html, /Leave blank to keep the saved value/);
  // Only the URL stays required; the stored key may be left blank.
  assert.equal(html.match(/required=""/g)?.length, 1);
  assert.match(html, /Remove Sample/);
});

test("A connection managed elsewhere shows a notice instead of the form", () => {
  const html = renderToStaticMarkup(<CredentialIntegrationCard item={{ ...base, managed_elsewhere: true }} onChanged={async () => {}} />);
  assert.match(html, /set up another way/);
  assert.doesNotMatch(html, /<form|<input|Remove Sample/);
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
