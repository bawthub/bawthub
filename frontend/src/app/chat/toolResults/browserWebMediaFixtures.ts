/**
 * TASK-2622 fixtures: real tool_call_records result shapes (envelopes, block
 * order, section layout) with their content replaced by neutral sample data.
 */

/** Playwright/crawl4ai results arrive as content blocks wrapped in the untrusted-content envelope. */
export function untrusted(source: string, data: string): string {
  return JSON.stringify([
    { type: "text", text: JSON.stringify({ untrusted_content: true, source, data: { applies_to: "all tool output blocks" } }) },
    { type: "text", text: JSON.stringify({ untrusted_content: true, source, data }) },
  ]);
}

const pw = (tool: string, data: string) => untrusted(`mcp__playwright__${tool}`, data);

export const NAVIGATE = pw("browser_navigate",
  "### Ran Playwright code\n```js\nawait page.goto('https://app.example.com/chat?bot=bot-a');\n```\n### Page\n- Page URL: https://app.example.com/chat?bot=bot-a\n- Page Title: Example App");

export const SCREENSHOT = JSON.stringify([
  JSON.parse(pw("browser_take_screenshot", ""))[0],
  { type: "text", text: JSON.stringify({ untrusted_content: true, source: "mcp__playwright__browser_take_screenshot",
    data: "### Result\n- [Screenshot of viewport](../../../tmp/.playwright-mcp/page-2026-10-20T10-00-00-000Z.png)\n### Ran Playwright code\n```js\nawait page.screenshot({\n  path: '../../../tmp/.playwright-mcp/page-2026-10-20T10-00-00-000Z.png',\n  scale: 'css',\n  type: 'png'\n});\n```" }) },
  { type: "image", media_type: "image/jpeg", omitted: true },
]);

export const RUN_CODE = pw("browser_run_code_unsafe",
  "### Result\n{\"viewport\":390,\"dragDelta\":-30,\"captionBelow\":true}\n### Ran Playwright code\n```js\nawait (async (page) => { return { viewport: 390 }; })(page);\n```");

export const EVALUATE_ROWS = pw("browser_evaluate",
  "### Result\n[\n  {\n    \"paneW\": 340,\n    \"bubble\": 208,\n    \"seek\": 113\n  },\n  {\n    \"paneW\": 1100,\n    \"bubble\": 208,\n    \"seek\": 71\n  }\n]\n### Ran Playwright code\n```js\nawait page.evaluate('() => [...]');\n```");

export const EVALUATE_STRING = pw("browser_evaluate", "### Result\n\"Example App\"\n### Ran Playwright code\n```js\nawait page.evaluate('() => document.title');\n```");

export const EVALUATE_UNDEFINED = pw("browser_evaluate", "### Result\nundefined\n### Ran Playwright code\n```js\nawait page.evaluate('() => {}');\n```");

export const CONSOLE = pw("browser_console_messages",
  "### Result\nTotal messages: 3 (Errors: 2, Warnings: 0)\nReturning 2 messages for level \"error\"\n\n[ERROR] Failed to load resource: the server responded with a status of 400 () @ https://app.example.com/api/tools:0\n[ERROR] Failed to load resource: the server responded with a status of 401 () @ https://app.example.com/api/servers:0");

export const NETWORK = pw("browser_network_requests",
  "### Result\n1119. [POST] https://app.example.com/api/v1/tts/preview => [200] OK\n1120. [GET] https://app.example.com/api/missing => [404] Not Found\n\nNote: 1037 static requests not shown, run with \"static\" option to see them.");

export const TABS = pw("browser_tabs", "### Result\n- 0: (current) [Example App](https://app.example.com/)\n- 1: [](about:blank)");

export const CLICK = pw("browser_click", "### Ran Playwright code\n```js\nawait page.locator('[role=tab]:has-text(\"Debug\")').click();\n```");

export const RESIZE = pw("browser_resize", "### Ran Playwright code\n```js\nawait page.setViewportSize({ width: 390, height: 844 });\n```\n### Page\n- Page URL: about:blank");

export const SNAPSHOT = pw("browser_snapshot",
  "### Page\n- Page URL: https://shop.example.com/console\n- Page Title: Console - Example Shop\n- Console: 19 errors, 0 warnings\n### Snapshot\n```yaml\n- generic [active] [ref=e1]:\n  - banner [ref=e7]:\n    - button \"Skip to Main Content\" [ref=e9] [cursor=pointer]\n    - link \"Example\" [ref=e12] [cursor=pointer]:\n      - /url: https://www.example.com\n      - img \"Example\" [ref=e13]\n  - main [ref=e20]:\n    - heading \"Console: 2TB\" [level=1] [ref=e21]\n    - paragraph [ref=e22]: In stock now\n```");

/** is_error rows are plain text, not sections. */
export const RUN_CODE_ERROR = "### Error\nTimeoutError: locator.waitFor: Timeout 12000ms exceeded.";

export const WEB_SEARCH = JSON.stringify([{ type: "text", text: JSON.stringify({ untrusted_content: true, source: "bawthub:web_search",
  data: JSON.stringify({ query: "console deal in stock", providers: ["brave"], count: 2, results: [
    { title: "Best console deals | Example News", url: "https://news.example.com/console-deals", snippet: "The <strong>Digital Edition</strong> is back in stock &amp; don&#x27;t wait." },
    { title: "Console Pro", url: "https://shop.example.com/pro", snippet: "Buy direct." },
  ] }) }) }]);

export const WEB_SEARCH_EMPTY = JSON.stringify([{ type: "text", text: JSON.stringify({ untrusted_content: true, source: "bawthub:web_search",
  data: JSON.stringify({ query: "nothing here", providers: ["brave"], count: 0, results: [] }) }) }]);

export const NATIVE_WEB_SEARCH = "Web search results for query: \"streaming stt apple silicon\"\n\nLinks: [{\"title\":\"GitHub - example/streaming-stt\",\"url\":\"https://github.com/example/streaming-stt\"},{\"title\":\"Streaming STT on M-series\",\"url\":\"https://blog.example.com/stt\"}]\n\nHere is a summary of what I found.";

export const CRAWL_MD = untrusted("mcp__crawl4ai__md", JSON.stringify({ url: "https://docs.example.com/changelog", filter: "bm25", query: "tasks", cache: "0",
  markdown: "# Changelog\n\n* Remove protocol-level sessions.\n* List endpoints no longer vary per connection." }));

/** crawl4ai output too large for the bot: the client saved it to a file and replied in prose. */
export const CRAWL_TOO_LARGE = JSON.stringify({ untrusted_content: true, source: "mcp__crawl4ai__md",
  data: "Error: result (80,524 characters across 1 line) exceeds maximum allowed tokens. Output has been saved to a file." });

const MEMORY_A = { id: "11111111-1111-4111-8111-111111111111", content: "The user keeps a home lab with servers named alpha and beta",
  tags: ["fact", "professional"], importance: 0.6, source_message_ids: [], access_count: 0, created_at: "2026-11-01T17:02:12.577600",
  last_accessed: null, similarity: 0.31, source: "bot-b", relevance: 0.31 };
const MEMORY_B = { id: "22222222-2222-4222-8222-222222222222", content: "Route commit decisions to the arbiter bot",
  tags: ["protocol"], importance: 0.9, source_message_ids: [], access_count: 48, created_at: "2026-11-17T22:15:44.557964", relevance: 0.09 };

export const MEMORY_SEARCH = JSON.stringify({ result: [MEMORY_A, MEMORY_B] });
export const MEMORY_SEARCH_EMPTY = JSON.stringify({ result: [] });
export const MEMORY_STORE = JSON.stringify([{ type: "text", text: JSON.stringify({ ...MEMORY_B, relevance: null }) }]);
export const MEMORY_UPDATE = JSON.stringify({ result: { ...MEMORY_A, content: "Disposable canary, delete after acceptance.", relevance: null } });

export const ATTACHMENT = JSON.stringify([
  { type: "image", media_type: "image/webp", omitted: true },
  { type: "text", text: "[Image: source: /tmp/tool-results/blob.webp]" },
  { type: "text", text: JSON.stringify({ ref: "TASK-11", images: 2, items: [
    { ref: "/api/chat/uploads/ma_01AAAAAAAAAAAAAAAAAAAAAAAA", bytes: 75106 },
    { ref: "/api/chat/uploads/ma_01BBBBBBBBBBBBBBBBBBBBBBBB", bytes: 54874 }], omitted: 2 }) },
]);
export const ATTACHMENT_ERROR = JSON.stringify([{ type: "text", text: JSON.stringify({ ref: "TASK-11", error: "task lookup failed" }) }]);

export const SPEECH = JSON.stringify([{ type: "text", text: JSON.stringify({ asset_id: "ma_01CCCCCCCCCCCCCCCCCCCCCCCC", voice: "voice-a",
  duration_seconds: 2.4, playback_url: "https://api.example.com/v1/uploads/ma_01CCCCCCCCCCCCCCCCCCCCCCCC", download_path: "/v1/uploads/ma_01CCCCCCCCCCCCCCCCCCCCCCCC" }) }]);

export const IMAGE = JSON.stringify([
  { type: "image", media_type: "image/jpeg", omitted: true },
  { type: "text", text: JSON.stringify({ asset_id: "ma_01DDDDDDDDDDDDDDDDDDDDDDDD", prompt: "A small robot mascot beside a wordmark on dark navy",
    provider: "openai", model: "image-model", revised_prompt: null, urls: { original: "/v1/uploads/ma_01DDDDDDDDDDDDDDDDDDDDDDDD" } }) },
]);

/* Review round 1 (TASK-2622): boundaries and failure shapes. */

/** A main with `buttons` button children then two links, for the snapshot cap boundary. */
export function capSnapshot(buttons: number): string {
  const lines = ["- main [ref=e1]:"];
  for (let i = 0; i < buttons; i += 1) lines.push(`  - button "B${i}" [ref=b${i}]`);
  lines.push('  - link "Kept" [ref=l1]:', "    - /url: https://kept.example.com", '  - link "Dropped" [ref=l2]:', "    - /url: https://dropped.example.com",
    "    - img \"Dropped icon\" [ref=l3]");
  return pw("browser_snapshot", `### Page\n- Page URL: https://app.example.com/\n### Snapshot\n\`\`\`yaml\n${lines.join("\n")}\n\`\`\``);
}

export const SNAPSHOT_PROSE = pw("browser_snapshot", "### Page\n- Page URL: https://app.example.com/\n### Snapshot\nThe page could not be captured.");
export const SNAPSHOT_UNCLOSED = pw("browser_snapshot", "### Page\n- Page URL: https://app.example.com/\n### Snapshot\n```yaml\n- main [ref=e1]:\n  - button \"Save\"");
export const EVALUATE_NULL = pw("browser_evaluate", "### Result\nnull\n### Ran Playwright code\n```js\nawait page.evaluate('() => null');\n```");

export const CRAWL_MULTI = untrusted("mcp__crawl4ai__crawl", JSON.stringify({ success: true, results: [
  { url: "https://docs.example.com/a", markdown: { raw_markdown: "# Page A\n\nAlpha body." }, metadata: { title: "Page A" } },
  { url: "https://docs.example.com/b", markdown: { raw_markdown: "# Page B\n\nBeta body." }, metadata: { title: "Page B" } },
] }));

export const ATTACHMENT_ITEM_FAILED = JSON.stringify([{ type: "text", text: JSON.stringify({ ref: "TASK-11", images: 0, items: [
  { ref: "/api/chat/uploads/ma_01FAKEFAKEFAKEFAKEFAKEFAKE", error: "BawtHub returned 404" }] }) }]);
export const ATTACHMENT_LEGACY = JSON.stringify([
  { type: "image", media_type: "image/png", omitted: true },
  { type: "text", text: JSON.stringify({ ref: "/api/uploads/serve/u1/shot.png", images: 1, items: [{ ref: "/api/uploads/serve/u1/shot.png", bytes: 2048 }] }) },
]);
export const ATTACHMENT_HOSTED = JSON.stringify([{ type: "text", text: JSON.stringify({ ref: "https://app.example.com/api/uploads/serve/u1/x.png", images: 1,
  items: [{ ref: "https://app.example.com/api/uploads/serve/u1/x.png", bytes: 4096 }] }) }]);
export const ATTACHMENT_NO_IMAGES = JSON.stringify([{ type: "text", text: JSON.stringify({ ref: "TASK-12", images: 0, note: "this task has no images" }) }]);

/* Media library, home audio, profile and memory sources: real shapes, sample titles. */

const block = (value: unknown) => JSON.stringify([{ type: "text", text: JSON.stringify(value) }]);

export const MEDIA_LOOKUP = block({ query: "Arrival", kind: "movie", errors: {}, results: [
  { kind: "movie", title: "Arrival", year: 2016, tmdb_id: 1, in_library: false, library_id: null, monitored: false, status: "released",
    runtime: 116, studio: "Example Studio", overview: "A linguist is recruited to talk to visitors.", remote_poster: "https://images.example.com/a.jpg" },
  { kind: "movie", title: "The Arrival", year: 1996, tmdb_id: 2, in_library: true, library_id: 9, monitored: true, status: "released",
    runtime: 115, studio: "Other Studio", overview: "An astronomer hears a signal.", remote_poster: "https://images.example.com/b.jpg" },
] });

export const MEDIA_PIPELINE = block({ query: "Sample Show", stage: "downloading_in_sab", errors: {},
  library: [{ kind: "series", title: "Sample Show", year: 2024, in_library: true, monitored: true, status: "continuing", seasons: 2, network: "Example TV", runtime: 54, overview: "A sample." }],
  queue: { sonarr: [{ kind: "series", title: "Sample.Show.S02E04.2160p.WEB-DL", series_title: "Sample Show", status: "downloading", tracked_status: "ok",
    tracked_state: "downloading", progress_pct: 42.5, size_mb: 8472.3, timeleft: "00:12:00" }], radarr: [], sabnzbd: [] },
  recent_history: [{ source: "sonarr", title: "Sample.Show.S02E03.2160p.WEB-DL", event: "downloadFolderImported", date: "2026-10-09T21:40:24Z", quality: "WEBDL-2160p" }] });

export const MEDIA_QUEUE = block({ errors: {},
  sonarr: { total: 13, items: [{ kind: "series", title: "Sample.Show.S01E07.2160p.WEB", series_title: "Sample Show", status: "completed", tracked_status: "warning",
    tracked_state: "importPending", progress_pct: 100, size_mb: 2953.1, timeleft: "00:00:00" }] },
  radarr: { total: 5, items: [] }, sabnzbd: { paused: false, items: [] } });

export const MEDIA_HISTORY = block({ errors: {}, radarr: null, sonarr: [
  { title: "Sample.Show.S01E08.2160p.WEB", event: "grabbed", date: "2026-10-09T21:40:24Z", series_id: 1, quality: "WEBDL-2160p" },
  { title: "Sample.Show.S01E07.2160p.WEB", event: "downloadFailed", date: "2026-10-09T21:40:22Z", series_id: 1, quality: "WEBDL-2160p" }] });

export const MEDIA_STATS = block({ series: { total: 75, monitored: 75, queue: 13, missing: 178 },
  movies: { total: 392, monitored: 121, have_file: 280, queue: 5, missing: 18 },
  sabnzbd: { paused: false, speed: "0", free_gb: 4460.22, active_slots: 0 }, errors: {} });

export const MEDIA_ADD = block({ success: true, kind: "movie", library_id: 12, title: "Arrival", year: 2016, profile: "HD-1080p", message: "Added and searching" });
export const MEDIA_ADD_ERROR = block({ error: "no Radarr match for 'zzz'" });

export const SPEAKERS = block({ devices: [
  { entity_id: "media_player.office_speaker", name: "Office Speaker", state: "off" },
  { entity_id: "media_player.kitchen_display", name: "Kitchen Display", state: "playing" }], voices_url: "https://api.example.com/v1/tts/voices" });

export const ANNOUNCEMENT = block({ id: "116f9fe40b83452da356e28f50bbea25", status: "completed", created_at: 1, expires_at: 2, updated_at: 3,
  asset_id: "ma_01EEEEEEEEEEEEEEEEEEEEEEEE", error: null,
  request: { asset_id: null, bot_id: "bot-a", target: "media_player.sunroom_display", text: "The build is ready.", user_id: "user-a", voice: "voice-a" } });
export const ANNOUNCEMENT_MISSING = block({ error: "Announcement not found" });

export const PROFILE_SET = JSON.stringify({ result: "Set [preference] work_cadence = One thing at a time." });
export const PROFILE_SUMMARY_EMPTY = JSON.stringify({ result: "No profile data found for bot 'bot-b'." });

export const MEMORY_SOURCES = JSON.stringify({ untrusted_content: true, source: "mcp:example", data: { result: [
  { source: "bot-a", memory_count: 42 }, { source: "bot-b", memory_count: 0 }, { source: "bot-c", memory_count: 7 }] } });

export const X_SEARCH = JSON.stringify([{ type: "text", text: JSON.stringify({ query: "from:example_dev reset", provider: "x", sort_order: "recency", count: 1,
  results: [{ id: "1", text: "Day 23/ Today is a reset &amp; more soon.", url: "https://x.com/i/status/1", created_at: "2026-10-28T02:42:53.000Z",
    author_id: "2", likes: 10, reposts: 1, replies: 2, quotes: 0, source: "x" }] }) }]);

export const NAVIGATE_EVENTS = pw("browser_navigate",
  "### Ran Playwright code\n```js\nawait page.goto('https://app.example.com/');\n```\n### Page\n- Page URL: https://app.example.com/\n- Page Title: Example App\n### Events\n- New console entries: ../../../tmp/.playwright-mcp/console-2026-11-25T01-21-21-183Z.log#L1");
export const RUN_CODE_MIXED = pw("browser_run_code_unsafe",
  "### Result\n{\"cards\":2,\"names\":[\"alpha\",\"beta\"],\"missing\":[],\"size\":{\"w\":390,\"h\":844},\"rows\":[{\"k\":\"a\",\"v\":1},{\"k\":\"b\",\"v\":2}]}\n### Ran Playwright code\n```js\nawait (async (page) => ({}))(page);\n```");
