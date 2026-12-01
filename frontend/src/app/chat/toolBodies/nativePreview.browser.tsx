// Dev-only read-only fixture. No live tool invocation or API writes.
// await (await import('/src/app/chat/toolBodies/nativePreview.browser.tsx')).runNativePreviewBrowserTests(375)
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import type { ToolActivityCall } from "../activity/agentActivity";
import { EditBodyFullscreen, MultiEditBodyFullscreen, ReadBody } from "./NativeToolBodies";

export async function runNativePreviewBrowserTests(width = 375) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const record = (name: string, ok: boolean, detail: unknown) => results.push({ name, ok, detail });
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;max-height:100vh;overflow:auto;z-index:2147483647;background:#111;color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let root = createRoot(host);
  const frame = () => new Promise(requestAnimationFrame);
  const settle = async () => { await frame(); await frame(); };
  const render = async (node: React.ReactNode) => {
    flushSync(() => root.unmount());
    root = createRoot(host);
    flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
      <Suspense fallback={<p>Loading fixture…</p>}>{node}</Suspense>
    </ToolCardExpansionMemory></QueryClientProvider>));
    await settle();
  };
  const base: ToolActivityCall = {
    key: "native-med-fixture", toolUseId: "native-med-fixture", turnId: "fixture", messageId: "fixture",
    createdAt: "2026-10-31T00:00:00Z", index: 1, iteration: 1,
    name: "Write", arguments: { file_path: "/tmp/requested.ts", content: "REQUESTEDPAYLOAD\n".repeat(500) },
    result: "ACTUALRESPONSE", status: "completed",
  };
  try {
    for (const [name, args] of [
      ["Write", base.arguments],
      ["Edit", { file_path: "/tmp/requested.ts", old_string: "OLDREQUEST".repeat(500), new_string: "NEWREQUEST".repeat(500) }],
      ["MultiEdit", { file_path: "/tmp/requested.ts", edits: [{ old_string: "OLDREQUEST".repeat(500), new_string: "NEWREQUEST".repeat(500) }] }],
    ] as const) {
      await render(<ClaudeToolCallCard call={{ ...base, name, arguments: args }} defaultExpanded={false} groupViewLevel="preview" />);
      const body = host.querySelector<HTMLElement>(".tool-card-body")!;
      const response = body.querySelector<HTMLElement>('[data-tool-response="1"]')!;
      const bottom = response.getBoundingClientRect().bottom;
      record(`${name} actual Response fits Med before lazy requested change`, response.textContent?.includes("ACTUALRESPONSE") === true
        && bottom <= body.getBoundingClientRect().bottom && body.getBoundingClientRect().height <= 161
        && body.querySelector('[data-tool-requested-change="1"]')?.children.length === 1,
      { responseBottom: bottom, bodyBottom: body.getBoundingClientRect().bottom, bodyHeight: body.getBoundingClientRect().height });
      record(`${name} stays within narrow pane`, host.scrollWidth <= host.clientWidth,
        { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth });
      const requestSummary = body.querySelector<HTMLElement>('[data-tool-request="1"] summary')!;
      const minTarget = matchMedia("(max-width: 639px), (pointer: coarse)").matches ? 44 : 24;
      record(`${name} Request target matches compact/touch presentation`, requestSummary.getBoundingClientRect().height >= minTarget,
        { height: requestSummary.getBoundingClientRect().height, minTarget });
    }
    await render(<ReadBody call={{ ...base, name: "Read", arguments: { file_path: "/tmp/read.ts", offset: 7, limit: 11 },
      result: "1\tconst stored = 42;\n<system-reminder>EXACTSTOREDREMINDER</system-reminder>\n" }} />);
    host.querySelector<HTMLElement>('[data-tool-request="1"] summary')!.click();
    await settle();
    record("Request disclosure exposes full supplied range arguments", host.querySelector('[data-tool-request-full="1"]')?.textContent?.includes('"limit": 11') === true,
      host.querySelector('[data-tool-request-full="1"]')?.textContent);
    const rawButton = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === "Raw")!;
    rawButton.click();
    await settle();
    const raw = host.querySelector('[data-tool-raw="1"]');
    record("Raw retains exact stored line prefix and reminder omitted by Read display", raw?.textContent?.includes("1\tconst stored = 42;") === true
      && raw.textContent.includes("EXACTSTOREDREMINDER"), raw?.textContent);

    for (const Body of [EditBodyFullscreen, MultiEditBodyFullscreen]) {
      const call = { ...base, name: "Edit", arguments: { file_path: "/tmp/edit.ts", old_string: "OLDREQUEST", new_string: "NEWREQUEST",
        edits: [{ old_string: "OLDREQUEST", new_string: "NEWREQUEST" }] } };
      await render(<Body call={call} />);
      // The diff is lazy; wait a bounded interval for its module to load.
      for (let i = 0; i < 60 && !host.querySelector('[data-tool-requested-change="1"]'); i++) await frame();
      for (let i = 0; i < 60 && !host.textContent?.includes("NEWREQUEST"); i++) await frame();
      const response = host.querySelector('[data-tool-response="1"]');
      const change = host.querySelector<HTMLDetailsElement>('[data-tool-requested-change="1"]');
      record(`${Body.name} preserves result before visible requested diff`, response?.textContent?.includes("ACTUALRESPONSE") === true
        && change?.open === true && change.textContent?.includes("NEWREQUEST") === true,
      { response: response?.textContent, change: change?.textContent });
    }
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  }
  return { width, passed: results.filter(result => result.ok).length, total: results.length, results };
}
