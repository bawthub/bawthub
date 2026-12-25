// Fixture backend for the keystroke budget test (TASK-3290).
//
// A Vite plugin that answers every /api/* request the app makes on boot from
// in-memory data, so the real app runs in a browser with no llm-bawt, no
// database and no real bots. Unknown GETs answer an empty object and are
// recorded in `misses`, so a new boot request shows up in the report instead
// of breaking the run. The app stream (/api/chat/proxy/v1/ws) is held open,
// as an event stream or over a WebSocket like the real server's, and `emit()`
// pushes events into it so a case can stream a reply.

import { WebSocketServer } from "ws";

export const USER = "tester";
export const BOTS = [
  { slug: "alpha", name: "Alpha", color: "#4f8cff", agent_backend: "claude-code", tags: ["coder"], aliases: [] },
  { slug: "beta", name: "Beta", color: "#e0703c", agent_backend: "claude-code", tags: ["coder"], aliases: [] },
  { slug: "gamma", name: "Gamma", color: "#3cb179", agent_backend: null, tags: [], aliases: [] },
];

const SENTENCES = [
  "Here is the summary of what changed in the build.",
  "The cache keys now include the locale, so stale pages stop showing up.",
  "I ran the focused tests and they pass on the current tip.",
  "Can you check whether the export still handles empty rows?",
  "```ts\nexport function total(rows: number[]): number {\n  return rows.reduce((a, b) => a + b, 0);\n}\n```",
  "- first item\n- second item with **bold** text\n- third item with `code`",
];

function history(bot) {
  const now = Math.floor(Date.now() / 1000);
  const messages = [];
  for (let i = 0; i < 30; i++) {
    const role = i % 2 ? "assistant" : "user";
    messages.push({
      id: `${bot}-m${i}`,
      role,
      content: role === "user" ? `Question ${i}: ${SENTENCES[i % 4]}` : `${SENTENCES[i % SENTENCES.length]}\n\n${SENTENCES[(i + 2) % SENTENCES.length]}`,
      timestamp: now - (30 - i) * 60,
      author: role === "user"
        ? { entity_type: "user", entity_id: USER, display_name: "Test User", status: "canonical" }
        : { entity_type: "bot", entity_id: bot, display_name: BOTS.find((b) => b.slug === bot)?.name ?? bot, status: "canonical" },
    });
  }
  return { messages, has_more: false, oldest_timestamp: messages[0].timestamp };
}

const list = (key) => () => ({ [key]: [] });
const routes = {
  "GET /api/chat/auth": () => ({ sign_in: "user", entity_id: USER, user: USER }),
  "GET /api/chat/bots": () => ({ data: BOTS }),
  "GET /api/chat/proxy/v1/profiles": () => ({ profiles: [{ entity_type: "user", entity_id: USER, display_name: "Test User", is_service: false }] }),
  [`GET /api/chat/proxy/v1/profiles/user/${USER}`]: () => ({ entity_type: "user", entity_id: USER, display_name: "Test User", attributes: [] }),
  "GET /api/chat/history": (q) => history(q.get("botId") || q.get("bot_id") || "alpha"),
  "GET /api/preferences": () => ({}),
  "GET /api/notifications": list("notifications"),
  "GET /api/chat/sessions": list("sessions"),
  "GET /api/chat/turn-logs": list("logs"),
  "GET /api/chat/pending-questions": list("questions"),
  "GET /api/chat/approvals": list("approvals"),
  "GET /api/repos/tracked": list("repos"),
  "GET /api/tasks/blocked-count": () => ({ count: 0 }),
  "GET /api/system/freeze": () => ({ frozen: false }),
  "GET /api/system/health": () => ({ status: "ok" }),
  "GET /api/chat/proxy/v1/ops/jobs/live": list("jobs"),
  "GET /api/chat/proxy/v1/ops/catalog-proposals": list("proposals"),
  "GET /api/chat/proxy/v1/turn-changed-files/uncommitted": () => ({
    session_id: null,
    summary: { turn_id: "", turn_ids: [], files: [], total_files: 0, total_additions: 0, total_deletions: 0 },
  }),
  "GET /api/chat/proxy/v1/settings": list("settings"),
  "GET /api/chat/proxy/v1/bots/*/queue-hold": () => ({ hold: null }),
  "GET /api/chat/proxy/v1/config/schema": () => ({ bot_type: null, settings: {}, groups: [] }),
  "GET /api/chat/proxy/v1/inter-bot-deliveries": list("deliveries"),
  "GET /api/preferences/slash-commands": list("commands"),
  "GET /api/chat/tool-calls": list("events"),
  "GET /api/tasks/tasks": () => ({ tasks: [], total: 0 }),
  "GET /api/bot-colors": () => ({ colors: [], asOf: Date.now() }),
  "GET /api/preferences/tool-chip-colors": () => ({ colors: {} }),
  "GET /api/preferences/tool-header-outline": () => ({ enabled: true }),
  "GET /api/chat/proxy/v1/system/events": () => ({ capability: "ready", events: [], has_more: false }),
  "GET /api/tasks/agent-origin": () => ({ origin: "http://127.0.0.1" }),
  "GET /api/preferences/navigation": (_q, server) => navigation(server),
};

/** A stored tool result. Answered `{}`, its card would fail to load it and ask again on every mount. */
function toolResult(id) {
  const content = "A stored line of output.\n".repeat(100);
  return { record_id: id, content, content_type: "text/plain", offset: 0, total_chars: content.length, total_bytes: content.length, sha256: "0".repeat(64), complete: true, next_offset: null };
}

/** The navigation payload a fresh install serves, built from the app's own defaults. */
let navigationPayload;
async function navigation(server) {
  const load = (path) => server.ssrLoadModule(`/src/lib/navigation/${path}.ts`);
  navigationPayload ??= Promise.all(["catalog", "favorites", "styles", "home", "main", "tools", "shortcuts"].map(load))
    .then(([catalog, favorites, styles, home, main, tools, shortcuts]) => ({
      version: 1, mainVersion: 1, toolsVersion: 1, entityId: USER, canAdmin: false,
      catalog: [...catalog.NAVIGATION_CATALOG], launcherStyles: [...styles.LAUNCHER_STYLES], customDestinations: [],
      favorites: [...favorites.DEFAULT_NAV_FAVORITE_TARGETS], shortcuts: shortcuts.withDefaultActionShortcuts([]),
      home: home.DEFAULT_HOME_MENU, main: main.DEFAULT_MAIN_MENU, tools: tools.DEFAULT_TOOLS_MENU,
    }));
  return navigationPayload;
}

/** `overrides`: extra or replacement routes, same shape as `routes` above. */
export function createFixtureBackend(overrides = {}) {
  const misses = new Map();
  const streams = new Set();
  const send = (write, event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const isStream = (url) => url.pathname === "/api/chat/proxy/v1/ws";
  /** `closed` is whatever emits "close" when the reader leaves. */
  const openStream = (url, write, closed) => {
    send(write, "hello", { consumer_id: url.searchParams.get("consumer_id"), replay: "none", server_time: Date.now() / 1000 });
    if (url.searchParams.get("config_only") === "true") return;
    streams.add(write);
    closed.on("close", () => streams.delete(write));
  };

  const plugin = {
    name: "keystroke-budget-fixtures",
    config(config) {
      // No proxy to a real backend, no file watching, no HMR socket.
      if (config.server) delete config.server.proxy;
      config.server = { ...config.server, watch: null, hmr: false };
    },
    configureServer(server) {
      const sockets = new WebSocketServer({ noServer: true });
      server.httpServer?.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url, "http://fixture");
        if (!isStream(url)) return;
        sockets.handleUpgrade(req, socket, head, (ws) => openStream(url, (text) => ws.send(text), ws));
      });
      server.middlewares.use((req, res, next) => {
        if (!req.url.startsWith("/api/")) return next();
        const url = new URL(req.url, "http://fixture");
        if (isStream(url)) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
          openStream(url, (text) => res.write(text), req);
          return;
        }
        const key = `${req.method} ${url.pathname}`.replace(/\/bots\/[^/]+\/queue-hold$/, "/bots/*/queue-hold");
        const stored = /^GET \/api\/chat\/tool-calls\/(\d+)\/result$/.exec(key);
        const handler = overrides[key] ?? routes[key] ?? (stored && (() => toolResult(Number(stored[1]))));
        res.setHeader("content-type", "application/json");
        if (handler) {
          return Promise.resolve(handler(url.searchParams, server))
            .then((body) => res.end(JSON.stringify(body)))
            .catch((error) => { res.statusCode = 500; res.end(JSON.stringify({ error: String(error) })); });
        }
        misses.set(key, (misses.get(key) || 0) + 1);
        res.end(req.method === "GET" ? "{}" : '{"ok":true}');
      });
    },
  };

  /** Push one unified event (`{_type, ...}`) to every open app stream. */
  function emit(event) {
    for (const write of streams) send(write, "event", event);
  }

  return { plugin, emit, misses, streamCount: () => streams.size };
}
