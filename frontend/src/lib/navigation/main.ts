import { findNavigationDestination } from "./catalog";
import { resolveTasksLauncherTarget } from "./targets";
import { isMainMenuGroup, NAVIGATION_TONES } from "./types";
import type {
  MainMenuConfig,
  MainMenuEntryConfig,
  MainMenuGroupConfig,
  MainMenuItemConfig,
  NavigationPayload,
  NavigationTone,
  ResolvedMainMenuEntry,
  ResolvedMainMenuGroup,
  ResolvedMainMenuItem,
} from "./types";

/**
 * Pages whose URL root is not (yet) their top-bar section. Voice and Avatar
 * have no section of their own and live in Chat. Exact keys win over roots.
 */
const SECTION_OVERRIDES: Readonly<Record<string, string>> = {
  voice: "chat",
  avatar: "chat",
};

/**
 * The top-bar section that owns a catalog destination (TASK-2168): its URL
 * root, unless SECTION_OVERRIDES says otherwise. `bots.prompts` → bots,
 * `voice.voices` → chat.
 */
export function sectionOfDestination(destinationKey: string): string {
  const root = destinationKey.split(".")[0]!;
  return SECTION_OVERRIDES[destinationKey] ?? SECTION_OVERRIDES[root] ?? root;
}

/**
 * Which top-level entry owns a URL section when several map to it (a pinned
 * Prompts page beside the Bots root): visible beats hidden, then the
 * section's own root page, then an entry with a dropdown; ties go to the
 * first. Shared by the saved-menu fix-up and the active-section highlight so
 * both pick the same owner.
 */
export function pickSectionOwner<T>(
  section: string,
  candidates: readonly T[],
  describe: (candidate: T) => { destinationKey: string | null; hidden: boolean; hasChildren: boolean },
): T | undefined {
  let best: { candidate: T; rank: number } | undefined;
  for (const candidate of candidates) {
    const { destinationKey, hidden, hasChildren } = describe(candidate);
    if (!destinationKey || sectionOfDestination(destinationKey) !== section) continue;
    const rank = (hidden ? 0 : 4) + (destinationKey === section ? 2 : 0) + (hasChildren ? 1 : 0);
    if (!best || rank > best.rank) best = { candidate, rank };
  }
  return best?.candidate;
}

/** The Chat › Avatar tab: it opens Animations and stays lit on every /avatar view. */
export const AVATAR_TAB = { label: "Avatar", icon: "nav:NavAvatarIcon", tone: "cyan", activePath: "/avatar" } as const;

/** Repos' two pages (TASK-2168): Changes (the live workspace) and Files. */
export const REPOS_PAGES: readonly MainMenuItemConfig[] = [
  item("main-repos-changes", "repos", { label: "Changes", icon: "lucide:GitCompare", tone: "teal", matchExact: true }),
  item("main-repos-files", "repos.files", { icon: "lucide:FileText", tone: "cyan" }),
];

/**
 * The live default (TASK-2168): every section's dropdown is a flat list of
 * the pages its URLs own. No groups; the section bar shows the same list.
 */
export const DEFAULT_MAIN_MENU: MainMenuConfig = {
  items: [
    item("main-home", "home", { icon: "lucide:House", tone: "violet", matchExact: true }),
    item("main-chat", "chat", {
      icon: "lucide:MessageSquare",
      tone: "emerald",
      children: [
        item("main-chat-conversation", "chat", { label: "Conversation", icon: "lucide:MessageSquare", tone: "emerald", matchExact: true }),
        item("main-chat-history", "chat.history", { icon: "nav:NavToolsChatIcon", tone: "blue" }),
        item("main-tools-tts", "voice.voices", { icon: "nav:NavTtsIcon", tone: "pink" }),
        // One Avatar tab: Animations and Bone mapping are its views, Viewer its action (TASK-2168).
        item("main-tools-avatar", "avatar.animations", AVATAR_TAB),
      ],
    }),
    item("main-tasks", "tasks", {
      icon: "lucide:ListTodo",
      tone: "blue",
      children: [
        item("main-tasks-relay", "tasks", { label: "Relay", icon: "lucide:Radar", tone: "amber", matchExact: true }),
        item("main-tasks-queue", "tasks.queue", { icon: "lucide:ListOrdered", tone: "amber" }),
        item("main-tasks-projects", "tasks.projects", { label: "Projects & Tasks", icon: "lucide:FolderKanban", tone: "violet" }),
        item("main-tasks-all", "tasks.all", { icon: "lucide:Table2", tone: "emerald" }),
        item("main-tasks-board", "tasks.board", { icon: "lucide:LayoutGrid", tone: "indigo" }),
        item("main-tasks-releases", "tasks.releases", { icon: "lucide:Rocket", tone: "emerald" }),
        item("main-tasks-retro", "tasks.retro", { icon: "lucide:ChartNoAxesCombined", tone: "cyan" }),
      ],
    }),
    item("main-repos", "repos", {
      icon: "lucide:FolderGit2",
      tone: "teal",
      // TASK-2168: Changes and Files are Repos' pages; lenses are Changes' views.
      children: REPOS_PAGES.map((page) => ({ ...page })),
    }),
    item("main-studio", "studio", {
      icon: "lucide:Clapperboard",
      tone: "pink",
      children: [
        item("main-studio-image", "studio.image", { icon: "lucide:ImageIcon", tone: "pink" }),
        item("main-studio-video", "studio.video", { icon: "lucide:Film", tone: "violet" }),
        item("main-tools-media", "studio.media", { icon: "lucide:Images", tone: "emerald" }),
      ],
    }),
    item("main-bots", "bots", {
      icon: "nav:NavBotsIcon",
      tone: "pink",
      children: [
        item("main-tools-bots", "bots", { icon: "nav:NavBotsIcon", tone: "pink", matchExact: true }),
        item("main-bots-campus", "bots.campus", { icon: "lucide:House", tone: "teal" }),
        item("main-bots-playground", "bots.playground", { icon: "lucide:Gift", tone: "pink" }),
        item("main-bots-tags", "bots.tags", { icon: "lucide:Tags", tone: "orange" }),
        item("main-settings-tuning", "bots.tuning", { label: "Defaults & tuning", icon: "lucide:SlidersHorizontal", tone: "violet" }),
        item("main-tools-prompts", "bots.prompts", { icon: "nav:NavPromptsIcon", tone: "amber" }),
        item("main-tools-memory", "bots.memory", { icon: "nav:NavMemoryIcon", tone: "violet" }),
        item("main-bots-skills", "bots.skills", { icon: "lucide:BookOpen", tone: "emerald" }),
      ],
    }),
    item("main-ops", "ops", {
      icon: "nav:NavApprovalIcon",
      tone: "amber",
      children: [
        item("main-tools-approvals", "ops.approvals", { icon: "nav:NavApprovalIcon", tone: "amber" }),
        item("main-tools-docker", "ops.services", { icon: "nav:NavUnraidIcon", tone: "pink" }),
        item("main-ops-schedules", "ops.schedules", { icon: "lucide:CalendarClock", tone: "cyan" }),
        item("main-settings-automation", "ops.automation", { icon: "lucide:Calendar", tone: "blue" }),
        item("main-settings-quotas", "ops.usage", { icon: "lucide:Coins", tone: "amber" }),
        item("main-settings-system", "ops.system", { icon: "lucide:ShieldCheck", tone: "slate" }),
        item("main-tools-raw", "ops.raw", { icon: "nav:NavRawApiIcon", tone: "amber" }),
        item("main-tools-turn-logs", "ops.turn-logs", { icon: "nav:NavTurnLogsIcon", tone: "amber" }),
      ],
    }),
    item("main-tools-settings", "settings", {
      icon: "nav:NavSettingsIcon",
      tone: "violet",
      children: [
        item("main-settings-profile", "settings.profile", { icon: "lucide:User" }),
        item("main-settings-guidance", "settings.guidance", { icon: "lucide:BookOpen" }),
        item("main-settings-appearance", "settings.appearance", { icon: "lucide:Palette" }),
        item("main-settings-navigation", "settings.navigation", { icon: "lucide:Compass" }),
        item("main-settings-integrations", "settings.integrations", { icon: "lucide:Plug" }),
        item("main-settings-mcp-servers", "settings.mcp-servers", { icon: "lucide:Server" }),
        item("main-settings-host-access", "settings.host-access", { icon: "lucide:KeyRound" }),
        item("main-settings-models", "settings.models", { icon: "lucide:Cpu" }),
        item("main-settings-context", "settings.context", { icon: "lucide:Gauge" }),
        item("main-settings-updates", "settings.updates", { icon: "lucide:Download" }),
        // TASK-2896: Users sits last under Settings, as on the reference install.
        item("main-users", "users", { icon: "lucide:Users", tone: "blue" }),
      ],
    }),
  ],
};

export function item(
  id: string,
  destinationKey: string,
  overrides: Omit<MainMenuItemConfig, "id" | "target"> = {},
): MainMenuItemConfig {
  return {
    id,
    target: { kind: "DESTINATION", destinationKey },
    ...overrides,
  };
}

export function group(
  id: string, label: string, icon: string, tone: NavigationTone, children: MainMenuItemConfig[],
): MainMenuGroupConfig {
  return { id, kind: "GROUP", label, icon, tone, children };
}

type ResolvePayload =Pick<NavigationPayload, "catalog" | "customDestinations">;

/** Visible entries of the top bar; hidden and empty groups are dropped. */
export function resolveMainMenu(payload: NavigationPayload): ResolvedMainMenuEntry[] {
  return resolveVisibleEntries(payload.main.items, payload);
}

function resolveVisibleEntries(entries: MainMenuEntryConfig[], payload: ResolvePayload): ResolvedMainMenuEntry[] {
  return entries.flatMap((entry): ResolvedMainMenuEntry[] => {
    if (entry.hidden) return [];
    if (isMainMenuGroup(entry)) {
      const resolved = resolveMainMenuGroup(entry, payload);
      return resolved.children.length ? [resolved] : [];
    }
    const resolved = resolveMainMenuItem(entry, payload);
    return resolved ? [resolved] : [];
  });
}

/** A group with its visible, resolvable members (possibly none). */
export function resolveMainMenuGroup(config: MainMenuGroupConfig, payload: ResolvePayload): ResolvedMainMenuGroup {
  return {
    kind: "GROUP",
    id: config.id,
    label: config.label.trim() || "Group",
    description: config.description?.trim() || "",
    icon: config.icon?.trim() || "lucide:LayoutGrid",
    tone: validTone(config.tone, "slate"),
    children: resolveVisibleEntries(config.children, payload)
      .filter((child): child is ResolvedMainMenuItem => child.kind === "LINK"),
  };
}

export function resolveMainMenuItem(
  config: MainMenuItemConfig,
  payload: ResolvePayload,
): ResolvedMainMenuItem | null {
  if (config.target.kind === "PATH") return null;
  const resolved = resolveTasksLauncherTarget(config.id, config.target, payload);
  if (!resolved) return null;
  const children = resolveVisibleEntries(config.children ?? [], payload);
  return {
    kind: "LINK",
    id: config.id,
    destinationKey: resolved.destinationKey,
    label: config.label?.trim() || resolved.label,
    description: config.description?.trim() || resolved.description,
    icon: config.icon?.trim() || resolved.icon,
    tone: validTone(config.tone, resolved.tone),
    href: resolved.href,
    external: resolved.external,
    activePath: config.activePath?.trim() || (
      config.id === "main-tasks" && config.target.kind === "DESTINATION" &&
      (config.target.destinationKey === "tasks" || config.target.destinationKey === "tasks.board")
        ? payload.catalog.find((entry) => entry.key === "tasks")?.path
        : undefined
    ) || resolved.href,
    matchExact: Boolean(config.matchExact),
    hidden: Boolean(config.hidden),
    shortcutHref: sectionShortcutHref(config.shortcutId, children) ?? resolved.href,
    children,
  };
}

/** A visible internal page of the section with `shortcutId`, directly or in a group. */
function sectionShortcutHref(shortcutId: string | undefined, children: ResolvedMainMenuEntry[]): string | undefined {
  if (!shortcutId) return undefined;
  const page = children
    .flatMap((entry) => entry.kind === "LINK" ? [entry] : entry.children)
    .find((entry) => entry.id === shortcutId);
  return page && !page.external ? page.href : undefined;
}

/** The first link for `destinationKey`, searching through groups and submenus. */
export function findMainMenuItem(
  items: ResolvedMainMenuEntry[],
  destinationKey: string,
): ResolvedMainMenuItem | undefined {
  for (const entry of items) {
    if (entry.kind === "LINK" && entry.destinationKey === destinationKey) return entry;
    const nested = findMainMenuItem(entry.children, destinationKey);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * The top-bar section that owns `pathname` (TASK-2168): the section owning
 * the URL's catalog page (sectionOfDestination: /bots/prompts → Bots,
 * /voice/voices → Chat), when it is in the bar. Otherwise, from the rows: the
 * section with the most specific matching link anywhere in its dropdown.
 */
export function activeMainSection(pathname: string, items: ResolvedMainMenuEntry[]): ResolvedMainMenuItem | undefined {
  const page = findNavigationDestination(pathname);
  if (page) {
    const section = sectionOfDestination(page.key);
    const links = items.filter((entry): entry is ResolvedMainMenuItem => entry.kind === "LINK" && !entry.external);
    const owner = pickSectionOwner(section, links, (entry) => ({
      destinationKey: entry.destinationKey, hidden: entry.hidden, hasChildren: entry.children.length > 0,
    }));
    if (owner) return owner;
  }
  let best: { section: ResolvedMainMenuItem; score: number } | undefined;
  const score = (entry: ResolvedMainMenuEntry): number => {
    const own = entry.kind === "LINK" && !entry.external && isMainMenuItemActive(pathname, entry) ? entry.activePath.length : -1;
    return Math.max(own, ...entry.children.map(score));
  };
  for (const entry of items) {
    if (entry.kind !== "LINK") continue;
    const value = score(entry);
    if (value >= 0 && (!best || value > best.score)) best = { section: entry, score: value };
  }
  return best?.section;
}

export function isMainMenuItemActive(pathname: string, item: ResolvedMainMenuItem): boolean {
  if (item.external) return false;
  if (item.matchExact || item.activePath === "/") return pathname === item.activePath;
  return pathname === item.activePath || pathname.startsWith(`${item.activePath}/`);
}

/** The member of `group` the route is on, if any. */
export function activeGroupMember(pathname: string, group: ResolvedMainMenuGroup): ResolvedMainMenuItem | undefined {
  return group.children.find((child) => isMainMenuItemActive(pathname, child));
}

/** A group trigger names the page it holds when that page is open: "Personal · Appearance". */
export function groupTriggerLabel(group: ResolvedMainMenuGroup, activeMember: ResolvedMainMenuItem | undefined): string {
  return activeMember ? `${group.label} · ${activeMember.label}` : group.label;
}

/** A link is active on its route; a group is active when one of its members is. */
export function isMainMenuEntryActive(pathname: string, entry: ResolvedMainMenuEntry): boolean {
  return entry.kind === "GROUP" ? Boolean(activeGroupMember(pathname, entry)) : isMainMenuItemActive(pathname, entry);
}

function validTone(value: string | undefined, fallback: string): NavigationTone {
  if (NAVIGATION_TONES.includes(value as NavigationTone)) return value as NavigationTone;
  if (NAVIGATION_TONES.includes(fallback as NavigationTone)) return fallback as NavigationTone;
  return "cyan";
}
