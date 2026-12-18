import { group, item } from "./main";
import type { MainMenuConfig } from "./types";

// The TASK-2174 default main menu, frozen. retireTools' one-time migrations
// (applyFinalLayout, applyLayoutMoves, migrateMainMenu) rebuild old saved
// menus into this shape; normalizeSections (TASK-2168) then brings the result
// to the current flat, URL-owned layout. Never edit this to change defaults:
// DEFAULT_MAIN_MENU in main.ts is the live default.

/**
 * Default group ids of the TASK-2174 layout. Chat holds Chat, Voice and
 * Avatar; Settings holds AI and Context. Saved menus get the same groups in
 * `retireTools.ts`, keyed on these ids.
 */
export const LAYOUT_GROUP_IDS = {
  chat: "main-chat-group-chat",
  voice: "main-chat-group-voice",
  avatar: "main-chat-group-avatar",
  ai: "main-settings-group-ai-models",
  context: "main-settings-group-context",
} as const;

export const TASK_2174_MAIN_MENU: MainMenuConfig = {
  items: [
    item("main-home", "home", { icon: "lucide:House", tone: "violet", matchExact: true }),
    item("main-chat", "chat", {
      icon: "lucide:MessageSquare",
      tone: "emerald",
      children: [
        group(LAYOUT_GROUP_IDS.chat, "Chat", "lucide:MessageSquare", "emerald", [
          item("main-chat-conversation", "chat", { label: "Conversation", icon: "lucide:MessageSquare", tone: "emerald", matchExact: true }),
          item("main-chat-history", "chat.history", { icon: "nav:NavToolsChatIcon", tone: "blue" }),
          item("main-tools-turn-logs", "ops.turn-logs", { icon: "nav:NavTurnLogsIcon", tone: "amber" }),
        ]),
        group(LAYOUT_GROUP_IDS.voice, "Voice", "lucide:AudioLines", "cyan", [
          item("main-tools-tts", "voice.voices", { icon: "nav:NavTtsIcon", tone: "pink" }),
        ]),
        group(LAYOUT_GROUP_IDS.avatar, "Avatar", "lucide:PersonStanding", "orange", [
          item("main-avatar-viewer", "avatar", { label: "Viewer", icon: "lucide:PersonStanding", tone: "orange", matchExact: true }),
          item("main-tools-avatar", "avatar.animations", { icon: "nav:NavAvatarIcon", tone: "cyan" }),
          item("main-avatar-bones", "avatar.bones", { icon: "lucide:Bone", tone: "cyan" }),
        ]),
      ],
    }),
    item("main-tasks", "tasks", {
      icon: "lucide:ListTodo",
      tone: "blue",
      children: [
        item("main-tasks-relay", "tasks.relay", { label: "Relay", icon: "lucide:Radar", tone: "amber", matchExact: true }),
        item("main-tasks-projects", "tasks.projects", { label: "Projects & Tasks", icon: "lucide:FolderKanban", tone: "violet" }),
        item("main-tasks-all", "tasks.all", { icon: "lucide:Table2", tone: "emerald" }),
        item("main-tasks-board", "tasks.board", { icon: "lucide:LayoutGrid", tone: "indigo" }),
        item("main-tasks-retro", "tasks.retro", { icon: "lucide:ChartNoAxesCombined", tone: "cyan" }),
      ],
    }),
    item("main-repos", "repos", { icon: "lucide:FolderGit2", tone: "teal" }),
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
        item("main-settings-tuning", "settings.tuning", { label: "Defaults & tuning", icon: "lucide:SlidersHorizontal", tone: "violet" }),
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
        item("main-settings-host-access", "settings.host-access", { icon: "lucide:KeyRound" }),
        item("main-settings-updates", "settings.updates", { icon: "lucide:Download" }),
        group(LAYOUT_GROUP_IDS.ai, "AI", "lucide:Cpu", "violet", [
          item("main-settings-models", "settings.models", { icon: "lucide:Cpu" }),
        ]),
        group(LAYOUT_GROUP_IDS.context, "Context", "lucide:Gauge", "cyan", [
          item("main-tools-prompts", "bots.prompts", { icon: "nav:NavPromptsIcon", tone: "amber" }),
          item("main-settings-context", "settings.context", { icon: "lucide:Gauge" }),
          item("main-tools-memory", "bots.memory", { icon: "nav:NavMemoryIcon", tone: "violet" }),
          item("main-tools-profile", "bots.profiles", { icon: "nav:NavProfileIcon", tone: "blue" }),
          item("main-bots-skills", "bots.skills", { icon: "lucide:BookOpen", tone: "emerald" }),
        ]),
      ],
    }),
  ],
};

