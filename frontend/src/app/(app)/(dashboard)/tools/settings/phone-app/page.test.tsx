import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { UPDATES_KEY } from "../updates/useUpdatesView";
import type { ShellCapability } from "@/lib/nativeShell";
import AtHome, { deviceOf, type Device } from "./AtHome";
import type { AppBuild } from "@/app/nativeShell/appBuild";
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
  assert.match(needed, /Give this computer a free HTTPS address/);
  assert.match(needed, /Check for my address/);
  // Who runs the address, what goes public and the go-ahead all come before the command.
  assert.match(needed, /on Cloudflare.*look up the name.*local address.*Only run this if you agree.*configure --managed-https/s);
  assert.doesNotMatch(needed, download);
  assert.doesNotMatch(needed, /localhost|127\.0\.0\.1/);
  assert.equal(awayLinks(needed), 0);

  client.setQueryData(UPDATES_KEY, { address: { origin: "https://hub.example.test" } });
  const ready = page();
  assert.match(ready, download);
  assert.match(ready, />https:\/\/hub\.example\.test</);
  assert.match(ready, /Settings › Phone app/);
  assert.doesNotMatch(ready, /About this free address/);
  assert.equal(awayLinks(ready), 1);

  // The steps don't depend on the Android download (TASK-4508).
  client.setQueryData(["shell-app-build"], { available: false });
  const noDownload = page();
  assert.doesNotMatch(noDownload, download);
  assert.equal(awayLinks(noDownload), 1);
});

const home = (device: Device, build: Partial<AppBuild> = {}, free = true) => renderToStaticMarkup(
  <MemoryRouter><AtHome device={device} free={free} address="https://hub.example.test" onCheck={async () => ({ isError: false })}
    build={{ available: true, versionName: "1.0.56", ...build }} /></MemoryRouter>);

test("each device gets only its own steps (TASK-4727)", () => {
  const computer = home("computer");
  assert.match(computer, /Your address is ready.*https:\/\/hub\.example\.test.*About this free address/);
  assert.match(computer, /Save Android file to this computer \(v1\.0\.56\)/);

  const android = home("android");
  assert.match(android, /Download for Android.*file name matches BawtHub.*server address, enter:.*https:\/\/hub\.example\.test/);
  assert.match(home("android", { available: false }), /BawtHub releases page/);

  const iphone = home("iPhone", { phoneSignedIn: true });
  assert.match(iphone, /You&#x27;re signed in on this iPhone/);
  assert.doesNotMatch(iphone, /download|Android/);
});

test("a computer folds the steps away only once a phone has signed in (TASK-4727)", () => {
  const folded = home("computer", { phoneSignedIn: true });
  assert.match(folded, /Signed in.*Phone setup/);
  assert.doesNotMatch(folded, /Your address is ready/);
  assert.doesNotMatch(home("computer"), /Signed in/);
  // The phone in your hand still needs its steps.
  assert.match(home("android", { phoneSignedIn: true }), /Install BawtHub on Android/);
});

test("the steps follow the device, not the window", () => {
  const of = (userAgent: string, maxTouchPoints = 0) => deviceOf({ userAgent, maxTouchPoints });
  assert.equal(of("Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile"), "android");
  assert.equal(of("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", 5), "iPhone");
  assert.equal(of("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), "iPad");
  assert.equal(of("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "computer");
  assert.equal(of("Mozilla/5.0 (X11; Linux x86_64)", 10), "computer");
});
