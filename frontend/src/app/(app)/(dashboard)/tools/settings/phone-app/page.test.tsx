import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { UPDATES_KEY } from "../updates/useUpdatesView";
import type { ShellCapability } from "@/lib/nativeShell";
import { DownloadCard } from "./page";

const card = (phone: string, server: string, capabilities: ShellCapability[] = []) =>
  renderToStaticMarkup(
    <DownloadCard
      build={{ available: true, versionName: server }}
      shell={{ shellApi: 1, appVersion: phone, platform: "android", capabilities, callSupported: true }}
    />,
  );

test("an update is offered only when the server's app is newer than the phone's (TASK-4257)", () => {
  for (const [phone, server] of [["1.0.32", "1.0.56"], ["1.0.9", "1.0.32"]]) {
    const html = card(phone, server);
    assert.match(html, new RegExp(`This phone has version ${phone}\\. Download to update\\.`));
    assert.match(html, /href="\/api\/shell\/app\/download"/);
  }

  const same = card("1.0.56", "1.0.56");
  assert.match(same, /on this version/);
  assert.doesNotMatch(same, /ownload/);

  for (const [phone, server] of [["1.0.56", "1.0.32"], ["1.0.32", "1.0.9"]]) {
    const html = card(phone, server);
    assert.match(html, new RegExp(`This phone has version ${phone}, which is newer\\.`));
    assert.doesNotMatch(html, /ownload/);
  }
});

test("an app that can't install its own update opens the browser for it (TASK-4703)", () => {
  const html = card("1.0.58", "1.0.59", ["updateApp"]);
  assert.match(html, /<button[^>]*>.*Update in browser/);
  assert.doesNotMatch(html, /href="\/api\/shell\/app\/download"/);
  assert.doesNotMatch(card("1.0.59", "1.0.59", ["updateApp"]), /Update in browser/);
});

test("the download waits until the phone has an address it can open (TASK-4376)", async (t) => {
  const { default: PhoneAppSettingsPage } = await import("./page");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "http://localhost:3000" } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => client.clear());
  client.setQueryData(["shell-app-build"], { available: true, versionName: "1.0.56" });
  const page = () => renderToStaticMarkup(
    <MemoryRouter><QueryClientProvider client={client}><PhoneAppSettingsPage /></QueryClientProvider></MemoryRouter>);
  const download = /href="\/api\/shell\/app\/download"/;
  const awayLinks = (html: string) => html.split("#away-from-home").length - 1;

  const pending = page();
  assert.equal(awayLinks(pending), 0);
  assert.match(pending, /Checking address…/);
  assert.doesNotMatch(pending, download);

  await client.prefetchQuery({ queryKey: UPDATES_KEY, queryFn: () => Promise.reject(new Error("Offline")) });
  // A render on its own would start over; the page on screen keeps the failure until Retry.
  client.setQueryDefaults(UPDATES_KEY, { retryOnMount: false });
  const failed = page();
  assert.match(failed, /This install&#x27;s address couldn&#x27;t be loaded/);
  assert.match(failed, /Retry/);
  assert.doesNotMatch(failed, download);

  client.setQueryData(UPDATES_KEY, { address: { origin: "http://localhost:3000" } });
  const needed = page();
  assert.match(needed, /can&#x27;t open this BawtHub yet/);
  assert.match(needed, /configure --managed-https/);
  assert.doesNotMatch(needed, download);
  assert.doesNotMatch(needed, /localhost|127\.0\.0\.1/);
  assert.equal(awayLinks(needed), 0);

  client.setQueryData(UPDATES_KEY, { address: { origin: "https://hub.example.test" } });
  const ready = page();
  assert.match(ready, download);
  assert.match(ready, /open <span[^>]*>https:\/\/hub\.example\.test<\/span>/);
  assert.match(ready, /Settings › Phone app/);
  assert.equal(awayLinks(ready), 1);

  // The steps don't depend on the Android download (TASK-4508).
  client.setQueryData(["shell-app-build"], { available: false });
  const noDownload = page();
  assert.doesNotMatch(noDownload, download);
  assert.equal(awayLinks(noDownload), 1);
});
