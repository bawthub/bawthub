import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, Outlet, RouterProvider, type RouteObject } from "react-router-dom";
import { legacyRedirectTarget, NAVIGATION_CATALOG } from "@/lib/navigation/catalog";
import { redirect, resolvePage } from "./routeRedirects";

const legacyPage = redirect(({ pathname, search, hash }) => legacyRedirectTarget(pathname, search, hash));
const routes: RouteObject[] = [{
  element: <Outlet />,
  children: [
    { path: "settings", children: [{ index: true, element: <p>settings</p> }, { path: "phone-app", element: <p>phone</p> }] },
    { path: "ops", children: [{ index: true, ...redirect(() => "/ops/approvals") }, { path: "approvals", element: <p>approvals</p> }] },
    { path: "loop", ...redirect(() => "/loop") },
    { path: "docker", ...legacyPage },
    { path: "tools/*", ...legacyPage },
    { path: "tools", ...legacyPage },
    { path: "*", element: <p>missing</p> },
  ],
}];

test("a guessed /tools address opens the real page or none, never Approvals (TASK-4663)", () => {
  assert.equal(resolvePage(routes, "/tools/settings/phone-app?a=1#b"), "/settings/phone-app?a=1#b");
  for (const path of ["/tools/settings/nope", "/tools/nope", "/tools/tools/nope", "/nope", "/Docker"]) {
    assert.equal(resolvePage(routes, path), null, path);
  }
});

test("known old links and plain pages keep working, through every hop", () => {
  assert.equal(resolvePage(routes, "/tools"), "/ops/approvals");
  assert.equal(resolvePage(routes, "/tools/operations?job=7"), "/ops/approvals?tab=operations&job=7");
  assert.equal(resolvePage(routes, "/tools/settings"), "/settings");
  assert.equal(resolvePage(routes, "/settings/phone-app"), "/settings/phone-app");
});

test("a redirect loop is no page, not a hang", () => {
  assert.equal(resolvePage(routes, "/loop"), null);
});

test("a retired route with nowhere to go shows the not-found page", () => {
  const router = createMemoryRouter(routes, { initialEntries: ["/Docker"] });
  assert.match(renderToStaticMarkup(<RouterProvider router={router} />), /Page not found/);
});

test("every redirect in the route table is one resolvePage can follow", () => {
  // routes.tsx reads import.meta.env (Vite) at load, so guard its source instead.
  const source = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /<Navigate\b/);
  assert.match(source, /path: "tools\/\*", \.\.\.legacyPage/);
});

test("every catalog alias still leads to its page", () => {
  for (const page of NAVIGATION_CATALOG as readonly { path: string; aliases?: { from: string; to?: string }[] }[]) {
    for (const alias of page.aliases ?? []) assert.equal(legacyRedirectTarget(alias.from), alias.to ?? page.path);
  }
});
