import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { markup } from "./testRender";
import { parseBrowser, parseSnapshot, type SnapshotNode } from "./browserResults";
import { parseAttachment, parseCrawlPage, parseMemoryList, parseWebSearch, plainSnippet, uploadUrl } from "./webMediaResults";
import { parseMemorySources, parseProfileReply } from "./mediaHomeResults";
import * as F from "./browserWebMediaFixtures";

const FALLBACK = <div data-generic-fallback="1">generic body</div>;

function pw(tool: string, result: unknown, args: unknown = {}, extra: Partial<ToolActivityCall> = {}): ToolActivityCall {
  return { key: tool, name: tool, turnId: "t", messageId: "m", index: 1, iteration: 1, createdAt: "2026-10-20T10:00:00Z",
    status: "completed", arguments: args, result, ...extra };
}

function render(c: ToolActivityCall, expanded = false): string {
  const id = toolResultRendererId(c.name);
  assert.ok(id, `${c.name} has a renderer`);
  const Body = TOOL_RESULT_BODIES[id];
  return markup(<Body call={c} expanded={expanded} fallback={FALLBACK} />);
}

test("browser, web, memory and media tools resolve on any prefix; neighbours do not", () => {
  for (const name of ["mcp__playwright__browser_navigate", "browser_take_screenshot", "mcp__x__browser_run_code_unsafe",
    "mcp__bawthub__web_search", "WebSearch", "web_search", "mcp__crawl4ai__md", "mcp__bawthub__memory_search_all",
    "memory_search", "mcp__bawthub__memory_store", "mcp__bawthub__attachment_get", "mcp__bawthub__speech_generate",
    "mcp__bawthub__generate_image"]) {
    assert.ok(toolResultRendererId(name), name);
  }
  assert.equal(toolResultRendererId("mcp__bawthub__memory_delete"), undefined);
  for (const name of ["mcp__bawthub__media_lookup", "mcp__bawthub__media_add", "mcp__bawthub__media_queue", "mcp__bawthub__media_history",
    "mcp__bawthub__media_library_stats", "mcp__bawthub__media_pipeline_status", "mcp__bawthub__home_audio_devices", "mcp__bawthub__home_audio_enqueue",
    "mcp__bawthub__home_audio_status", "mcp__bawthub__home_audio_cancel", "mcp__bawthub__profile", "mcp__tenant__memory_list_sources"]) {
    assert.ok(toolResultRendererId(name), name);
  }
  assert.equal(toolResultRendererId("mcp__bawthub__working_memory_list"), "working_memory_list", "existing renderer unchanged");
});

test("Playwright sections parse through the untrusted envelope", () => {
  const nav = parseBrowser(F.NAVIGATE);
  assert.equal(nav?.pageTitle, "Example App");
  assert.equal(nav?.pageUrl, "https://app.example.com/chat?bot=bot-a");
  assert.deepEqual(parseBrowser(F.RUN_CODE)?.json?.value, { viewport: 390, dragDelta: -30, captionBelow: true });
  assert.equal(parseBrowser(F.SNAPSHOT)?.console, "19 errors, 0 warnings");
  assert.equal(parseBrowser("not markdown"), null);
});

test("snapshot tree drops ref hints and keeps quoted colons, links and text", () => {
  const tree = parseSnapshot(parseBrowser(F.SNAPSHOT)?.snapshot);
  const [root] = tree.roots;
  assert.equal(root.label, "generic");
  const [banner, main] = root.children;
  assert.equal(banner.children[1].label, 'link "Example"');
  assert.equal(banner.children[1].url, "https://www.example.com");
  assert.equal(main.children[0].label, 'heading "Console: 2TB"');
  assert.equal(main.children[1].text, "In stock now");
  assert.equal(tree.total, 8);
  assert.equal(parseSnapshot(parseBrowser(F.SNAPSHOT)?.snapshot, 3).dropped, 5);
});

test("browser header summaries say what happened", () => {
  const summary = (tool: string, result: unknown, args: unknown = {}) => toolResultSummary(pw(`mcp__playwright__${tool}`, result, args));
  assert.equal(summary("browser_navigate", F.NAVIGATE), "Example App");
  assert.equal(summary("browser_take_screenshot", F.SCREENSHOT), "Screenshot of viewport");
  assert.equal(summary("browser_run_code_unsafe", F.RUN_CODE), "Returned 3 fields");
  assert.equal(summary("browser_evaluate", F.EVALUATE_ROWS), "Returned 2 items");
  assert.equal(summary("browser_evaluate", F.EVALUATE_STRING), "Example App");
  assert.equal(summary("browser_evaluate", F.EVALUATE_UNDEFINED), "No value returned");
  assert.equal(summary("browser_resize", F.RESIZE, { width: 390, height: 844 }), "390 × 844");
  assert.equal(summary("browser_click", F.CLICK, { element: "Debug tab" }), "Debug tab");
  assert.equal(summary("browser_console_messages", F.CONSOLE), "Total messages: 3 (Errors: 2, Warnings: 0)");
  assert.equal(summary("browser_network_requests", F.NETWORK), "2 requests");
  assert.equal(summary("browser_tabs", F.TABS), "2 tabs");
  assert.equal(summary("browser_snapshot", F.SNAPSHOT), "Console - Example Shop");
});

test("browser bodies show the data, not a JSON tree", () => {
  const nav = render(pw("mcp__playwright__browser_navigate", F.NAVIGATE));
  assert.match(nav, /Example App/);
  assert.match(nav, /href="https:\/\/app\.example\.com\/chat\?bot=bot-a"/);
  assert.doesNotMatch(nav, /data-generic-fallback/);

  const rows = render(pw("mcp__playwright__browser_evaluate", F.EVALUATE_ROWS));
  assert.match(rows, /<table/);
  assert.match(rows, /<th[^>]*>paneW<\/th>/);
  assert.match(rows, /1100/);

  const fields = render(pw("mcp__playwright__browser_run_code_unsafe", F.RUN_CODE));
  assert.match(fields, /<dt[^>]*>dragDelta<\/dt><dd[^>]*>-30<\/dd>/);
  assert.doesNotMatch(fields, /Ran Playwright code/, "code is the request; not repeated");

  const shot = render(pw("mcp__playwright__browser_take_screenshot", F.SCREENSHOT));
  assert.match(shot, /Screenshot of viewport · saved as a file; no image attached/, "an unstamped capture says so");
  const stampedShot = render(pw("mcp__playwright__browser_take_screenshot", F.SCREENSHOT, {}, {
    attachments: [{ assetId: "ma_01SHOT", kind: "image", urls: { original: "/x" } }] as unknown as ToolActivityCall["attachments"] }));
  assert.match(stampedShot, /Screenshot of viewport · image attached to this call/);
  assert.doesNotMatch(stampedShot, /shown below/);
  assert.doesNotMatch(shot, /playwright-mcp/, "no container path");

  const consoleHtml = render(pw("mcp__playwright__browser_console_messages", F.CONSOLE));
  assert.match(consoleHtml, />error</);
  assert.match(consoleHtml, /status of 401/);

  const network = render(pw("mcp__playwright__browser_network_requests", F.NETWORK));
  assert.match(network, />404</);
  assert.match(network, /1037 static requests not shown/);

  const click = render(pw("mcp__playwright__browser_click", F.CLICK));
  assert.match(click, /has-text\("Debug"\)/, "action-only tools show the step they ran");

  const snap = render(pw("mcp__playwright__browser_snapshot", F.SNAPSHOT));
  assert.match(snap, /Page structure · 8 elements/);
  assert.doesNotMatch(snap, /ref=e/);
});

test("errors, running calls and unreadable results keep the generic body", () => {
  assert.match(render(pw("mcp__playwright__browser_run_code_unsafe", F.RUN_CODE_ERROR, {}, { error: true })), /data-generic-fallback/);
  assert.match(render(pw("mcp__playwright__browser_navigate", F.NAVIGATE, {}, { status: "pending" })), /data-generic-fallback/);
  assert.match(render(pw("mcp__crawl4ai__md", F.CRAWL_TOO_LARGE)), /data-generic-fallback/);
  assert.match(render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_ERROR)), /data-generic-fallback/);
  assert.equal(toolResultSummary(pw("mcp__crawl4ai__md", F.CRAWL_TOO_LARGE)), null);
});

test("web searches render linked result rows with plain snippets", () => {
  assert.equal(plainSnippet("a <strong>b</strong> &amp; don&#x27;t"), "a b & don't");
  assert.equal(parseWebSearch(F.WEB_SEARCH)?.hits.length, 2);
  assert.equal(parseWebSearch(F.NATIVE_WEB_SEARCH)?.hits[1].url, "https://blog.example.com/stt");
  assert.equal(toolResultSummary(pw("mcp__bawthub__web_search", F.WEB_SEARCH)), "2 results for “console deal in stock”");
  assert.equal(toolResultSummary(pw("mcp__bawthub__web_search", F.WEB_SEARCH_EMPTY)), "No results for “nothing here”");
  assert.equal(toolResultSummary(pw("WebSearch", F.NATIVE_WEB_SEARCH)), "2 results for “streaming stt apple silicon”");
  const html = render(pw("mcp__bawthub__web_search", F.WEB_SEARCH));
  assert.match(html, /href="https:\/\/news\.example\.com\/console-deals"/);
  assert.match(html, /The Digital Edition is back in stock & don't wait\./);
  assert.match(html, /news\.example\.com/);
});

test("crawled pages show title, link and an excerpt", () => {
  assert.deepEqual(parseCrawlPage(F.CRAWL_MD)?.pages[0].title, "Changelog");
  assert.equal(toolResultSummary(pw("mcp__crawl4ai__md", F.CRAWL_MD)), "Changelog");
  const html = render(pw("mcp__crawl4ai__md", F.CRAWL_MD));
  assert.match(html, /href="https:\/\/docs\.example\.com\/changelog"/);
  assert.match(html, /Remove protocol-level sessions/);
});

test("memories render as fact rows; writes say what was stored", () => {
  assert.equal(parseMemoryList(F.MEMORY_SEARCH)?.length, 2);
  assert.deepEqual(parseMemoryList(F.MEMORY_SEARCH_EMPTY), []);
  assert.equal(toolResultSummary(pw("mcp__bawthub__memory_search", F.MEMORY_SEARCH, { query: "home lab" })), "2 memories for “home lab”");
  assert.equal(toolResultSummary(pw("memory_search", F.MEMORY_SEARCH_EMPTY, { query: "test" })), "No memories for “test”");
  const list = render(pw("mcp__bawthub__memory_search_all", F.MEMORY_SEARCH));
  assert.match(list, /home lab with servers named alpha and beta/);
  assert.match(list, /match 31%/);
  assert.match(list, />professional</);
  assert.equal(toolResultSummary(pw("mcp__bawthub__memory_store", F.MEMORY_STORE)), "Stored: Route commit decisions to the arbiter bot");
  assert.equal(toolResultSummary(pw("mcp__bawthub__memory_update", F.MEMORY_UPDATE)), "Updated: Disposable canary, delete after acceptance.");
  assert.match(render(pw("mcp__bawthub__memory_store", F.MEMORY_STORE)), /Stored/);
});

test("attachments, speech and generated images show the media", () => {
  assert.equal(uploadUrl("/v1/uploads/ma_01X"), "/api/chat/uploads/ma_01X");
  assert.equal(uploadUrl("https://evil.example.com/x"), undefined, "never loads off-app URLs");
  assert.equal(toolResultSummary(pw("mcp__bawthub__attachment_get", F.ATTACHMENT)), "2 images from TASK-11");
  const attachment = render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT));
  assert.match(attachment, /src="\/api\/chat\/uploads\/ma_01AAAAAAAAAAAAAAAAAAAAAAAA\/thumb"/);

  assert.equal(toolResultSummary(pw("mcp__bawthub__speech_generate", F.SPEECH, { text: "What is two plus two?" })), "“What is two plus two?” · 2.4 s");
  assert.match(render(pw("mcp__bawthub__speech_generate", F.SPEECH)), /<audio[^>]*src="\/api\/chat\/uploads\/ma_01CCCCCCCCCCCCCCCCCCCCCCCC"/);

  assert.equal(toolResultSummary(pw("mcp__bawthub__generate_image", F.IMAGE)), "A small robot mascot beside a wordmark on dark navy");
  const unstamped = render(pw("mcp__bawthub__generate_image", F.IMAGE));
  assert.match(unstamped, /src="\/api\/chat\/uploads\/ma_01DDDDDDDDDDDDDDDDDDDDDDDD\/thumb"/);
  const stamped = render(pw("mcp__bawthub__generate_image", F.IMAGE, {}, {
    attachments: [{ assetId: "ma_01DDDDDDDDDDDDDDDDDDDDDDDD", kind: "image", urls: { original: "/x" } }] as unknown as ToolActivityCall["attachments"] }));
  assert.doesNotMatch(stamped, /<img/, "the card already shows a stamped image");
});

/* Review round 1 */

function allNodes(nodes: SnapshotNode[]): SnapshotNode[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)]);
}

test("the snapshot cap never gives an omitted node's link or children to a retained node", () => {
  // main + 598 buttons + "Kept" = 600 retained; "Dropped" and its img are omitted.
  const tree = parseSnapshot(parseBrowser(F.capSnapshot(598))?.snapshot);
  const nodes = allNodes(tree.roots);
  assert.equal(nodes.length, 600);
  assert.equal(tree.dropped, 2);
  const [main] = tree.roots;
  assert.equal(main.url, undefined, "the dropped link's URL stays off its parent");
  assert.equal(nodes.find((node) => node.label === 'link "Kept"')?.url, "https://kept.example.com");
  assert.ok(!nodes.some((node) => /Dropped/.test(node.label)));
  assert.ok(!nodes.some((node) => node.url === "https://dropped.example.com"));
});

test("a snapshot section that is not a whole outline falls back", () => {
  assert.equal(parseBrowser(F.SNAPSHOT_PROSE), null);
  assert.equal(parseBrowser(F.SNAPSHOT_UNCLOSED), null);
  assert.match(render(pw("mcp__playwright__browser_snapshot", F.SNAPSHOT_PROSE)), /data-generic-fallback/);
});

test("null and undefined script results read differently", () => {
  assert.equal(toolResultSummary(pw("mcp__playwright__browser_evaluate", F.EVALUATE_NULL)), "Returned null");
  assert.equal(toolResultSummary(pw("mcp__playwright__browser_evaluate", F.EVALUATE_UNDEFINED)), "No value returned");
  assert.match(render(pw("mcp__playwright__browser_evaluate", F.EVALUATE_NULL)), />null</);
});

test("a multi-page crawl shows every page", () => {
  assert.equal(parseCrawlPage(F.CRAWL_MULTI)?.pages.length, 2);
  assert.equal(toolResultSummary(pw("mcp__crawl4ai__crawl", F.CRAWL_MULTI)), "2 pages");
  const html = render(pw("mcp__crawl4ai__crawl", F.CRAWL_MULTI));
  assert.match(html, /Page A/);
  assert.match(html, /Beta body/);
  assert.match(html, /href="https:\/\/docs\.example\.com\/b"/);
});

test("attachment items: failures are shown as failures, legacy refs as images, hosted refs listed not fetched", () => {
  assert.equal(toolResultSummary(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_ITEM_FAILED)), "Couldn't load: BawtHub returned 404");
  const failed = render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_ITEM_FAILED));
  assert.doesNotMatch(failed, /<img/);
  assert.match(failed, />failed</);
  assert.match(failed, /BawtHub returned 404/);

  assert.equal(toolResultSummary(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_LEGACY)), "1 image");
  assert.match(render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_LEGACY)), /<img[^>]*src="\/api\/uploads\/serve\/u1\/shot\.png"/);

  const hosted = render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_HOSTED));
  assert.doesNotMatch(hosted, /<img/, "a host-qualified ref is never fetched");
  assert.match(hosted, /not previewed here/);
  assert.equal(toolResultSummary(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_HOSTED)), "1 image");

  assert.equal(parseAttachment(F.ATTACHMENT_NO_IMAGES)?.items.length, 0);
  assert.equal(toolResultSummary(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_NO_IMAGES)), "No images from TASK-12");
  assert.match(render(pw("mcp__bawthub__attachment_get", F.ATTACHMENT_NO_IMAGES)), /this task has no images/);
});

test("media tools render titles, queues, history and totals; errors fall back", () => {
  const sum = (tool: string, result: unknown, args: unknown = {}) => toolResultSummary(pw(`mcp__bawthub__${tool}`, result, args));
  assert.equal(sum("media_lookup", F.MEDIA_LOOKUP), "2 matches for “Arrival”");
  const lookup = render(pw("mcp__bawthub__media_lookup", F.MEDIA_LOOKUP));
  assert.match(lookup, /Not in library/);
  assert.match(lookup, /116 min/);
  assert.doesNotMatch(lookup, /images\.example\.com/, "remote artwork is not fetched");

  assert.equal(sum("media_pipeline_status", F.MEDIA_PIPELINE), "Downloading · Sample Show");
  const pipeline = render(pw("mcp__bawthub__media_pipeline_status", F.MEDIA_PIPELINE));
  assert.match(pipeline, /43%/);
  assert.match(pipeline, /8\.5 GB/);
  assert.match(pipeline, /Download folder imported/);

  assert.equal(sum("media_queue", F.MEDIA_QUEUE), "18 downloads queued");
  const queue = render(pw("mcp__bawthub__media_queue", F.MEDIA_QUEUE));
  assert.match(queue, /Import pending/);
  assert.match(queue, /12 more items not listed/);

  assert.equal(sum("media_history", F.MEDIA_HISTORY), "2 events");
  assert.match(render(pw("mcp__bawthub__media_history", F.MEDIA_HISTORY)), /Download failed/);

  assert.equal(sum("media_library_stats", F.MEDIA_STATS), "75 series · 392 movies");
  const stats = render(pw("mcp__bawthub__media_library_stats", F.MEDIA_STATS));
  assert.match(stats, /<th[^>]*>Movies<\/th>/);
  assert.match(stats, /4\.5 TB free/);

  assert.equal(sum("media_add", F.MEDIA_ADD), "Added Arrival (2016)");
  assert.equal(sum("media_add", F.MEDIA_ADD_ERROR), null);
  assert.match(render(pw("mcp__bawthub__media_add", F.MEDIA_ADD_ERROR)), /data-generic-fallback/);
});

test("home audio shows speakers and announcements with their audio", () => {
  assert.equal(toolResultSummary(pw("mcp__bawthub__home_audio_devices", F.SPEAKERS)), "2 speakers");
  const speakers = render(pw("mcp__bawthub__home_audio_devices", F.SPEAKERS));
  assert.match(speakers, /Kitchen Display/);
  assert.doesNotMatch(speakers, /tts\/voices/);

  assert.equal(toolResultSummary(pw("mcp__bawthub__home_audio_status", F.ANNOUNCEMENT)), "Completed on Sunroom display");
  const job = render(pw("mcp__bawthub__home_audio_status", F.ANNOUNCEMENT));
  assert.match(job, /The build is ready\./);
  assert.match(job, /<audio[^>]*src="\/api\/chat\/uploads\/ma_01EEEEEEEEEEEEEEEEEEEEEEEE"/);
  assert.match(render(pw("mcp__bawthub__home_audio_status", F.ANNOUNCEMENT_MISSING)), /data-generic-fallback/);
});

test("profile replies and memory sources read as sentences and rows", () => {
  assert.equal(parseProfileReply(F.PROFILE_SET), "Set [preference] work_cadence = One thing at a time.");
  assert.equal(toolResultSummary(pw("mcp__bawthub__profile", F.PROFILE_SUMMARY_EMPTY)), "No profile data found for bot 'bot-b'.");
  assert.equal(parseProfileReply("content=[{'type': 'text'}] structured_content={}"), null);

  assert.equal(parseMemorySources(F.MEMORY_SOURCES)?.length, 3);
  assert.equal(toolResultSummary(pw("mcp__bawthub__memory_list_sources", F.MEMORY_SOURCES)), "3 sources · 2 with memories");
  const collapsed = render(pw("mcp__bawthub__memory_list_sources", F.MEMORY_SOURCES));
  assert.doesNotMatch(collapsed, />bot-b</);
  assert.match(collapsed, /1 empty source hidden/);
  assert.match(render(pw("mcp__bawthub__memory_list_sources", F.MEMORY_SOURCES), true), />bot-b</);
});

test("x_search posts render as linked rows on the web search view", () => {
  assert.equal(toolResultRendererId("mcp__bawthub__x_search"), "web_search");
  assert.equal(toolResultSummary(pw("mcp__bawthub__x_search", F.X_SEARCH)), "1 result for “from:example_dev reset”");
  const html = render(pw("mcp__bawthub__x_search", F.X_SEARCH));
  assert.match(html, /href="https:\/\/x\.com\/i\/status\/1"/);
  assert.match(html, /<span class="font-medium">Day 23\/ Today is a reset &(amp;)? more soon\.<\/span>/);
  assert.match(html, />2026-10-28 · 10 likes</, "date and likes, not the post text again");
  assert.match(html, /Searched with x/);
});

test("preview polish: nested results read as fields, container log paths and repeated requests are hidden", () => {
  const nav = render(pw("mcp__playwright__browser_navigate", F.NAVIGATE_EVENTS));
  assert.doesNotMatch(nav, /playwright-mcp/, "no container log path");
  assert.doesNotMatch(nav, />Events</, "an Events section left empty is dropped");
  assert.doesNotMatch(nav, /page\.goto/, "navigate's code is its request");

  const mixed = render(pw("mcp__playwright__browser_run_code_unsafe", F.RUN_CODE_MIXED));
  assert.match(mixed, /<dt[^>]*>names<\/dt><dd[^>]*>alpha, beta<\/dd>/);
  assert.match(mixed, /<dt[^>]*>missing<\/dt><dd[^>]*><span[^>]*>none<\/span><\/dd>/);
  assert.match(mixed, /<dt[^>]*>w<\/dt><dd[^>]*>390<\/dd>/, "a small nested object becomes fields");
  assert.match(mixed, /<table/, "a nested row list becomes a table");
  assert.doesNotMatch(mixed, /<pre/);
});

test("queue headline: a downloader-only job counts, and a failed service is not reported empty", () => {
  const queue = (value: unknown) => toolResultSummary(pw("mcp__bawthub__media_queue", JSON.stringify(value)));
  const sab = { paused: false, items: [{ kind: "sab_slot", title: "Standalone.Download", status: "Downloading", percentage: 40 }] };
  assert.equal(queue({ sonarr: { total: 0, items: [] }, radarr: { total: 0, items: [] }, sabnzbd: sab, errors: {} }), "1 download in the downloader");
  assert.equal(queue({ sonarr: null, radarr: { total: 0, items: [] }, sabnzbd: null, errors: { sonarr: "timeout" } }), "Couldn't check series");
  assert.equal(queue({ sonarr: null, radarr: { total: 2, items: [] }, sabnzbd: null, errors: { sonarr: "timeout" } }), "2 downloads queued · couldn't check series");
  assert.equal(queue({ sonarr: { total: 0, items: [] }, radarr: { total: 0, items: [] }, sabnzbd: { items: [] }, errors: {} }), "Nothing queued");
});
