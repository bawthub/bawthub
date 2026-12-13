import assert from "node:assert/strict";
import test from "node:test";

import { freshnessTimestamp, partOfService } from "./systemHealth";

const services = [
  { slug: "app", target: "core.app" },
  { slug: "voice", target: "web.backend" },
  { slug: "dev", target: "web.frontend" },
];
const http = (target: string, config = {}) => ({ kind: "http" as const, target, config });

test("partOfService ties inside checks to the service they test", () => {
  assert.equal(partOfService(http("{llm}/v1/health"), [...services, { slug: "llm", target: "llm-bawt.app" }]), "llm");
  assert.equal(partOfService(http("http://backend:80/v1/health"), services), "voice");
  assert.equal(partOfService(http("http://frontend:5173/api", { requiresService: "web.frontend" }), services), "dev");
});

test("partOfService leaves outside addresses, unknown or ambiguous hosts and non-http checks alone", () => {
  assert.equal(partOfService(http("http://192.0.2.10:8000/health"), services), null);
  assert.equal(partOfService(http("http://backend:80/"), [...services, { slug: "other", target: "other.backend" }]), null);
  assert.equal(partOfService(http("not a url"), services), null);
  assert.equal(partOfService({ kind: "service", target: "core.app", config: {} }, services), null);
  assert.equal(partOfService(http("http://x:1/", { requiresService: "missing.svc" }), services), null);
});

test("freshnessTimestamp reports the timestamp a freshness rule reads", () => {
  const config = { freshness: { path: "newest", maxAgeSeconds: 60 } };
  assert.equal(freshnessTimestamp({ newest: "2026-01-02T03:04:05Z" }, config), "2026-01-02T03:04:05.000Z");
  assert.equal(freshnessTimestamp({ newest: 1767323045 }, config), "2026-01-02T03:04:05.000Z");
  assert.equal(freshnessTimestamp({}, config), null);
  assert.equal(freshnessTimestamp({ newest: 5 }, { freshness: { path: "newest", maxAgeSeconds: 60, value: "age" as const } }), null);
  assert.equal(freshnessTimestamp({ newest: "2026-01-02T03:04:05Z" }, {}), null);
});
