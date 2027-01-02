import type {
  NavigationAliasDefinition,
  NavigationChromeDefinition,
  NavigationDestinationDefinition,
  NavigationSectionDefinition,
  NavigationTone,
} from "./types";

const DEFAULT_CHROME: NavigationChromeDefinition = {
  botControls: false,
  bookmark: false,
  autoHideBotBar: false,
  pageOwnedSubNav: false,
};

function chromeForDestination(key: string): NavigationChromeDefinition {
  const rootKey = key.split(".")[0];
  const botControls = ["voice", "chat", "avatar", "bots", "users", "ops", "settings", "tasks", "repos", "studio"].includes(rootKey);
  const bookmark = ["voice", "chat", "bots", "ops", "settings", "tasks", "studio"].includes(rootKey);
  return {
    ...DEFAULT_CHROME,
    botControls,
    bookmark,
    // The avatar viewer is a chat view, so it keeps the bar; its admin pages fold it.
    autoHideBotBar: rootKey !== "chat" && rootKey !== "home" && key !== "avatar",
    pageOwnedSubNav: false,
  };
}

/**
 * Destination keys retired when Tools split into Bots, Ops and Settings
 * (TASK-2174). Saved menus, favorites, shortcuts and seenKeys are rewritten
 * through this map; a key not listed here is unchanged.
 */
export const RENAMED_DESTINATION_KEYS: Readonly<Record<string, string>> = {
  tools: "ops",
  "tools.docker": "ops.services",
  "tools.approvals": "ops.approvals",
  "tools.schedules": "ops.schedules",
  "tools.turn-logs": "ops.turn-logs",
  "tools.raw": "ops.raw",
  "settings.quotas": "ops.usage",
  "settings.system": "ops.system",
  "settings.automation": "ops.automation",
  "tools.bots": "bots",
  "tools.bot-tags": "bots.tags",
  "tools.skills": "bots.skills",
  "tools.prompts": "bots.prompts",
  "tools.memory": "bots.memory",
  "tools.profile": "users",
  "bots.profiles": "users",
  "tools.campus": "bots.campus",
  // Playground's key keeps the name from when it lived under Bots; the page is in Media.
  "chat.playground": "bots.playground",
  "tools.chat": "chat.history",
  "tools.tts": "voice.voices",
  "tools.avatar": "avatar.animations",
  "tools.media": "studio.media",
  // TASK-2168: Tuning moved from /settings/tuning to /bots/tuning.
  "settings.tuning": "bots.tuning",
};

export function currentDestinationKey(key: string): string {
  return RENAMED_DESTINATION_KEYS[key] ?? key;
}

/** Navigation admin tabs and their discoverable deep links share this metadata. */
export const NAVIGATION_SETTINGS_SECTIONS = [
  { id: "home", label: "Home", description: "Launcher tiles", search: "", keywords: ["launcher", "tiles", "home layout"], icon: "lucide:LayoutGrid" },
  { id: "favorites", label: "Favorites", description: "Top bar pins", search: "?view=favorites", keywords: ["bookmarks", "pins"], icon: "lucide:Star" },
  { id: "menu", label: "Menu", description: "Top bar & sections", search: "?view=menu", keywords: ["top menu", "submenus", "navigation bar"], icon: "lucide:PanelsTopLeft" },
  { id: "shortcuts", label: "Shortcuts", description: "Quick navigation", search: "?view=shortcuts", keywords: ["keyboard", "hotkeys", "keybindings", "key bindings"], icon: "lucide:Keyboard" },
] as const satisfies readonly NavigationSectionDefinition[];

export const NAVIGATION_CATALOG = [
  destination("home", "/", "Home", "BawtHub dashboard", "House", "🏠", "violet", "slate", ["dashboard"]),
  destination("chat", "/chat", "Chat", "Chat with your bots", "MessageSquare", "💬", "emerald", "chat", ["messages"]),
  destination("chat.bot", "/chat/:bot", "Chat · Bot", "Chat with a specific bot", "MessageSquare", "💬", "emerald", "chat", ["messages"], { bot: { source: "bots", label: "Bot" } }),
  destination("avatar", "/avatar", "Avatar", "3D avatar", "PersonStanding", "🧑‍🎤", "orange", "avatar", ["vrm", "character"], undefined, [alias("/avatar/bones"), alias("/tools/avatar/bones")]),
  destination("chat.history", "/chat/history", "History", "Message history", "MessagesSquare", "💬", "blue", "chat", ["history", "chat data"], undefined, [alias("/tools/chat")]),
  { ...destination("voice.voices", "/voice/voices", "Voices", "Text-to-speech voices and playback", "Volume2", "🔊", "pink", "voice", ["speech", "tts"], undefined, [alias("/tools/tts")]), requires: "voice" },
  { ...destination("voice.mixer", "/voice/voices/mixer", "Voice mixer", "Blend voices into a new one", "SlidersHorizontal", "🎚️", "pink", "voice", ["mix", "blend", "tts"]), requires: "voice" },
  destination("avatar.animations", "/avatar/animations", "Animations", "Avatar animation controls", "PersonStanding", "🧑‍🎤", "cyan", "avatar", ["vrm"], undefined, [alias("/tools/avatar"), alias("/tools/avatar/animations")]),
  destination("bots", "/bots", "Bots", "Manage bot profiles", "Bot", "🤖", "pink", "tools", ["agents", "profiles"], undefined, [alias("/tools/bots")]),
  destination("users", "/users", "Users", "Manage user profiles", "Users", "🪪", "blue", "tools", ["identity", "profiles"], undefined, [alias("/bots/profiles"), alias("/tools/profile")]),
  destination("ops", "/ops", "Ops", "Approvals, services and system health", "ShieldCheck", "🛡️", "amber", "tools", ["operations", "admin", "tools"], undefined, [alias("/tools")]),
  { ...destination("ops.services", "/ops/services", "Services", "Containers & services", "Container", "🐳", "pink", "docker", ["docker", "unraid", "containers"], undefined, [alias("/tools/docker"), alias("/docker"), alias("/unraid")]), requires: "ops" },
  destination("tasks", "/tasks", "Tasks", "Tasks, projects, orchestration", "ListTodo", "🤖", "blue", "tasks", ["agents", "projects"]),
  destination("tasks.relay", "/tasks/relay", "Relay", "Live bot messages and turns", "Radar", "📡", "amber", "tasks", ["relay", "timeline"], undefined, [alias("/relay")]),
  destination("tasks.all", "/tasks/all", "All Tasks", "Browse every task", "Table2", "📋", "emerald", "tasks", ["queue"]),
  destination("tasks.board", "/tasks/board", "Board", "Tasks by status", "LayoutGrid", "🗃️", "indigo", "tasks", ["kanban", "status"]),
  destination("tasks.releases", "/tasks/releases", "Releases", "What shipped in each release and what's planned next", "Rocket", "🚀", "emerald", "tasks", ["release", "version", "shipped", "changelog"]),
  destination("tasks.queue", "/tasks/queue", "Queue", "What each agent bot has waiting and in flight", "ListOrdered", "📥", "amber", "tasks", ["deliveries", "inbox", "waiting", "in flight"]),
  destination("tasks.retro","/tasks/usage", "Usage", "Fleet cost, coverage and efficiency", "ChartNoAxesCombined", "📊", "cyan", "tasks", ["cost", "tokens", "weekly retro", "efficiency"], undefined, [alias("/tasks/retro")]),
  destination("tasks.projects", "/tasks/projects", "Projects", "Project workspaces", "FolderKanban", "🗂️", "violet", "tasks", ["agents"], undefined, [alias("/agents/projects")]),
  destination("repos", "/repos", "Repos", "Git diffs & files", "FolderGit2", "📂", "teal", "repos", ["git", "changes"]),
  // TASK-2168: Files is its own Repos page (was /repos?mode=files).
  destination("repos.files", "/repos/files", "Files", "Read-only mounted files", "FileText", "📄", "teal", "repos", ["files", "browse"]),
  // Media was called Studio; its keys keep that name so saved menus, favorites and shortcuts still match.
  destination("studio", "/media", "Media", "Make pictures and video, and find what you saved", "Clapperboard", "🎬", "pink", "studio", ["generate", "studio"], undefined, [alias("/studio")]),
  destination("studio.image", "/media/image", "Image", "Generate and edit images", "ImageIcon", "🖼️", "pink", "studio", ["generate", "image", "studio"], undefined, [alias("/studio/image")]),
  destination("studio.video", "/media/video", "Video", "Generate video", "Film", "🎞️", "violet", "studio", ["generate", "video", "studio"], undefined, [alias("/studio/video")]),
  destination("studio.media", "/media/saved", "Saved media", "Every saved picture, video and file", "Images", "🖼️", "emerald", "studio", ["images", "video", "library", "studio"], undefined, [alias("/studio/media"), alias("/tools/media")]),
  // Bots
  destination("bots.tags", "/bots/tags", "Tags", "Behaviour and custom tags", "Tags", "🏷️", "orange", "tools", ["roles", "private", "inactive", "bot tags"], undefined, [alias("/tools/bot-tags")]),
  destination("bots.skills", "/bots/skills", "Skills", "Skills and which bots get them", "BookOpen", "📚", "emerald", "tools", ["instructions", "inject", "playbooks"], undefined, [alias("/tools/skills")]),
  destination("bots.prompts", "/bots/prompts", "Prompts", "Prompt configuration", "FileText", "📝", "amber", "tools", ["system prompt"], undefined, [alias("/tools/prompts")]),
  destination("bots.memory", "/bots/memory", "Memory", "Conversation summaries and companion memories", "Brain", "🧠", "violet", "tools", ["recall", "summaries"], undefined, [alias("/tools/memory")]),
  destination("bots.campus", "/bots/campus", "Campus", "Where every bot is right now", "House", "🏡", "teal", "tools", ["houses", "mansion", "map", "location"], undefined, [alias("/tools/campus")]),
  destination("bots.playground", "/media/playground", "Playground", "Artifacts bots sent you, viewable once", "Gift", "🎁", "pink", "tools", ["artifacts", "one-time", "media", "sent"], undefined, [alias("/bots/playground"), alias("/chat/playground")]),
  // TASK-2168: Tuning is per-bot, so it lives under Bots; old Settings links redirect.
  destination("bots.tuning", "/bots/tuning", "Tuning", "Global and per-bot runtime settings", "SlidersHorizontal", "🎚️", "amber", "tools", ["defaults", "runtime"], undefined, [alias("/settings/tuning"), alias("/tools/settings/tuning")]),
  // Ops
  destination("ops.approvals", "/ops/approvals", "Approvals", "Operations and approval rules", "ShieldCheck", "✅", "amber", "tools", ["governance", "ops", "jobs", "operations"], undefined, [
    alias("/tools/approvals"),
    alias("/tools/operations", "/ops/approvals?tab=operations"),
    alias("/tools/ops", "/ops/approvals?tab=operations"),
    alias("/tools/approval-policies", "/ops/approvals?tab=rules"),
  ]),
  destination("ops.schedules", "/ops/schedules", "Schedules", "Scheduled work", "CalendarClock", "🗓️", "cyan", "tools", ["cron"], undefined, [alias("/tools/schedules")]),
  destination("ops.reports", "/ops/reports", "Reports", "Your bots' daily reports and what each one cost", "Newspaper", "📰", "violet", "tools", ["daily report", "news", "cost", "tokens"]),
  destination("ops.automation", "/ops/automation", "System jobs", "Built-in scheduled jobs", "Calendar", "📆", "blue", "tasks", ["jobs", "automation"], undefined, [alias("/tools/settings/automation")]),
  destination("ops.turn-logs", "/ops/turn-logs", "Turn logs", "Inspect model turns", "ScrollText", "🧾", "amber", "tools", ["logs"], undefined, [alias("/tools/turn-logs")]),
  destination("ops.usage", "/ops/limits", "Limits", "Provider usage and limits", "Coins", "🪙", "amber", "tools", ["quotas", "usage"], undefined, [alias("/ops/usage"), alias("/tools/settings/quotas"), alias("/tools/quotas")]),
  destination("ops.system", "/ops/system", "System", "Service health and admin actions", "ShieldCheck", "🛡️", "slate", "slate", ["health", "status", "monitoring", "services", "down"], undefined, [alias("/tools/settings/system"), alias("/tools/system")]),
  { ...destination("ops.bug-reports", "/ops/bug-reports", "Bug reports", "Reports people sent about BawtHub", "Bug", "🐞", "amber", "tools", ["bugs", "feedback", "junk", "block"]), requires: "bugReports" },
  destination("ops.raw", "/ops/raw", "Raw API", "Direct API inspection", "Braces", "🔌", "amber", "tools", ["api", "debug"], undefined, [alias("/tools/raw")]),
  // Settings
  destination("settings", "/settings", "Settings", "Configure BawtHub", "Settings", "⚙️", "violet", "tools", ["preferences"], undefined, [alias("/tools/settings")]),
  destination("settings.profile", "/settings/you", "You", "Profile and attributes", "User", "👤", "blue", "chat", ["identity", "profile"], undefined, [alias("/tools/settings/profile")]),
  destination("settings.guidance", "/settings/guidance", "Guidance", "Approve suggested preference changes", "BookOpen", "🧭", "violet", "chat", ["preferences", "suggestions", "approve"]),
  destination("settings.appearance", "/settings/appearance", "Appearance", "Chat labels and bot colors", "Palette", "🎨", "pink", "studio", ["theme"], undefined, [alias("/tools/settings/appearance")]),
  { ...destination("settings.navigation", "/settings/navigation", "Navigation", "Home menu and site navigation", "Compass", "🧭", "teal", "repos", ["home", "menu", "favorites", "shortcuts"], undefined, [alias("/tools/settings/navigation")], true), sections: NAVIGATION_SETTINGS_SECTIONS },
  destination("settings.models", "/settings/models", "Models", "Model definitions and defaults", "Cpu", "🧠", "violet", "tasks", ["llm"], undefined, [alias("/tools/settings/models"), alias("/tools/models")]),
  destination("settings.integrations", "/settings/integrations", "Integrations", "Connected services", "Plug", "🔌", "orange", "docker", ["connections"], undefined, [alias("/tools/settings/integrations")]),
  destination("settings.search", "/settings/search", "Search", "How bots search the web", "Search", "🔎", "cyan", "docker", ["web search", "brave", "duckduckgo", "tavily", "reddit", "news"]),
  destination("settings.mcp-servers", "/settings/mcp-servers", "MCP servers", "Give bots tools from any MCP server", "Server", "🧩", "teal", "docker", ["mcp", "tools", "oauth", "connectors"]),
  destination("settings.computer-access", "/settings/computer-access", "Computer access", "Let bots use the computer BawtHub runs on", "Laptop", "💻", "emerald", "docker", ["shell", "commands", "docker", "permission", "authorize"]),
  destination("settings.host-access", "/settings/host-access", "Host access", "Hosts the bots may SSH into", "KeyRound", "🔑", "emerald", "docker", ["ssh", "keys", "hosts", "authorized_keys"]),
  destination("settings.helper-pcs", "/settings/helper-pcs", "Helper PCs", "Other computers that run code tests", "Cpu", "🖥️", "emerald", "docker", ["tests", "offload", "computers", "workers", "memory", "docker"]),
  destination("settings.secrets", "/settings/secrets", "Bot secrets", "Passwords and keys you gave bots", "LockKeyhole", "🔒", "emerald", "docker", ["secrets", "passwords", "api keys", "tokens", "vault"]),
  destination("settings.phone-app", "/settings/phone-app", "Phone app", "Android app and assistant button", "Smartphone", "📱", "violet", "chat", ["android", "apk", "mobile", "assistant", "download"]),
  // TASK-3041: for whoever runs an install name service; shown once one is connected.
  { ...destination("settings.name-service", "/settings/name-service", "Name service", "Install names issued under your domain", "Globe", "🌐", "cyan", "docker", ["dns", "domain", "names", "suspend", "block", "reserved", "disclaimer"]), requires: "nameService" },
  destination("settings.updates", "/settings/updates", "Updates", "Installed and latest release", "Download", "⬆️", "cyan", "docker", ["update", "upgrade", "release", "version", "skills"]),
  destination("settings.context", "/settings/context", "Context", "History, summaries, and context budgets", "Gauge", "🧠", "cyan", "tools", ["history", "budget"], undefined, [alias("/tools/settings/context")]),
] as const satisfies ReadonlyArray<NavigationDestinationDefinition>;

function destination(
  key: string,
  path: string,
  label: string,
  description: string,
  icon: string,
  emoji: string,
  tone: NavigationTone,
  launcherStyle: string,
  keywords: string[],
  params?: NavigationDestinationDefinition["params"],
  aliases?: NavigationAliasDefinition[],
  locked = false,
): NavigationDestinationDefinition {
  return {
    key,
    path,
    label,
    title: label,
    description,
    icon: `lucide:${icon}`,
    emoji,
    tone,
    launcherStyle,
    chrome: chromeForDestination(key),
    keywords,
    ...(params ? { params } : {}),
    ...(aliases ? { aliases } : {}),
    ...(locked ? { locked: true } : {}),
  };
}

function alias(from: string, to?: string): NavigationAliasDefinition {
  return { from, ...(to ? { to } : {}) };
}

export function destinationByKey(key: string): NavigationDestinationDefinition | undefined {
  return NAVIGATION_CATALOG.find((destination) => destination.key === key);
}

export type NavigationDestinationMatch = NavigationDestinationDefinition & {
  matchedParams: Record<string, string>;
  aliasTo?: string;
};

export function findNavigationDestination(
  pathname: string,
  catalog: ReadonlyArray<NavigationDestinationDefinition> = NAVIGATION_CATALOG,
  exact = false,
): NavigationDestinationMatch | undefined {
  const normalized = normalizePathname(pathname);
  const candidate = catalog
    .flatMap((definition) => [
      { definition, pattern: definition.path, aliasTo: undefined as string | undefined },
      ...(definition.aliases ?? []).map((entry) => ({ definition, pattern: entry.from, aliasTo: entry.to ?? definition.path })),
    ])
    .map((entry) => ({ ...entry, params: matchPath(entry.pattern, normalized, exact || entry.aliasTo !== undefined) }))
    .filter((entry) => entry.params !== null)
    .sort((left, right) => pathPatternScore(right.pattern) - pathPatternScore(left.pattern))[0];
  return candidate ? { ...candidate.definition, matchedParams: candidate.params!, ...(candidate.aliasTo ? { aliasTo: candidate.aliasTo } : {}) } : undefined;
}

function normalizePathname(pathname: string): string {
  const pathOnly = pathname.split(/[?#]/, 1)[0] || "/";
  return pathOnly.length > 1 ? pathOnly.replace(/\/+$/, "") : pathOnly;
}

function matchPath(pattern: string, pathname: string, exact: boolean): Record<string, string> | null {
  const normalizedPattern = normalizePathname(pattern);
  if (normalizedPattern === "/") return pathname === "/" ? {} : null;
  const patternSegments = normalizedPattern.split("/").filter(Boolean);
  const pathnameSegments = pathname.split("/").filter(Boolean);
  if (exact ? pathnameSegments.length !== patternSegments.length : pathnameSegments.length < patternSegments.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternSegments.length; index += 1) {
    const segment = patternSegments[index]!;
    if (segment.startsWith(":")) {
      try { params[segment.slice(1)] = decodeURIComponent(pathnameSegments[index]!); }
      catch { return null; }
    } else if (segment !== pathnameSegments[index]) return null;
  }
  return params;
}

function pathPatternScore(pattern: string): number {
  const segments = normalizePathname(pattern).split("/").filter(Boolean);
  const staticSegments = segments.filter((segment) => !segment.startsWith(":")).length;
  return segments.length * 100 + staticSegments * 10;
}

/**
 * Where a retired URL now lives. An alias target's own query comes first and
 * the visitor's query is added on top (theirs wins on a clash); the hash is
 * kept. Any other /tools path is retried without that prefix, because the
 * pages' source folders still sit under tools/ (`/tools/settings/phone-app`);
 * the router then shows that page or "not found". Null: not a retired URL.
 */
export function legacyRedirectTarget(pathname: string, search = "", hash = ""): string | null {
  const match = findNavigationDestination(pathname, NAVIGATION_CATALOG, true);
  if (!match) {
    const rest = pathname.replace(/^\/tools\/+(?=[^/])/i, "/");
    return rest === pathname ? null : `${rest}${search}${hash}`;
  }
  const target = new URL(match.aliasTo ?? match.path, "https://site.invalid");
  for (const [name, value] of new URLSearchParams(search)) target.searchParams.set(name, value);
  return `${target.pathname}${target.search}${hash || target.hash}`;
}

export function buildDestinationHref(
  destination: NavigationDestinationDefinition,
  params: Record<string, string> = {},
): string | null {
  let href = destination.path;
  for (const paramName of Object.keys(destination.params ?? {})) {
    const value = params[paramName]?.trim();
    if (!value) return null;
    href = href.replace(`:${paramName}`, encodeURIComponent(value));
  }
  return href;
}
