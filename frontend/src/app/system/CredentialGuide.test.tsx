import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ProviderCheckDetail, SystemHealthPayload } from "@/lib/systemHealth";
import { systemHealthAlerts, systemHealthView } from "@/lib/systemHealthView";
import CredentialGuide, { needsCredentialGuide } from "./CredentialGuide";

const expiring = (over: Partial<ProviderCheckDetail> = {}): ProviderCheckDetail => ({
  id: "release-dispatch", label: "Release dispatch", state: "warning",
  detail: "API key expires on Dec 8, 2026; create a new one and paste it in before then.",
  expires_at: Date.parse("2026-12-08T00:00:00Z"), last_refresh_at: null, fix: "reconnect", endpoint: false,
  category: "deploy", description: "Starts release workflows.",
  credential_help: "Fine-grained token with Actions: Read and write.", setup_url: "https://example.com/tokens/new",
  ...over,
});

const render = (provider: ProviderCheckDetail) =>
  renderToStaticMarkup(<MemoryRouter><CredentialGuide provider={provider} /></MemoryRouter>);

test("an expiring key says what it is for, how to make a new one and where to paste it (TASK-2728)", () => {
  const html = render(expiring());
  assert.match(html, /Starts release workflows\./);
  assert.match(html, /Fine-grained token with Actions: Read and write\./);
  assert.match(html, /href="https:\/\/example\.com\/tokens\/new"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /href="\/settings\/integrations#integration-accounts-deploy"/);
});

test("a non-web setup URL is dropped but the paste link stays", () => {
  const html = render(expiring({ setup_url: "javascript:alert(1)" }));
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /Paste it in Settings/);
});

test("only credentials that need replacing get a guide", () => {
  assert.equal(needsCredentialGuide(expiring()), true);
  assert.equal(needsCredentialGuide(expiring({ state: "broken" })), true);
  assert.equal(needsCredentialGuide(expiring({ state: "ok" })), false);
  assert.equal(needsCredentialGuide(expiring({ endpoint: true, state: "broken" })), false);
  assert.equal(needsCredentialGuide(undefined), false);
});

test("the bell alert carries the provider guide for its check", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const data = {
    status: "degraded", checkedAt: new Date(now).toISOString(), summary: { ok: 0, degraded: 1, down: 0 },
    checks: [{ slug: "provider.release-dispatch", name: "Release dispatch", group: "Providers", kind: "provider",
      status: "degraded", critical: true, reason: expiring().detail, latencyMs: null, since: null, provider: expiring() }],
  } as unknown as SystemHealthPayload;
  const [alert] = systemHealthAlerts(systemHealthView(data, false, now));
  assert.equal(alert.provider?.setup_url, "https://example.com/tokens/new");
  assert.equal(alert.reason, expiring().detail);
});
