/**
 * First-party app actions (TASK-1694, TASK-4896): the one list of product
 * features a user can reach by slash command, keyboard shortcut, Search or a
 * Menu tile. Adding an entry here is all a new command needs. They live in
 * code, not the DB, because each one is an app capability; the DB only stores
 * which saved command or shortcut points at which action id.
 *
 * An action touches the app only through the context it is handed, so this
 * module stays pure and the Hono server can validate stored ids with it. The
 * client runs one through `runAppAction` in `src/app/appActions/appActionStore.ts`.
 */
import type { ActionArg, ActionCommand, AppActionDefinition, ChatActionContext } from "./appActionTypes";

const needsUser = (ctx: ChatActionContext) => (ctx.userId ? null : "Your account is still loading");
const optional = (name: string, placeholder: string): ActionArg => ({ name, placeholder, required: false });

/** List order is menu order. */
export const APP_ACTIONS = [
  {
    id: "new-chat", scope: "chat",
    label: "New chat",
    description: "Start a fresh session. Choose how much history to keep: 90m, 1h, 7d, 2w or 30k tokens",
    icon: "Plus", color: "text-emerald-300", keywords: ["reset", "clear"],
    command: { name: "new", args: [optional("keep", "[history to keep]")] },
    unavailable: (ctx) => (ctx.onSide ? "Switch to Main to start a new chat" : null),
    run: (ctx, { text }) => ctx.newChat(text),
  },
  {
    id: "side-chat", scope: "chat",
    label: "Start side chat", shortLabel: "Side chat",
    description: "Ask something separate. Main keeps working.",
    icon: "GitBranch", color: "text-violet-300",
    command: { name: "side", args: [optional("question", "[question]")] },
    unavailable: (ctx) => ctx.sideUnavailable ?? needsUser(ctx),
    run: (ctx, { text }) => ctx.startSide(text),
  },
  {
    id: "conversations", scope: "chat",
    label: "Conversations", shortLabel: "Chats",
    description: "Switch, rename, or start conversations",
    icon: "MessagesSquare", color: "text-violet-300", keywords: ["history", "threads"],
    command: { name: "chats" },
    run: (ctx) => ctx.openConversations(),
  },
  {
    id: "private-chat", scope: "chat",
    label: "Private chat", shortLabel: "Private",
    description: "Start a chat that isn't saved to your history",
    icon: "Lock", color: "text-amber-300",
    routePrefixes: ["/chat"],
    command: { name: "private" },
    unavailable: (ctx) => (ctx.isPrivate ? "This chat is already private" : null),
    run: (ctx) => ctx.startPrivateChat(),
  },
  {
    id: "compact", scope: "chat",
    label: "Compact",
    description: "Summarize the conversation so far to free up context",
    icon: "Minimize2", color: "text-orange-300", keywords: ["context"],
    command: { name: "compact", args: [optional("focus", "[what to keep]")] },
    unavailable: (ctx) => (ctx.backend === "claude-code" ? null : "Only Claude Code bots can compact"),
    run: (ctx, { text }) => ctx.send(text ? `/compact ${text}` : "/compact"),
  },
  {
    id: "model", scope: "chat",
    label: "Change model",
    description: "Pick the model this bot runs on, from your next message",
    icon: "Cpu", color: "text-sky-300",
    command: {
      name: "model",
      args: [{ name: "model", placeholder: "<model>", required: true, kind: "choice", options: (ctx) => ctx.modelChoices() }],
    },
    run: (ctx, { choice }) => ctx.setModel(choice!),
  },
  {
    id: "effort", scope: "chat",
    label: "Change effort",
    description: "How much the bot thinks before it answers, from the next message",
    icon: "Gauge", color: "text-lime-300", keywords: ["reasoning", "thinking"],
    command: {
      name: "effort",
      args: [{ name: "level", placeholder: "<level>", required: true, kind: "choice", options: (ctx) => ctx.effortChoices() }],
    },
    run: (ctx, { choice }) => ctx.setEffort(choice!),
  },
  {
    id: "personas", scope: "chat",
    label: "Personas",
    description: "Switch, edit, or create personas (system-prompt overrides)",
    icon: "Users", color: "text-cyan-400",
    command: { name: "persona" },
    unavailable: (ctx) => (ctx.hasPersonas ? null : "Personas open from the bot's chat page"),
    run: (ctx) => ctx.openPersonas(),
  },
  {
    id: "call", scope: "chat",
    label: "Start voice call", shortLabel: "Call",
    description: "Talk with this bot",
    icon: "Phone", color: "text-emerald-300", keywords: ["phone", "voice"],
    command: { name: "call" },
    unavailable: (ctx) => ctx.callUnavailable,
    run: (ctx) => ctx.startCall(),
  },
  {
    id: "speak-response", scope: "chat",
    label: "Speak responses", shortLabel: "Speak",
    description: "Turn reading this bot's replies aloud on or off",
    icon: "Volume2", color: "text-cyan-300", keywords: ["read aloud", "voice", "tts"],
    command: { name: "speak" },
    unavailable: (ctx) => (!ctx.hasVoice ? "Voice isn't available here" : ctx.voiceSet ? null : "This bot has no voice set"),
    run: (ctx) => ctx.toggleSpeak(),
  },
  {
    id: "voice", scope: "chat",
    label: "Choose voice", shortLabel: "Voice",
    description: "Pick the voice this bot speaks with",
    icon: "AudioLines", color: "text-cyan-300", keywords: ["tts"],
    command: { name: "voice" },
    unavailable: (ctx) => (ctx.hasVoice ? null : "Voice isn't available here"),
    run: (ctx) => ctx.open("voice"),
  },
  {
    id: "schedule-prompt", scope: "chat",
    label: "Schedule a message", shortLabel: "Schedule",
    description: "Create a schedule from the draft text without sending or clearing it",
    icon: "CalendarClock", color: "text-sky-300", keywords: ["reminder"],
    command: { name: "schedule", args: [optional("message", "[message]")] },
    unavailable: needsUser,
    run: (ctx, { text }) => ctx.schedule(text),
  },
  {
    id: "wakeups", scope: "chat",
    label: "Wake-ups",
    description: "See when this bot is due to run next",
    icon: "AlarmClock", color: "text-sky-300", keywords: ["schedule", "schedules", "reminders", "wake"],
    command: { name: "wakeups" },
    unavailable: needsUser,
    run: (ctx) => ctx.open("wakeups"),
  },
  {
    id: "working-memory", scope: "chat",
    label: "Working memory", shortLabel: "Memory",
    description: "View and edit this bot's working-memory list for this user",
    icon: "ListChecks", color: "text-emerald-300",
    command: { name: "memory" },
    unavailable: (ctx) => (ctx.memoryApplies ? null : "This kind of bot has no working memory"),
    run: (ctx) => ctx.open("working-memory"),
  },
  {
    id: "limits", scope: "app",
    label: "Limits",
    description: "Show balances and subscription limits over the page you're on",
    icon: "Gauge", color: "text-sky-300", keywords: ["credit", "quota", "usage"],
    command: { name: "limits" },
    // The same key closes it again.
    run: (ctx) => ctx.toggle("limits"),
  },
  {
    // The server answers these words with its tour instructions, so change them together.
    id: "tour", scope: "chat",
    label: "Show me around", shortLabel: "Tour",
    description: "Have the bot show you BawtHub while it does a real job for you",
    icon: "Star", color: "text-emerald-300", keywords: ["tour", "help", "guide"],
    command: { name: "tour", template: "Show me around" },
    run: (ctx) => ctx.send("Show me around"),
  },
  {
    id: "tail", scope: "chat",
    label: "Tail recent",
    description: "Pull your last messages back into context",
    icon: "History", color: "text-cyan-300",
    command: { name: "tail", template: "self tail" },
    run: (ctx) => ctx.send("self tail"),
  },
  {
    id: "recap", scope: "chat",
    label: "Recap",
    description: "Summarize recent history into a cold-start briefing",
    icon: "Sparkles", color: "text-amber-300",
    command: { name: "recap", template: "self recap" },
    run: (ctx) => ctx.send("self recap"),
  },
  {
    id: "forward", scope: "chat",
    label: "Forward to bot",
    description: "Forward your last N messages to another bot",
    icon: "Forward", color: "text-violet-300",
    command: {
      name: "fwd", template: "self fwd ",
      args: [
        { name: "bot", placeholder: "<bot>", required: true },
        { name: "N", placeholder: "<N>", required: true },
      ],
    },
    run: (ctx, { text }) => ctx.send(`self fwd ${text}`),
  },
  {
    id: "direct-message", scope: "chat",
    label: "Message a bot",
    description: "Send one message to another bot without leaving this chat",
    icon: "Send", color: "text-cyan-300", keywords: ["dm"],
    command: {
      name: "msg", aliases: ["m"],
      args: [{ name: "bot", placeholder: "<bot> <message>", required: true, kind: "recipient" }],
    },
    run: (ctx) => ctx.writeCommand("direct-message"),
  },
  {
    id: "message-bots", scope: "app",
    label: "Message bots",
    description: "Send one message to several agent bots",
    icon: "Users", color: "text-violet-300",
    command: { name: "all", args: [optional("message", "[message]")] },
    run: (ctx, { text }) => ctx.open("message-bots", text),
  },
  {
    id: "stop-playback", scope: "app",
    label: "Stop playback",
    description: "Stop everything being read aloud, including replies waiting their turn",
    icon: "VolumeX", color: "text-rose-300", keywords: ["quiet", "mute"],
    command: { name: "quiet" },
    run: (ctx) => ctx.stopPlayback(),
  },
  {
    id: "feedback", scope: "app",
    label: "Feedback",
    description: "Send feedback about the page you're on",
    icon: "MessageSquare", color: "text-amber-300",
    command: { name: "feedback", args: [optional("text", "[text]")] },
    run: (ctx, { text }) => ctx.open("feedback", text),
  },
  {
    id: "next-active-bot", scope: "app",
    label: "Next active bot",
    description: "Open the next bot that's working or has an unread reply",
    icon: "Bot", color: "text-white/70",
    routePrefixes: ["/chat"],
    run: (ctx) => ctx.cycleBot(1),
  },
  {
    id: "previous-active-bot", scope: "app",
    label: "Previous active bot",
    description: "Open the previous bot that's working or has an unread reply",
    icon: "Bot", color: "text-white/70",
    routePrefixes: ["/chat"],
    run: (ctx) => ctx.cycleBot(-1),
  },
] as const satisfies readonly AppActionDefinition[];

export type AppActionId = (typeof APP_ACTIONS)[number]["id"];

export function isAppActionId(value: unknown): value is AppActionId {
  return typeof value === "string" && APP_ACTIONS.some((action) => action.id === value);
}

export function findAppAction(id: unknown): AppActionDefinition | null {
  return APP_ACTIONS.find((action) => action.id === id) ?? null;
}

/** The action's icon in the navigation registry (Search, shortcuts). */
export const actionIconRef = (action: Pick<AppActionDefinition, "icon">) => `lucide:${action.icon}`;

/** True when an action's shortcut should fire on `pathname`. */
export function appActionAvailableOn(id: unknown, pathname: string): boolean {
  const prefixes = findAppAction(id)?.routePrefixes;
  return !prefixes || prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** True when the command can't run without an argument, so picking it bare writes it into the box. */
export function commandNeedsArg(command: ActionCommand | undefined): boolean {
  return !!command?.args?.some((arg) => arg.required);
}

/** Whether the action keeps the words typed after its command. */
export function actionTakesWords(action: AppActionDefinition | null): boolean {
  return !!action?.command?.args?.some((arg) => arg.kind !== "choice");
}
