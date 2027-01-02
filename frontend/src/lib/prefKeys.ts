/**
 * Every saved user setting, by where it is kept.
 *
 *  - ACCOUNT_PREF_KEYS are saved on the server for the signed-in user and
 *    follow them to every device: read and write them with `usePreference`.
 *  - DEVICE_PREF_KEYS stay in this browser, because they depend on its screen,
 *    speakers or microphone: use `useDevicePreference` (src/lib/devicePreference.ts).
 *  - DEVICE_STORE_KEYS stay in this browser too, as shared stores.
 *
 * A new setting starts here, so where it is kept is a choice somebody made.
 * `prefKeys.test.ts` fails when a setting is saved around this list. Caches,
 * unsent drafts and the setup wizard's progress are not settings and are not
 * listed.
 *
 * Plain module, no `"use client"`: server code imports keys from here. A
 * string imported from a client module becomes a reference proxy there.
 */

export const ACCOUNT_PREF_KEYS = {
  // Bots
  selectedBot: "bawthub-selected-bot",
  hiddenBots: "bawthub-hidden-bots",
  shownTestBots: "bawthub-shown-test-bots",
  botOrder: "bawthub-bot-order",
  homePinnedBots: "bawthub-home-pinned-bots",
  // App
  homeWidgets: "home.widgets",
  backupReminderHidden: "home.backup-reminder-hidden",
  homeLayout: "home.layout",
  homeTileSize: "home.tile-size",
  homeLookAtRows: "home.look-at-rows",
  comingUpExamplesHidden: "home.coming-up-examples-hidden",
  minimumTextSize: "minimum-text-size",
  notificationPlacement: "notifications.placement",
  showOpsStrip: "show-ops-strip",
  /** TASK-4785: the computer access question came up by itself once, and was closed. */
  computerAccessAsked: "computer-access-asked",
  // Chat
  chatBubbleSize: "chat-bubble-size-offset",
  chatShowModel: "chat-show-author-model",
  chatShowTimeline: "chat-show-timeline",
  chatNavigationMode: "chat-navigation-mode",
  chatInjectUserPrefix: "chat-inject-user-prefix",
  chatTileOrder: "chat-action-tile-order-v2",
  chatChangedFiles: "chat-changed-files-visible",
  chatResponseDividers: "chat-response-dividers",
  toolWrap: "chat-tool-wrap",
  toolCollapseMotion: "chat-tool-collapse-motion",
  toolCardDensity: "chat-tool-card-density",
  toolCardAutoDensity: "chat-tool-card-auto-density",
  reasoningWindowMode: "chat-reasoning-window-mode",
  reasoningKeepOpen: "chat-reasoning-keep-open",
  reasoningModeBeforeHide: "chat-reasoning-mode-before-hide",
  reasoningFoldAtEnd: "chat-reasoning-fold-at-end",
  reasoningDockExpanded: "chat-reasoning-dock-expanded",
  reasoningDockMaxHeight: "chat-reasoning-dock-max-height-vh",
  reasoningPopoutExpanded: "chat-reasoning-popout-expanded",
  // Voice
  voiceOverrides: "chat-voice-override",
  /** Each bot's own speech speed; a bot without one follows its voice's. */
  voiceSpeeds: "chat-voice-speed",
  voiceFavorites: "bawthub.voiceFavorites",
  streamingVoice: "chat-streaming-voice-by-bot",
  outputVolume: "chat-output-volume",
  callWorkingTone: "call-working-tone",
  dictationAutoSend: "dictation-auto-send",
  // Avatar
  avatarModel: "avatar-model-path",
  avatarClipBar: "avatar-clip-bar",
  avatarClipBarPos: "avatar-clip-bar-pos",
  avatarClipBarPosDesktop: "avatar-clip-bar-pos-desktop",
  /** TASK-4741: bot ID → the avatar pinned to it (lib/avatarPins.ts). */
  avatarPins: "avatar-bot-pins",
  // Search
  spotlightDefaultsVersion: "spotlight-defaults-version",
  spotlightProviders: "spotlight-providers",
  spotlightMatchMode: "spotlight-match-mode",
  spotlightSort: "spotlight-sort",
  spotlightTimeRange: "spotlight-time-range",
  spotlightSources: "spotlight-sources-v3",
  spotlightSourcesPrevious: "spotlight-sources-v2",
  spotlightSessionStatus: "spotlight-session-status",
  // Task views
  allTasksView: "tasks-all-filters",
  relayView: "tasks-relay-view",
  boardView: "tasks-board",
} as const;

/** Stamps a save with its page and number (server/lib/preferenceOrder.ts). */
export const PREFERENCE_ORDER_HEADER = "X-BawtHub-Preference-Order";

/** The transcript range is saved per bot, on the account. */
export const timelineRangePrefKey = (bot: string) => `chat-timeline-range-v1:${bot}` as const;

export const DEVICE_PREF_KEYS = {
  // Panels and pane sizes
  rightPanelHidden: "bawthub-right-panel-hidden",
  botBarExpanded: "floating-bots-expanded",
  chatWidth: "bawthub-chat-content-width",
  chatSplitRatio: "chat-split-ratio",
  startSplitRatio: "start-split-ratio",
  relaySplitRatio: "relay-split-ratio",
  repoFileWidth: "repos-workspace-file-width",
  repoLens: "repos-workspace-lens",
  campusPanel: "campus.directoryPanel",
  contextTrendExpanded: "bawthub.contextTrend.expanded",
  diffFontScale: "bawthub-diff-font-scale",
  diffView: "bawthub-diff-document-prefs",
  reasoningSize: "bawthub-reasoning-size",
  // Task lists
  taskGridColumns: "tasks-grid-colstate-v3",
  taskMobileSort: "tasks-mobile-sort",
  projectsStatus: "agents-status-filter",
  projectsSort: "agents-task-sort",
  projectsView: "tasks-view-mode",
  projectsExpanded: "agents-expanded-project",
  // This browser's connection and notices
  liteMode: "bawthub-lite-mode",
  botMessages: "bawthub-bot-messages",
  browserId: "bawthub.browserId",
  // Prompts and debugging
  promptsUpdatedBy: "bawthub-prompts-updated-by",
  debugLogLevel: "debugLogPanel:levelFilter",
  chatDebug: "debug:chat",
  chatDebugChunks: "debug:chat:chunks",
  // Avatar
  avatarPanelTab: "avatar-panel-tab",
  avatarChatsAside: "bawthub:avatar-chats-aside",
  avatarChatOpen: "bawthub:avatar-chat-open",
  avatarClipLabelPinned: "bawthub.avatar.clipLabelPinned",
  avatarPoseJoints: "bawthub.avatar.poseJointsOnModel",
  desktopAvatarBot: "bawthub.desktopAvatar.bot",
  // Calls and sounds
  callReviewSeconds: "bawthub.voice.reviewSeconds",
  callSendOnKeyword: "bawthub.voice.sendOnKeyword",
  callSendKeyword: "bawthub.voice.sendKeyword",
  callUnsentWords: "bawthub.voice.unsentWords",
  callQuietCheck: "bawthub.voice.quietCheckSeconds",
  callOnlyMyVoice: "bawthub.voice.onlyMyVoice",
  callChimes: "bawthub.shell.chimes",
  // Phone app
  phoneMic: "bawthub.shell.phoneMic",
  callRoute: "bawthub.shell.callRoute",
  assistantBot: "bawthub.shell.assistantBot",
  outsideAi: "bawthub.shell.outsideAi",
} as const;

/**
 * Settings kept in this browser that several parts of the page share live, or
 * that hold one value per bot: each is a zustand `persist` store under this name.
 */
export const DEVICE_STORE_KEYS = {
  appSettings: "bawthub-app-settings",
  audioDevices: "bawthub-audio-devices",
  avatarFrameRate: "bawthub-avatar-frame-rate",
  boardColumns: "bawthub-board-columns",
  healthDismissals: "health-alert-dismissals-v1",
  speakerMute: "bawthub-speaker-mute",
  splitView: "chat-split-view",
  studio: "bawthub-studio-preferences",
} as const;

/** Chat pane sizes are kept per direction and pane count. */
export type DevicePrefKey =
  | (typeof DEVICE_PREF_KEYS)[keyof typeof DEVICE_PREF_KEYS]
  | `chat-split-sizes:${string}`;
